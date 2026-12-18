import { Hono } from "hono";
import { requireBusinessAuth, type BusinessAuthEnv } from "../lib/business-auth";

const router = new Hono<BusinessAuthEnv>();
router.use("/subscription", requireBusinessAuth);
router.use("/subscription/*", requireBusinessAuth);

const fail = (c: any, status: number, code: string, message: string) =>
  c.json({ success: false, error: { code, message } }, status);
const parse = <T>(value: unknown, fallback: T): T => {
  try {
    return (typeof value === "string" ? JSON.parse(value) : value) as T ?? fallback;
  } catch {
    return fallback;
  }
};
const cents = (value: unknown): number => {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0 || number > 1_000_000_000) throw new Error("Invalid monetary value");
  return Math.round(number * 100);
};
const amount = (value: number): number => Number((value / 100).toFixed(2));

function priceOptions(plan: any) {
  const monthly = cents(plan.price_monthly);
  const configured = parse<Array<{ months: number; price?: number; label?: string }>>(plan.billing_options, []);
  const options: Array<{ months: number; price?: number; label?: string }> = configured.length ? configured : [1, 3, 6, 12].map((months) => ({ months }));
  return options
    .filter((option) => Number.isInteger(option.months) && option.months >= 1 && option.months <= 60)
    .sort((a, b) => a.months - b.months)
    .map((option) => {
      const full = monthly * option.months;
      const price = option.price === undefined ? full : cents(option.price);
      const labels: Record<number, string> = { 1: "Monthly", 3: "Quarterly", 6: "Half-yearly", 12: "Yearly" };
      return {
        months: option.months,
        price: amount(price),
        label: option.label || labels[option.months] || `${option.months} months`,
        per_month: amount(Math.round(price / option.months)),
        saving: amount(Math.max(0, full - price)),
      };
    });
}

function offerEligibility(offer: any, planKey: string, months: number, hasPaidBefore: boolean, now: number) {
  if (!offer.is_active) return "This offer has ended";
  if (offer.starts_at && Date.parse(offer.starts_at) > now) return "This offer hasn't started yet";
  if (offer.ends_at && Date.parse(offer.ends_at) <= now) return "This offer has ended";
  if (offer.max_redemptions && Number(offer.redemptions || 0) >= Number(offer.max_redemptions)) return "This offer is fully used";
  const keys = parse<string[] | null>(offer.plan_keys, null);
  if (keys?.length && !keys.includes(planKey)) return "Not valid for this plan";
  if (months < Number(offer.min_months || 1)) return `Valid on ${offer.min_months}+ months`;
  if (offer.new_businesses_only && hasPaidBefore) return "Only for a first paid subscription";
  return null;
}

function calculateQuote(plan: any, months: number, offer: any | null, hasPaidBefore: boolean) {
  const option = priceOptions(plan).find((item) => item.months === months);
  const list = option ? cents(option.price) : cents(plan.price_monthly) * months;
  let discount = 0;
  let extraDays = 0;
  let offerError: string | null = null;
  if (offer) {
    offerError = offerEligibility(offer, plan.key, months, hasPaidBefore, Date.now());
    if (!offerError) {
      const value = cents(offer.discount_value);
      if (offer.discount_type === "percent") discount = Math.round(list * Math.min(100, Number(offer.discount_value)) / 100);
      else if (offer.discount_type === "flat") discount = Math.min(value, list);
      extraDays = Number(offer.extra_days || 0);
    }
  }
  return {
    plan_key: plan.key,
    plan_name: plan.name,
    months,
    list_price: amount(list),
    discount: amount(discount),
    extra_days: extraDays,
    amount: amount(list - discount),
    offer: offer && !offerError ? {
      id: offer.id, code: offer.code, name: offer.name, description: offer.description,
      discount_type: offer.discount_type, discount_value: Number(offer.discount_value || 0),
      extra_days: Number(offer.extra_days || 0), plan_keys: parse(offer.plan_keys, null),
      min_months: Number(offer.min_months || 1), starts_at: offer.starts_at, ends_at: offer.ends_at,
      new_businesses_only: !!offer.new_businesses_only, summary: offer.name,
    } : null,
    offer_error: offerError,
  };
}

function stateFor(paidUntil: string | null, graceDays: number, kind: string | null) {
  if (!paidUntil) return { state: "lapsed", paid_until: null, days_left: 0, locked: true };
  const paid = Date.parse(paidUntil);
  const now = Date.now();
  const lockAt = paid + graceDays * 86400000;
  const days = (paid - now) / 86400000;
  const state = now >= lockAt ? "lapsed" : now >= paid ? "grace" : kind === "trial" || kind === "development" ? kind : "active";
  return {
    state, kind, paid_until: new Date(paid).toISOString(), lock_at: new Date(lockAt).toISOString(),
    days_left: kind === "development" ? null : days > 0 ? Math.max(0, Math.ceil(days)) : 0,
    locked: now >= lockAt,
  };
}

