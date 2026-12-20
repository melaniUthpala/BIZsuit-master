/**
 * Offline order queue. When the server can't be reached, completed bills are saved here with a
 * client-generated id and replayed through /sync/push later. The backend treats the id as an
 * idempotency key, so retries never create duplicate bills.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { flushOutboxStorage, outboxPersistStorage } from '@/lib/storage';
import { syncApi } from '@/api/endpoints';
import { useAuth } from '@/store/auth';
import type { Order, OrderCreateInput } from '@/api/types';

export interface QueuedOrder {
  id: string;
  tenantId: string;
  payload: OrderCreateInput;
  /** Locally computed preview so the bill can be shown/printed before the server confirms it. */
  preview: { total: number; itemCount: number; label: string };
  createdAt: string;
  attempts: number;
  lastError: string | null;
  /** Permanently rejected by the server (e.g. item deleted) — needs a human to look at it. */
  failed: boolean;
}

interface OutboxState {
  queue: QueuedOrder[];
  pushing: boolean;
  enqueue: (item: Omit<QueuedOrder, 'attempts' | 'lastError' | 'failed'>) => Promise<void>;
  discard: (id: string) => Promise<void>;
  retry: (id: string) => Promise<void>;
  push: (tenantId: string) => Promise<{ synced: Order[]; failed: number }>;
}

/**
 * Whether a per-bill rejection from /sync/push means the server will never take the bill as it is.
 * Sign-in (401), subscription (402), timeouts (408) and rate limits (429) are temporary: the bill is kept for a retry,
 * so nothing made offline is lost while a business renews.
 */
export function isPermanentRejection(code: number | null | undefined): boolean {
  const c = code ?? 500;
  // A 403 may be temporary when an owner updates a role's permissions; keep the bill queued for retry.
  if (c === 401 || c === 402 || c === 403 || c === 408 || c === 429) return false;
  return c >= 400 && c < 500;
}

let hydrationPromise: Promise<void> | null = null;

export async function ensureOutboxHydrated(): Promise<void> {
  if (useOutbox.persist.hasHydrated()) return;
  if (!hydrationPromise) {
    hydrationPromise = new Promise<void>((resolve) => {
      let unsubscribe = () => {};
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        unsubscribe();
        resolve();
      };
      unsubscribe = useOutbox.persist.onFinishHydration(finish);
      // Hydration can finish between the first hasHydrated() check and listener registration.
      // Re-check after subscribing so callers never wait forever on an already-fired event.
      if (useOutbox.persist.hasHydrated()) finish();
    });
  }
  await hydrationPromise;
}

export const useOutbox = create<OutboxState>()(
  persist(
    (set, get) => {
      // Serialize local queue edits so a failed write can safely restore the exact prior queue.
      let mutationChain: Promise<void> = Promise.resolve();
      const commitQueue = (update: (queue: QueuedOrder[]) => QueuedOrder[]) => {
        const operation = mutationChain.then(async () => {
          await ensureOutboxHydrated();
          const previous = get().queue;
          set({ queue: update(previous) });
          try {
            await flushOutboxStorage();
          } catch (error) {
            set({ queue: previous });
            try {
              await flushOutboxStorage();
            } catch {
              // Keep the restored in-memory queue; the original write error is the actionable failure.
            }
            throw error;
          }
        });
        mutationChain = operation.then(() => undefined, () => undefined);
        return operation;
      };

      return {
        queue: [],
        pushing: false,
        enqueue: async (item) => {
          await commitQueue((queue) => [
            ...queue.filter((q) => q.id !== item.id),
            { ...item, attempts: 0, lastError: null, failed: false },
          ]);
        },
        discard: async (id) => {
          await commitQueue((queue) => queue.filter((q) => q.id !== id));
        },
        retry: async (id) => {
          await commitQueue((queue) => queue.map((q) =>
            q.id === id ? { ...q, failed: false, lastError: null } : q,
          ));
        },
        push: async (tenantId) => {
          await ensureOutboxHydrated();
          await mutationChain;
          // The user may switch businesses while queue hydration/mutations are awaiting storage.
          // Never send one tenant's queued bills using another tenant's current auth token.
          if (useAuth.getState().session?.tenantId !== tenantId) return { synced: [], failed: 0 };
          // Permission failures from an older app build may have been marked permanent.
          // Re-attempt those after the owner-permission fix, without reviving genuinely invalid bills.
          const pending = get().queue.filter((q) =>
            q.tenantId === tenantId && (!q.failed || /permission/i.test(q.lastError ?? '')),
          ).slice(0, 50);
          if (get().pushing || pending.length === 0) return { synced: [], failed: 0 };
          set({ pushing: true });
          try {
            const { results } = await syncApi.push(pending.map((q) => q.payload));
            const byId = new Map(results.map((r) => [r.id, r]));
            const synced: Order[] = [];
            let failed = 0;
            await commitQueue((queue) => queue.flatMap((q) => {
              const r = byId.get(q.id);
              if (!r) return [q];
              if (r.status === 'ok') {
                if (r.order) synced.push(r.order);
                return [];
              }
              const permanent = isPermanentRejection(r.code);
              if (permanent) failed += 1;
              return [{ ...q, attempts: q.attempts + 1, lastError: r.error ?? 'Rejected by server', failed: permanent }];
            }));
            return { synced, failed };
          } finally {
            set({ pushing: false });
          }
        },
      };
    },
    { name: 'bizsuit.outbox', storage: outboxPersistStorage, version: 1, partialize: (s) => ({ queue: s.queue }) },
  ),
);;
