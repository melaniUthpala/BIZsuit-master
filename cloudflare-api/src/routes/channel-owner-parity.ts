import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const r = new Hono<BusinessAuthEnv>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const err = (c: any, status: 400 | 403 | 404 | 409 | 422 | 503, code: string, message: string) => c.json({ success: false, error: { code, message } }, status);
const channelRow = (row: any, secret = false) => ({
  id: row.id, code: row.code, name: row.name, enabled: row.enabled === 1,
  commission_pct: Number(row.commission_pct ?? 0), price_adjust_pct: Number(row.price_adjust_pct ?? 0),
  external_store_id: row.external_store_id ?? null, auto_accept: row.auto_accept === 1,
  ...(secret ? { webhook_secret: row.webhook_secret ?? null } : {}),
});
const secretValue = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

r.use("/channels", requireBusinessAuth);r.use("/channels/*", requireBusinessAuth);
r.use("/brands", requireBusinessAuth);r.use("/brands/*", requireBusinessAuth);
r.use("/owner/*", requireBusinessAuth);

// Sales channel configuration and channel-specific menu projection.
r.get("/channels", async (c) => {
  const p = c.get("businessPrincipal");
  const rows = await c.env.DB.prepare("SELECT * FROM sales_channels WHERE tenant_id=? ORDER BY name COLLATE NOCASE").bind(p.tenantId).all<any>();
  if (!rows.success) return err(c, 503, "DATABASE_ERROR", "Could not load sales channels");
  const canManage = p.role === "owner";
  return c.json(rows.results.map((row: any) => channelRow(row, canManage)));
});

r.get("/channels/:code/menu", requireBusinessPermission("menu.view"), async (c) => {
  const p = c.get("businessPrincipal"), code = c.req.param("code").toUpperCase();
  const channel = await c.env.DB.prepare("SELECT * FROM sales_channels WHERE tenant_id=? AND code=?").bind(p.tenantId, code).first<any>();
  if (!channel) return err(c, 404, "NOT_FOUND", "Sales channel not found");
  const categories = await c.env.DB.prepare("SELECT id,name FROM product_categories WHERE tenant_id=?").bind(p.tenantId).all<any>();
  const categoryNames = new Map(categories.results.map((x: any) => [x.id, x.name]));
  const products = await c.env.DB.prepare(`SELECT id,name,category_id,is_veg,base_price,channel_prices FROM products
    WHERE tenant_id=? AND is_active=1 ORDER BY sort_order,name COLLATE NOCASE`).bind(p.tenantId).all<any>();
  const ids = products.results.map((x: any) => x.id);
  const variants = ids.length ? await c.env.DB.prepare(`SELECT product_id,variant_name,price_modifier FROM product_variants
    WHERE product_id IN (${ids.map(() => "?").join(",")}) AND is_active=1 ORDER BY sort_order`).bind(...ids).all<any>() : { results: [] };
  const byProduct = new Map<string, any[]>();
  for (const v of variants.results) { const list = byProduct.get(v.product_id) || []; list.push(v); byProduct.set(v.product_id, list); }
  const adjust = Number(channel.price_adjust_pct || 0);
  const items = products.results.map((product: any) => {
    let overrides: any = {};
    try { const parsed = typeof product.channel_prices === "string" ? JSON.parse(product.channel_prices) : product.channel_prices; overrides = parsed?.[code] || {}; } catch { overrides = {}; }
    const base = Number(product.base_price || 0);
    const price = overrides.price !== undefined && overrides.price !== null ? Number(overrides.price) : base * (1 + adjust / 100);
    const available = overrides.available !== false;
    return { id: product.id, name: product.name, category: categoryNames.get(product.category_id) || null,
      is_veg: product.is_veg === null ? null : product.is_veg === 1, counter_price: base,
      price: Math.round(price * 100) / 100, price_source: overrides.price !== undefined && overrides.price !== null ? "item" : adjust ? "markup" : "counter",
      available, variants: (byProduct.get(product.id) || []).map((v: any) => ({ name: v.variant_name,
        price: Math.round((overrides.price !== undefined && overrides.price !== null ? Number(overrides.price) : base * (1 + adjust / 100) + Number(v.price_modifier || 0)) * 100) / 100 })) };
  });
  return c.json({ channel: channelRow(channel), items, available_count: items.filter((x: any) => x.available).length,
    hidden_count: items.filter((x: any) => !x.available).length });
});

