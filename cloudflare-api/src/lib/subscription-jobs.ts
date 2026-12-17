export interface SubscriptionCheckSummary {
  last_run_at: string;
  businesses_checked: number;
  locked_now: number;
  renewals_due_soon: number;
  duration_ms: number;
  by: string;
  locked_business_ids: string[];
}

/** Daily, idempotent subscription expiry check. Renewal endpoints remain accessible after this job revokes sessions. */
export async function runSubscriptionCheck(db: D1Database, actor = "scheduled"): Promise<SubscriptionCheckSummary> {
  const started = Date.now();
  const [settings, businesses] = await Promise.all([
    db.prepare("SELECT value FROM platform_settings WHERE key='grace_days'").first<{ value: string | null }>(),
    db.prepare("SELECT vendor_id,paid_until FROM tenant_configs WHERE status='active'").all<{ vendor_id: string; paid_until: string | null }>(),
  ]);
  const graceDays = Math.max(0, Math.min(60, Number(settings?.value ?? 0) || 0));
  const now = Date.now();
  const lockedBusinessIds: string[] = [];
  let renewalsDueSoon = 0;

  for (const business of businesses.results || []) {
    const paidUntil = business.paid_until ? Date.parse(business.paid_until) : NaN;
    if (Number.isFinite(paidUntil) && paidUntil > now && paidUntil <= now + 7 * 86400000) {
      renewalsDueSoon += 1;
    }
    if (Number.isFinite(paidUntil) && now < paidUntil + graceDays * 86400000) continue;

    const running = await db.prepare(
      "SELECT snap_entitlements FROM subscriptions WHERE vendor_id=? AND start_date<=? AND end_date>? ORDER BY start_date DESC LIMIT 1",
    ).bind(business.vendor_id, new Date(now).toISOString(), new Date(now).toISOString()).first<{ snap_entitlements: string }>();
    let kind: string | null = null;
    try {
      const snapshot = typeof running?.snap_entitlements === "string"
        ? JSON.parse(running.snap_entitlements)
        : running?.snap_entitlements;
      kind = snapshot?.kind ?? null;
    } catch {
      kind = null;
    }
    if (kind === "development") continue;

    const nowIso = new Date().toISOString();
    const result = await db.batch([
      db.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason='Subscription expired' WHERE tenant_id=? AND revoked_at IS NULL")
        .bind(nowIso, business.vendor_id),
      db.prepare("UPDATE tenant_configs SET session_version=session_version+1,lapsed_at=COALESCE(lapsed_at,?) WHERE vendor_id=?")
        .bind(nowIso, business.vendor_id),
    ]);
    if (result.every((item) => item.success)) lockedBusinessIds.push(business.vendor_id);
  }

  const summary: SubscriptionCheckSummary = {
    last_run_at: new Date().toISOString(),
    businesses_checked: (businesses.results || []).length,
    locked_now: lockedBusinessIds.length,
    renewals_due_soon: renewalsDueSoon,
    duration_ms: Date.now() - started,
    by: actor,
    locked_business_ids: lockedBusinessIds,
  };
  await db.prepare(
    "INSERT INTO platform_settings(key,value) VALUES('jobs.subscription_check',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP",
  ).bind(JSON.stringify({
    last_run_at: summary.last_run_at,
    businesses_checked: summary.businesses_checked,
    locked_now: summary.locked_now,
    renewals_due_soon: summary.renewals_due_soon,
    duration_ms: summary.duration_ms,
    by: summary.by,
  })).run();
  await db.prepare(
    "INSERT INTO platform_audit_logs(id,actor_user_id,actor_email,action,target_tenant_id,details) VALUES(?,NULL,?,'jobs.subscription_check',NULL,?)",
  ).bind(crypto.randomUUID(), actor, JSON.stringify({
    businesses_checked: summary.businesses_checked,
    locked_now: summary.locked_now,
    renewals_due_soon: summary.renewals_due_soon,
  })).run();

  return summary;
}