router.get("/subscription", async (c) => {
  const principal = c.get("businessPrincipal");
  const [config, histories, plansResult, offersResult, requestsResult, settingsResult] = await Promise.all([
    c.env.DB.prepare("SELECT plan_key,paid_until FROM tenant_configs WHERE vendor_id=?").bind(principal.tenantId).first<any>(),
    c.env.DB.prepare("SELECT id,start_date,end_date,snap_entitlements FROM subscriptions WHERE vendor_id=? ORDER BY start_date DESC LIMIT 24").bind(principal.tenantId).all<any>(),
    c.env.DB.prepare("SELECT key,name,description,price_monthly,features,limits,billing_options FROM plans WHERE is_active=1 ORDER BY sort_order").all<any>(),
    c.env.DB.prepare("SELECT * FROM subscription_offers WHERE is_active=1 AND show_to_owners=1 AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>?) AND (max_redemptions IS NULL OR redemptions<max_redemptions) ORDER BY created_at DESC").bind(new Date().toISOString(), new Date().toISOString()).all<any>(),
    c.env.DB.prepare("SELECT id,plan_key,months,offer_code,amount,method,reference,note,status,review_note,created_at,reviewed_at FROM subscription_requests WHERE vendor_id=? ORDER BY created_at DESC LIMIT 10").bind(principal.tenantId).all<any>(),
    c.env.DB.prepare("SELECT key,value FROM platform_settings WHERE key IN ('grace_days','payment')").all<any>(),
  ]);
  const rows = histories.results || [];
  const now = Date.now();
  const current = rows.find((row: any) => Date.parse(row.start_date) <= now && Date.parse(row.end_date) > now) || rows[0];
  const snapshot = parse<any>(current?.snap_entitlements, {});
  const settings = Object.fromEntries((settingsResult.results || []).map((row: any) => [row.key, row.value]));
  const payment = parse<any>(settings.payment, {});
  const graceDays = Math.max(0, Number(settings.grace_days || 0));
  const planKey = config?.plan_key || snapshot.plan_key || "pro";
  const plan = (plansResult.results || []).find((item: any) => item.key === planKey);
  const hasPaidBefore = rows.some((row: any) => parse<any>(row.snap_entitlements, {}).kind === "paid");
  return c.json({
    ...stateFor(config?.paid_until || null, graceDays, snapshot.kind || null),
    kind: snapshot.kind || null, plan_key: planKey, plan_name: plan?.name || snapshot.plan_name || planKey,
    grace_days: graceDays, can_pay: principal.role === "owner",
    plans: (plansResult.results || []).map((item: any) => ({
      key: item.key, name: item.name, description: item.description, price_monthly: Number(item.price_monthly || 0),
      features: parse(item.features, []), limits: parse(item.limits, {}), options: priceOptions(item),
    })),
    offers: (offersResult.results || []).filter((offer: any) => !offer.new_businesses_only || !hasPaidBefore).map((offer: any) => ({
      id: offer.id, code: offer.code, name: offer.name, description: offer.description, discount_type: offer.discount_type,
      discount_value: Number(offer.discount_value || 0), extra_days: Number(offer.extra_days || 0),
      plan_keys: parse(offer.plan_keys, null), min_months: Number(offer.min_months || 1),
      starts_at: offer.starts_at, ends_at: offer.ends_at, new_businesses_only: !!offer.new_businesses_only,
      summary: offer.name,
    })),
    payment: principal.role === "owner" ? {
      upi_id: payment.upi_id || "", payee_name: payment.payee_name || "BIZsuit",
      bank_details: payment.bank_details || "", support_phone: payment.support_phone || "",
      support_email: payment.support_email || "", instructions: payment.instructions || "",
    } : null,
    requests: principal.role === "owner" ? (requestsResult.results || []).map((row: any) => ({ ...row, amount: Number(row.amount) })) : [],
    history: rows.map((row: any) => {
      const data = parse<any>(row.snap_entitlements, {});
      return { id: row.id, start_date: row.start_date, end_date: row.end_date, kind: data.kind || "paid",
        plan_name: data.plan_name || null, months: data.months || null, amount_paid: Number(data.amount_paid || 0),
        offer: data.offer?.name || null };
    }),
  });
});

