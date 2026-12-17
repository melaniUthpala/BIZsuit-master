import { Hono } from "hono";

type Env = { Bindings: { DB: D1Database; CACHE?: KVNamespace } };
const r = new Hono<Env>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const channels = new Set(["SWIGGY", "ZOMATO", "ONDC", "MAGICPIN", "OTHER"]);
const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const jsonError = (c: any, status: number, code: string, message: string) =>
  c.json({ success: false, error: { code, message } }, status);
const asObject = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

async function rateLimit(c: any, tenantId: string, channel: string): Promise<boolean> {
  if (!c.env.CACHE) return false;
  const key = "integration:" + tenantId + ":" + channel + ":" + Math.floor(Date.now() / 60000);
  const count = Number(await c.env.CACHE.get(key) || 0);
  if (count >= 120) return false;
  await c.env.CACHE.put(key, String(count + 1), { expirationTtl: 120 });
  return true;
}

async function validSignature(secret: string, body: ArrayBuffer, supplied: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  const expected = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  let diff = expected.length ^ supplied.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.toLowerCase().charCodeAt(i);
  return diff === 0;
}

/**
 * Signed inbound aggregator order endpoint.
 * Signature contract matches FastAPI: lowercase/uppercase hex HMAC-SHA256 of raw body.
 * Idempotency is enforced by the unique (tenant, channel, external_order_id) index.
 * Prepaid settlement is deliberately rejected until the full billing reversal/settlement
 * parity is deployed; it must never be marked paid without inventory and invoice settlement.
 */