r.put("/channels/:code", requireBusinessPermission("channels.manage"), async (c) => {
  const p = c.get("businessPrincipal"), code = c.req.param("code").toUpperCase(), b = obj(await c.req.json().catch(() => null));
  if (!b || !/^[A-Z0-9_-]{2,40}$/.test(code)) return err(c, 422, "VALIDATION_ERROR", "Invalid channel");
  const current = await c.env.DB.prepare("SELECT * FROM sales_channels WHERE tenant_id=? AND code=?").bind(p.tenantId, code).first<any>();
  if (!current) return err(c, 404, "NOT_FOUND", "Channel not found");
  const name = b.name === undefined ? current.name : b.name;
  const enabled = b.enabled === undefined ? current.enabled : b.enabled;
  const commission = b.commission_pct === undefined ? Number(current.commission_pct) : Number(b.commission_pct);
  const adjust = b.price_adjust_pct === undefined ? Number(current.price_adjust_pct) : Number(b.price_adjust_pct);
  const store = b.external_store_id === undefined ? current.external_store_id : b.external_store_id;
  const auto = b.auto_accept === undefined ? current.auto_accept : b.auto_accept;
  if (typeof name !== "string" || !name.trim() || name.length > 40 || typeof enabled !== "boolean" && enabled !== 0 && enabled !== 1 ||
      !Number.isFinite(commission) || commission < 0 || commission > 100 || !Number.isFinite(adjust) || adjust < -50 || adjust > 100 ||
      store !== null && store !== undefined && (typeof store !== "string" || store.length > 64) ||
      typeof auto !== "boolean" && auto !== 0 && auto !== 1) return err(c, 422, "VALIDATION_ERROR", "Invalid channel settings");
  await c.env.DB.prepare(`UPDATE sales_channels SET name=?,enabled=?,commission_pct=?,price_adjust_pct=?,external_store_id=?,auto_accept=?,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND code=?`).bind(name.trim(), enabled ? 1 : 0, commission, adjust, store || null, auto ? 1 : 0, p.tenantId, code).run();
  const updated = await c.env.DB.prepare("SELECT * FROM sales_channels WHERE tenant_id=? AND code=?").bind(p.tenantId, code).first<any>();
  return c.json(channelRow(updated, true));
});

r.post("/channels/:code/rotate-secret", requireBusinessPermission("channels.manage"), async (c) => {
  const p = c.get("businessPrincipal"), code = c.req.param("code").toUpperCase();
  if (p.role !== "owner") return err(c, 403, "FORBIDDEN", "Only the owner can rotate integration secrets");
  const secret = secretValue();
  const result = await c.env.DB.prepare("UPDATE sales_channels SET webhook_secret=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND code=?")
    .bind(secret, p.tenantId, code).run();
  if (!result.success || result.meta.changes !== 1) return err(c, 404, "NOT_FOUND", "Channel not found");
  const row = await c.env.DB.prepare("SELECT * FROM sales_channels WHERE tenant_id=? AND code=?").bind(p.tenantId, code).first<any>();
  return c.json(channelRow(row, true));
});