router.post("/subscription/quote", async (c) => {
  const body = await c.req.json<any>().catch(() => null);
  if (!body || typeof body.plan_key !== "string" || !/^[a-z0-9_]{2,40}$/.test(body.plan_key) ||
      !Number.isInteger(body.months) || body.months < 1 || body.months > 60 ||
      (body.offer_code != null && (typeof body.offer_code !== "string" || body.offer_code.length > 40))) {
    return fail(c, 422, "VALIDATION_ERROR", "Invalid subscription quote");
  }
  const principal = c.get("businessPrincipal");
  const [plan, offer, paid] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM plans WHERE key=? AND is_active=1").bind(body.plan_key).first<any>(),
    body.offer_code ? c.env.DB.prepare("SELECT * FROM subscription_offers WHERE upper(code)=?").bind(body.offer_code.trim().toUpperCase()).first<any>() : Promise.resolve(null),
    c.env.DB.prepare("SELECT snap_entitlements FROM subscriptions WHERE vendor_id=?").bind(principal.tenantId).all<any>(),
  ]);
  if (!plan) return fail(c, 404, "PLAN_NOT_FOUND", "Plan not found");
  if (body.offer_code && !offer) return c.json({ ...calculateQuote(plan, body.months, null, false), offer_error: "No offer with this code" });
  const hasPaidBefore = (paid.results || []).some((row: any) => parse<any>(row.snap_entitlements, {}).kind === "paid");
  return c.json(calculateQuote(plan, body.months, offer, hasPaidBefore));
});

router.post("/subscription/requests", async (c) => {
  const principal = c.get("businessPrincipal");
  if (principal.role !== "owner") return fail(c, 403, "FORBIDDEN", "Only the owner can renew the subscription");
  const body = await c.req.json<any>().catch(() => null);
  if (!body || typeof body.plan_key !== "string" || !/^[a-z0-9_]{2,40}$/.test(body.plan_key) ||
      !Number.isInteger(body.months) || body.months < 1 || body.months > 60 ||
      typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 10000000 ||
      !["upi", "bank_transfer", "cash", "card", "cheque", "other"].includes(body.method) ||
      typeof body.reference !== "string" || body.reference.trim().length < 4 || body.reference.length > 100 ||
      (body.offer_code != null && (typeof body.offer_code !== "string" || body.offer_code.length > 40)) ||
      (body.note != null && (typeof body.note !== "string" || body.note.length > 300))) {
    return fail(c, 422, "VALIDATION_ERROR", "Invalid payment request");
  }
  const [pending, duplicate, plan, offer, paid, user] = await Promise.all([
    c.env.DB.prepare("SELECT COUNT(*) AS total FROM subscription_requests WHERE vendor_id=? AND status='pending'").bind(principal.tenantId).first<any>(),
    c.env.DB.prepare("SELECT id FROM subscription_requests WHERE reference=? AND status<>'rejected' LIMIT 1").bind(body.reference.trim()).first<any>(),
    c.env.DB.prepare("SELECT * FROM plans WHERE key=? AND is_active=1").bind(body.plan_key).first<any>(),
    body.offer_code ? c.env.DB.prepare("SELECT * FROM subscription_offers WHERE upper(code)=?").bind(body.offer_code.trim().toUpperCase()).first<any>() : Promise.resolve(null),
    c.env.DB.prepare("SELECT snap_entitlements FROM subscriptions WHERE vendor_id=?").bind(principal.tenantId).all<any>(),
    c.env.DB.prepare("SELECT email FROM global_users WHERE id=? AND is_active=1").bind(principal.userId).first<any>(),
  ]);
  if (Number(pending?.total || 0) >= 3) return fail(c, 429, "TOO_MANY_PENDING", "You already have payment requests waiting for confirmation");
  if (duplicate) return fail(c, 409, "DUPLICATE_REFERENCE", "This payment reference was already submitted");
  if (!plan) return fail(c, 404, "PLAN_NOT_FOUND", "Plan not found");
  if (body.offer_code && !offer) return fail(c, 400, "INVALID_OFFER", "No offer with this code");
  const hasPaidBefore = (paid.results || []).some((row: any) => parse<any>(row.snap_entitlements, {}).kind === "paid");
  const quote = calculateQuote(plan, body.months, offer, hasPaidBefore);
  if (body.offer_code && quote.offer_error) return fail(c, 400, "INVALID_OFFER", quote.offer_error);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const saved = await c.env.DB.prepare("INSERT INTO subscription_requests(id,vendor_id,plan_key,months,offer_code,amount,method,reference,note,status,requested_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?)")
    .bind(id, principal.tenantId, body.plan_key, body.months, body.offer_code?.trim().toUpperCase() || null,
      body.amount, body.method, body.reference.trim(), body.note?.trim() || null, user?.email || null, now).run();
  if (!saved.success) return fail(c, 503, "DATABASE_ERROR", "Could not submit payment request");
  return c.json({
    id, plan_key: body.plan_key, months: body.months, offer_code: body.offer_code?.trim().toUpperCase() || null,
    amount: body.amount, method: body.method, reference: body.reference.trim(), note: body.note?.trim() || null,
    status: "pending", review_note: null, created_at: now, reviewed_at: null, expected_amount: quote.amount,
  }, 201);
});

export default router;
