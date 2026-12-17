export type OfflineOfferLine = { productId: string; categoryId: string | null; quantity: number; amount: number };
export type OfflineOfferContext = {
  lines: OfflineOfferLine[]; channel: string; orderType: string; customerId: string | null;
  visits: number; redemptions: number; code: string | null; requireCode?: boolean; now: Date; timezone: string;
};
export type OfflineOfferResult = { eligible: boolean; reason: string | null; discount: number; freeProductId: string | null; freeQuantity: number };

function array(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}
function localParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const weekdays: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return { day: weekdays[values.weekday] ?? -1, time: values.hour + ":" + values.minute };
}
function withinWindow(now: string, start: string, end: string) {
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

/** Mirrors backend/app/services/offers.py evaluate() for the tax-free Cloudflare billing policy. */
export function evaluateOfflineOffer(offer: Record<string, unknown>, ctx: OfflineOfferContext): OfflineOfferResult {
  const no = (reason: string): OfflineOfferResult => ({ eligible: false, reason, discount: 0, freeProductId: null, freeQuantity: 0 });
  if (Number(offer.is_active) !== 1) return no("This offer is switched off");
  if (offer.starts_at && Date.parse(String(offer.starts_at)) > ctx.now.getTime()) return no("Starts later");
  if (offer.ends_at && Date.parse(String(offer.ends_at)) <= ctx.now.getTime()) return no("Expired");
  const local = localParts(ctx.now, ctx.timezone);
  const days = array(offer.days_of_week).map(Number);
  if (days.length && !days.includes(local.day)) return no("Not valid today");
  if (offer.start_time && offer.end_time && !withinWindow(local.time, String(offer.start_time).slice(0, 5), String(offer.end_time).slice(0, 5)))
    return no("Offer is outside its valid time window");
  const channels = array(offer.channels).map(v => String(v).toUpperCase());
  if (channels.length && !channels.includes(ctx.channel.toUpperCase())) return no("Not valid on this channel");
  const types = array(offer.order_types).map(v => String(v).toUpperCase());
  if (types.length && !types.includes(ctx.orderType.toUpperCase())) return no("Not valid for this order type");
  if (offer.code && ctx.requireCode && String(offer.code).toUpperCase() !== (ctx.code || "").trim().toUpperCase()) return no("Needs the offer code");
  if (offer.max_uses_total !== null && offer.max_uses_total !== undefined && Number(offer.uses_count || 0) >= Number(offer.max_uses_total))
    return no("Fully redeemed");
  const needsCustomer = offer.kind === "loyalty" || (offer.max_uses_per_customer !== null && offer.max_uses_per_customer !== undefined);
  if (needsCustomer && !ctx.customerId) return no("Add the customer to use this offer");
  if (offer.max_uses_per_customer !== null && offer.max_uses_per_customer !== undefined && ctx.redemptions >= Number(offer.max_uses_per_customer))
    return no("Customer already used this offer");
  if (offer.kind === "loyalty" && Number(offer.min_visits || 0) > 0 && ctx.visits < Number(offer.min_visits))
    return no("Not enough completed visits for this reward");
  const bill = ctx.lines.reduce((sum, line) => sum + line.amount, 0);
  if (Number(offer.min_order_amount || 0) > bill) return no("Bill is below the minimum order amount");
  let eligible = ctx.lines;
  if (offer.kind === "items") {
    const products = new Set(array(offer.product_ids).map(String));
    const categories = new Set(array(offer.category_ids).map(String));
    eligible = ctx.lines.filter(line => products.has(line.productId) || (!!line.categoryId && categories.has(line.categoryId)));
    if (!eligible.length) return no("No eligible items in the bill");
  }
  if (offer.benefit_type === "free_item") {
    if (typeof offer.free_product_id !== "string" || !offer.free_product_id) return no("Free item not set");
    return { eligible: true, reason: null, discount: 0, freeProductId: offer.free_product_id, freeQuantity: Math.max(1, Number(offer.free_quantity || 1)) };
  }
  const base = eligible.reduce((sum, line) => sum + line.amount, 0);
  const value = Number(offer.benefit_value || 0);
  let discount = offer.benefit_type === "percent" ? Math.round((base * value / 100 + Number.EPSILON) * 100) / 100 : Math.min(value, base);
  if (offer.max_discount !== null && offer.max_discount !== undefined) discount = Math.min(discount, Number(offer.max_discount));
  discount = Math.round((discount + Number.EPSILON) * 100) / 100;
  if (discount <= 0) return no("Nothing to discount");
  return { eligible: true, reason: null, discount, freeProductId: null, freeQuantity: 0 };
}