// Cloud-kitchen brands.
r.get("/brands", async (c) => {
  const p = c.get("businessPrincipal");
  const rows = await c.env.DB.prepare("SELECT id,name,is_active FROM brands WHERE tenant_id=? ORDER BY name COLLATE NOCASE").bind(p.tenantId).all<any>();
  if (!rows.success) return err(c, 503, "DATABASE_ERROR", "Could not load brands");
  return c.json(rows.results.map((x: any) => ({ ...x, is_active: x.is_active === 1 })));
});
r.post("/brands", requireBusinessPermission("menu.manage"), async (c) => {
  const p = c.get("businessPrincipal"), b = obj(await c.req.json().catch(() => null));
  if (!b || typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 60 ||
      b.is_active !== undefined && typeof b.is_active !== "boolean") return err(c, 422, "VALIDATION_ERROR", "Invalid brand details");
  const name = b.name.trim();
  if (await c.env.DB.prepare("SELECT id FROM brands WHERE tenant_id=? AND lower(name)=lower(?)").bind(p.tenantId, name).first())
    return err(c, 409, "DUPLICATE_BRAND", "A brand with this name already exists");
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO brands(id,tenant_id,name,is_active) VALUES(?,?,?,?)").bind(id, p.tenantId, name, b.is_active === false ? 0 : 1).run();
  return c.json({ id, name, is_active: b.is_active !== false }, 201);
});
r.put("/brands/:id", requireBusinessPermission("menu.manage"), async (c) => {
  const p = c.get("businessPrincipal"), id = c.req.param("id"), b = obj(await c.req.json().catch(() => null));
  if (!UUID.test(id) || !b || typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 60 ||
      typeof b.is_active !== "boolean") return err(c, 422, "VALIDATION_ERROR", "Invalid brand details");
  const current = await c.env.DB.prepare("SELECT id FROM brands WHERE id=? AND tenant_id=?").bind(id, p.tenantId).first();
  if (!current) return err(c, 404, "NOT_FOUND", "Brand not found");
  if (await c.env.DB.prepare("SELECT id FROM brands WHERE tenant_id=? AND lower(name)=lower(?) AND id<>?").bind(p.tenantId, b.name.trim(), id).first())
    return err(c, 409, "DUPLICATE_BRAND", "A brand with this name already exists");
  await c.env.DB.prepare("UPDATE brands SET name=?,is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
    .bind(b.name.trim(), b.is_active ? 1 : 0, id, p.tenantId).run();
  return c.json({ id, name: b.name.trim(), is_active: b.is_active });
});

// Owner request inbox (business owner can submit requests; only platform staff can resolve them).
r.get("/owner/requests", async (c) => {
  const p = c.get("businessPrincipal");
  if (p.role !== "owner") return err(c, 403, "FORBIDDEN", "Only the owner can view these requests");
  const rows = await c.env.DB.prepare("SELECT * FROM owner_requests WHERE vendor_id=? ORDER BY created_at DESC LIMIT 50").bind(p.tenantId).all<any>();
  if (!rows.success) return err(c, 503, "DATABASE_ERROR", "Could not load owner requests");
  return c.json(rows.results.map((x: any) => ({ id: x.id, kind: x.kind, order_ids: (() => { try { return JSON.parse(x.order_ids || "[]"); } catch { return []; } })(),
    message: x.message, status: x.status, action_taken: x.action_taken, response: x.response, created_at: x.created_at, handled_at: x.handled_at })));
});
r.post("/owner/requests", async (c) => {
  const p = c.get("businessPrincipal"), b = obj(await c.req.json().catch(() => null));
  if (p.role !== "owner") return err(c, 403, "FORBIDDEN", "Only the owner can submit these requests");
  if (!b) return err(c, 422, "VALIDATION_ERROR", "Invalid owner request");
  const rawIds: unknown = b.order_ids ?? [];
  if (!["archive_bills", "delete_bills", "other"].includes(String(b.kind)) ||
      typeof b.message !== "string" || b.message.trim().length < 5 || b.message.trim().length > 1000 ||
      !Array.isArray(rawIds) || rawIds.length > 500 ||
      rawIds.some((x: unknown) => typeof x !== "string" || !UUID.test(x)))
    return err(c, 422, "VALIDATION_ERROR", "Invalid owner request");
  const ids = rawIds as string[];
  if (b.kind !== "other" && !ids.length) return err(c, 422, "VALIDATION_ERROR", "Choose the bills");
  if (ids.length) {
    const found = await c.env.DB.prepare(`SELECT id FROM orders WHERE tenant_id=? AND id IN (${ids.map(() => "?").join(",")})`).bind(p.tenantId, ...ids).all<any>();
    if (found.results.length !== new Set(ids).size) return err(c, 404, "ORDER_NOT_FOUND", "Some bills do not belong to this business");
  }
  const pending = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM owner_requests WHERE vendor_id=? AND status='pending'").bind(p.tenantId).first<any>();
  if (Number(pending?.n || 0) >= 10) return err(c, 409, "TOO_MANY_PENDING", "You already have 10 pending requests");
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO owner_requests(id,vendor_id,kind,order_ids,message,status,requested_by) VALUES(?,?,?,?,?,'pending',?)")
    .bind(id, p.tenantId, b.kind, JSON.stringify(ids), b.message.trim(), p.staffId || null).run();
  return c.json({ id, kind: b.kind, order_ids: ids, message: b.message.trim(), status: "pending", action_taken: null, response: null,
    created_at: new Date().toISOString(), handled_at: null }, 201);
});

export default r;
