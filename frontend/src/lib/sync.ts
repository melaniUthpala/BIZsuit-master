/**
 * Background sync: push queued offline bills, then pull fresh business data.
 * Runs on sign-in, every minute while the app is open, when connectivity returns,
 * and when the app comes to the foreground.
 */
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { useAuth } from '@/store/auth';
import { useData } from '@/store/data';
import { useOutbox } from '@/store/outbox';
import { useSubscription } from '@/store/subscription';

interface NetState {
  online: boolean;
  serverReachable: boolean;
  set: (patch: Partial<Omit<NetState, 'set'>>) => void;
}

export const useNet = create<NetState>()((set) => ({ online: true, serverReachable: true, set: (patch) => set(patch) }));

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let rerunRequested = false;
let forceRerun = false;
let stopListeners: (() => void) | null = null;

/**
 * Push offline bills, then pull fresh data.
 * Concurrent triggers are coalesced into one follow-up pass instead of being dropped.
 * While subscription is locked, queued bills remain untouched for the next eligible sync.
 */
export async function syncNow(force = false): Promise<void> {
  const tenantId = useAuth.getState().session?.tenantId;
  if (!tenantId || useSubscription.getState().locked) return;
  if (running) {
    rerunRequested = true;
    forceRerun = forceRerun || force;
    return;
  }

  running = true;
  try {
    await useOutbox.getState().push(tenantId);
    if (useAuth.getState().session?.tenantId !== tenantId) return;
    await useData.getState().pull(tenantId, force);
    useNet.getState().set({ serverReachable: true });
  } catch (e: any) {
    if (e?.network) useNet.getState().set({ serverReachable: false });
  } finally {
    running = false;
    if (rerunRequested) {
      const nextForce = forceRerun;
      rerunRequested = false;
      forceRerun = false;
      Promise.resolve().then(() => void syncNow(nextForce));
    }
  }
}

export function startSync(): () => void {
  if (timer) clearInterval(timer);
  stopListeners?.();
  stopListeners = null;

  void syncNow();
  timer = setInterval(() => void syncNow(), 60_000);

  const unsubscribeNet = NetInfo.addEventListener((state) => {
    const online = state.isConnected !== false && state.isInternetReachable !== false;
    const wasOffline = !useNet.getState().online;
    useNet.getState().set({ online });
    if (online && wasOffline) void syncNow();
  });
  const appStateSub = AppState.addEventListener('change', (s) => {
    if (s === 'active') void syncNow();
  });

  const cleanup = () => {
    if (timer) clearInterval(timer);
    timer = null;
    unsubscribeNet();
    appStateSub.remove();
    if (stopListeners === cleanup) stopListeners = null;
  };
  stopListeners = cleanup;
  return cleanup;
}