r.post("/integrations/:channel/orders/:tenantId", async c => {
  const tenantId = c.req.param("tenantId");
  const channel = c.req.param("channel").toUpperCase();
  if (!UUID.test(tenantId) || !channels.has(channel)) return jsonError(c, 404, "NOT_FOUND", "Unknown channel or business");
  if (!(await rateLimit(c, tenantId, channel))) return jsonError(c, 429, "RATE_LIMITED", "Too many integration requests");
  const raw = await c.req.arrayBuffer();
  if (raw.byteLength > 256 * 1024) return jsonError(c, 413, "PAYLOAD_TOO_LARGE", "Payload exceeds 256 KB");

  const salesChannel = await c.env.DB.prepare(
    "SELECT enabled,webhook_secret,price_adjust_pct,commission_pct,auto_accept FROM sales_channels WHERE tenant_id=? AND code=? LIMIT 1"
  ).bind(tenantId, channel).first<{enabled:number;webhook_secret:string|null;price_adjust_pct:number;commission_pct:number;auto_accept:number}>();
  const signature = c.req.header("X-BIZsuit-Signature") || "";
  if (!salesChannel?.webhook_secret || !(await validSignature(salesChannel.webhook_secret, raw, signature)))
    return jsonError(c, 401, "INVALID_SIGNATURE", "Webhook signature is invalid");
  if (salesChannel.enabled !== 1) return jsonError(c, 403, "CHANNEL_DISABLED", "This sales channel is disabled");

  let payload: Record<string, unknown> | null;
  try { payload = asObject(JSON.parse(new TextDecoder().decode(raw))); } catch { payload = null; }
  if (!payload) return jsonError(c, 422, "INVALID_PAYLOAD", "A JSON object is required");
  const externalId = payload.external_order_id;
  const items = payload.items;
  const orderType = payload.order_type === "TAKEAWAY" ? "takeaway" : "delivery";
  if (typeof externalId !== "string" || !externalId.trim() || externalId.length > 64 ||
      !Array.isArray(items) || items.length < 1 || items.length > 100 ||
      (payload.prepaid === undefined ? true : payload.prepaid) === true ||
      payload.customer_name !== undefined && payload.customer_name !== null && (typeof payload.customer_name !== "string" || payload.customer_name.length > 100) ||
      payload.customer_phone !== undefined && payload.customer_phone !== null && (typeof payload.customer_phone !== "string" || !/^\+?[0-9][0-9\s().-]{5,30}$/.test(payload.customer_phone)) ||
      payload.delivery_address !== undefined && payload.delivery_address !== null && (typeof payload.delivery_address !== "string" || payload.delivery_address.length > 500) ||
      payload.notes !== undefined && payload.notes !== null && (typeof payload.notes !== "string" || payload.notes.length > 500)) {
    return jsonError(c, 422, "INVALID_PAYLOAD", payload.prepaid === true
      ? "Prepaid aggregator orders are not enabled until Cloudflare invoice and stock settlement parity is complete"
      : "Invalid external order details");
  }

  const existing = await c.env.DB.prepare(
    "SELECT id,code,status,payment_status,total_amount FROM orders WHERE tenant_id=? AND channel=? AND external_order_id=? LIMIT 1"
  ).bind(tenantId, channel, externalId.trim()).first<Record<string, unknown>>();
  if (existing) return c.json({ success: true, ...existing, created: false });

  const location = await c.env.DB.prepare("SELECT id FROM locations WHERE tenant_id=? ORDER BY created_at,id LIMIT 1")
    .bind(tenantId).first<{id:string}>();
  if (!location) return jsonError(c, 503, "LOCATION_NOT_CONFIGURED", "Business location is unavailable");

  // Mirror FastAPI's customer resolution: match by phone within the tenant, creating a
  // zero-points guest customer when a phone is supplied but no match exists.
  const customerPhone = typeof payload.customer_phone === "string"
    ? payload.customer_phone.replace(/ /g, "")
    : null;
  let customerId: string | null = null;
  let resolvedCustomerName = typeof payload.customer_name === "string" ? payload.customer_name : null;
  let customerInsert: D1PreparedStatement | null = null;
  if (customerPhone) {
    const customer = await c.env.DB.prepare("SELECT id,name FROM customers WHERE tenant_id=? AND phone=? LIMIT 1")
      .bind(tenantId, customerPhone).first<{id:string;name:string}>();
    if (customer) {
      customerId = customer.id;
      if (!resolvedCustomerName) resolvedCustomerName = customer.name;
    } else {
      customerId = crypto.randomUUID();
      resolvedCustomerName = resolvedCustomerName?.trim() || "Guest";
      customerInsert = c.env.DB.prepare(
        "INSERT INTO customers(id,tenant_id,name,phone,points,created_at,updated_at) VALUES(?,?,?,?,0,?,?)"
      ).bind(customerId, tenantId, resolvedCustomerName, customerPhone, '', nowPlaceholder());
    }
  }

  const normalized: Array<{productId:string;name:string;quantity:number;unitPrice:number;subtotal:number;notes:string|null;toKitchen:boolean}> = [];
  let subtotal = 0;
  let toKitchen = false;
  for (const rawItem of items) {
    const item = asObject(rawItem);
    if (!item || !Number.isSafeInteger(item.quantity) || Number(item.quantity) < 1 || Number(item.quantity) > 999 ||
        (item.product_id !== undefined && item.product_id !== null && (typeof item.product_id !== "string" || !UUID.test(item.product_id))) ||
        (item.sku !== undefined && item.sku !== null && (typeof item.sku !== "string" || item.sku.length > 48)) ||
        (item.name !== undefined && item.name !== null && (typeof item.name !== "string" || item.name.length > 120)) ||
        (item.notes !== undefined && item.notes !== null && (typeof item.notes !== "string" || item.notes.length > 200)))
      return jsonError(c, 422, "INVALID_ITEM", "An order item is invalid");
    if (!item.product_id && !item.sku && !item.name) return jsonError(c, 422, "PRODUCT_IDENTIFIER_REQUIRED", "Each item needs product_id, sku or name");
    let product;
    if (item.product_id) {
      product = await c.env.DB.prepare("SELECT id,name,base_price,channel_prices,print_to_kitchen,is_active FROM products WHERE id=? AND tenant_id=?")
        .bind(item.product_id, tenantId).first<any>();
    } else if (item.sku) {
      product = await c.env.DB.prepare("SELECT id,name,base_price,channel_prices,print_to_kitchen,is_active FROM products WHERE tenant_id=? AND is_active=1 AND (sku=? OR barcode=?) LIMIT 1")
        .bind(tenantId, item.sku, item.sku).first<any>();
    } else {
      product = await c.env.DB.prepare("SELECT id,name,base_price,channel_prices,print_to_kitchen,is_active FROM products WHERE tenant_id=? AND is_active=1 AND lower(name)=lower(?) LIMIT 1")
        .bind(tenantId, String(item.name).trim()).first<any>();
    }
    if (!product || product.is_active !== 1) return jsonError(c, 422, "PRODUCT_NOT_FOUND", "An order item could not be matched to an active product");
    let overrides: Record<string, {price?:number;available?:boolean}> = {};
    try { overrides = product.channel_prices ? JSON.parse(String(product.channel_prices)) : {}; }
    catch { return jsonError(c, 503, "MENU_CONFIGURATION_INVALID", "Channel pricing is invalid for a product"); }
    const override = overrides[channel] || {};
    if (override.available === false) return jsonError(c, 422, "PRODUCT_UNAVAILABLE", "A product is unavailable on this sales channel");
    const markup = Number(salesChannel.price_adjust_pct || 0);
    // Match backend channel_menu.unit_price: an explicit channel price wins; otherwise a
    // configured percentage markup is rounded to the nearest whole rupee (half-up).
    const unitPrice = override.price !== undefined
      ? money(Number(override.price))
      : markup
        ? Math.floor(Number(product.base_price) * (1 + markup / 100) + 0.5)
        : money(Number(product.base_price));
    if (!Number.isFinite(unitPrice) || unitPrice < 0) return jsonError(c, 503, "MENU_CONFIGURATION_INVALID", "Product price is invalid");
    const quantity = Number(item.quantity), line = money(unitPrice * quantity);
    subtotal = money(subtotal + line);
    const kitchen = product.print_to_kitchen === 1;
    toKitchen ||= kitchen;
    normalized.push({productId:product.id,name:product.name,quantity,unitPrice,subtotal:line,notes:(item.notes as string|null) ?? null,toKitchen:kitchen});
  }

  const orderId = crypto.randomUUID(), now = new Date().toISOString();
  if (customerInsert) {
    // Bind the same timestamp used by the order for deterministic customer history.
    customerInsert = c.env.DB.prepare(
      "INSERT INTO customers(id,tenant_id,name,phone,points,created_at,updated_at) VALUES(?,?,?,?,0,?,?)"
    ).bind(customerId, tenantId, resolvedCustomerName, customerPhone, now, now);
  }
  const code = orderId.replace(/-/g, "").slice(0, 10).toUpperCase();
  const status = salesChannel.auto_accept === 1 ? "open" : "placed";
  const kotId = status === "open" && toKitchen ? crypto.randomUUID() : null;
  const day = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Colombo"}).format(new Date());
  const counter = await c.env.DB.prepare("INSERT INTO tenant_counters(tenant_id,name,value) VALUES(?,?,1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=value+1 RETURNING value")
    .bind(tenantId, "token:" + day).first<{value:number}>();
  if (!counter) return jsonError(c, 503, "COUNTER_UNAVAILABLE", "Could not allocate order token");
  const kotCounter = kotId ? await c.env.DB.prepare("INSERT INTO tenant_counters(tenant_id,name,value) VALUES(?,?,1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=value+1 RETURNING value")
    .bind(tenantId, "kot:" + day).first<{value:number}>() : null;
  if (kotId && !kotCounter) return jsonError(c, 503, "COUNTER_UNAVAILABLE", "Could not allocate kitchen ticket number");
  const commission = money(subtotal * Number(salesChannel.commission_pct || 0) / 100);
  const statements: D1PreparedStatement[] = [
    ...(customerInsert ? [customerInsert] : []),
    c.env.DB.prepare(`INSERT INTO orders(id,tenant_id,location_id,customer_id,code,token_no,type,channel,external_order_id,status,payment_status,
      customer_name,customer_phone,delivery_address,notes,subtotal,discount_amount,tax_amount,total_amount,commission_amount,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,'unpaid',?,?,?,?,?,0,0,?,?,?,?)`)
      .bind(orderId,tenantId,location.id,customerId,code,counter.value,orderType,channel,externalId.trim(),status,
        resolvedCustomerName,payload.customer_phone ?? null,payload.delivery_address ?? null,payload.notes ?? null,
        subtotal,subtotal,commission,now,now),
  ];
  if (kotId) statements.push(c.env.DB.prepare("INSERT INTO kots(id,tenant_id,order_id,kot_no,status,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?)")
    .bind(kotId,tenantId,orderId,kotCounter!.value,now,now));
  for (const item of normalized) statements.push(c.env.DB.prepare(`INSERT INTO order_items(id,order_id,product_id,kot_id,name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status,status_at,created_at)
    VALUES(?,?,?,?,?,?,?,0,0,?,?,?, ?,?)`)
    .bind(crypto.randomUUID(),orderId,item.productId,item.toKitchen?kotId:null,item.name,item.quantity,item.unitPrice,item.subtotal,item.notes,
      item.toKitchen && kotId ? "pending" : null,item.toKitchen && kotId ? now : null,now));
  const saved = await c.env.DB.batch(statements);
  if (saved.some(x => !x.success)) {
    const duplicate = await c.env.DB.prepare("SELECT id,code,status,payment_status,total_amount FROM orders WHERE tenant_id=? AND channel=? AND external_order_id=? LIMIT 1")
      .bind(tenantId,channel,externalId.trim()).first<Record<string,unknown>>();
    if (duplicate) return c.json({success:true,...duplicate,created:false});
    return jsonError(c,503,"ORDER_CREATE_FAILED","Could not safely save the aggregator order");
  }
  await c.env.DB.prepare("INSERT INTO audit_logs(id,tenant_id,action,entity_type,entity_id,summary,created_at) VALUES(?,?,?,'order',?,?,?)")
    .bind(crypto.randomUUID(),tenantId,"integration.order_received",orderId,"Received "+channel+" order "+externalId.trim(),now).run();
  return c.json({success:true,id:orderId,code,status,payment_status:"unpaid",total_amount:subtotal,commission_amount:commission,created:true},201);
});

export default r;
