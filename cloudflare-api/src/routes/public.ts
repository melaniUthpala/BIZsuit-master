import { Hono } from "hono";

type PublicEnv = { Bindings: { DB: D1Database } };
const routes = new Hono<PublicEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (value: unknown) => Number(Number(value || 0).toFixed(2));

/**
 * Public customer menu and QR table lookup.
 * These routes deliberately expose only active, channel-eligible catalogue fields.
 * Order placement is kept separate until its inventory, offer, payment-claim and
 * idempotency semantics can be migrated together.
 */
routes.get("/public/:tenantId/menu", async (c) => {
  const tenantId = c.req.param("tenantId");
  const channel = c.req.query("channel") || "ONLINE";
  if (!UUID_RE.test(tenantId) || !["ONLINE", "QR"].includes(channel)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid business or sales channel" } }, 400);
  }

  const settings = await c.env.DB.prepare(`
    SELECT business_name,address,phone,currency_symbol,prices_include_tax,fssai,
      store_enabled,qr_ordering_enabled,qr_payment_mode,upi_id
    FROM business_settings WHERE tenant_id=? LIMIT 1
  `).bind(tenantId).first<Record<string, unknown>>();
  if (!settings) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Business not found" } }, 404);
  if (channel === "ONLINE" && Number(settings.store_enabled) !== 1) {
    return c.json({ success: false, error: { code: "CHANNEL_DISABLED", message: "Online ordering is not available right now" } }, 403);
  }
  if (channel === "QR" && Number(settings.qr_ordering_enabled) !== 1) {
    return c.json({ success: false, error: { code: "CHANNEL_DISABLED", message: "Table ordering is not available right now" } }, 403);
  }

  const channelRow = await c.env.DB.prepare(
    "SELECT enabled,price_adjust_pct FROM sales_channels WHERE tenant_id=? AND code=? LIMIT 1",
  ).bind(tenantId, channel).first<{ enabled: number; price_adjust_pct: number }>();
  if (channelRow && Number(channelRow.enabled) !== 1) {
    return c.json({ success: false, error: { code: "CHANNEL_DISABLED", message: "This ordering channel is currently disabled" } }, 403);
  }
  const adjustment = Number(channelRow?.price_adjust_pct || 0);
  const [categories, products] = await Promise.all([
    c.env.DB.prepare(`SELECT id,name FROM product_categories WHERE tenant_id=? AND is_active=1 ORDER BY sort_order,name COLLATE NOCASE`)
      .bind(tenantId).all<{ id: string; name: string }>(),
    c.env.DB.prepare(`SELECT id,name,description,base_price,category_id,is_veg,channel_prices
      FROM products WHERE tenant_id=? AND is_active=1 ORDER BY sort_order,name COLLATE NOCASE`)
      .bind(tenantId).all<Record<string, unknown>>(),
  ]);
  if (!categories.success || !products.success) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load the public menu" } }, 503);
  }

  const productIds = products.results.map((p) => String(p.id));
  const variantsByProduct = new Map<string, Array<{ id: string; name: string; price: number }>>();
  if (productIds.length) {
    const placeholders = productIds.map(() => "?").join(",");
    const variants = await c.env.DB.prepare(`SELECT v.id,v.product_id,v.variant_name,v.price_modifier
      FROM product_variants v INNER JOIN products p ON p.id=v.product_id
      WHERE p.tenant_id=? AND p.is_active=1 AND v.is_active=1 AND v.product_id IN (${placeholders})
      ORDER BY v.sort_order,v.variant_name`).bind(tenantId, ...productIds)
      .all<{ id: string; product_id: string; variant_name: string; price_modifier: number }>();
    if (!variants.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load menu options" } }, 503);
    for (const variant of variants.results) {
      const list = variantsByProduct.get(variant.product_id) || [];
      list.push({ id: variant.id, name: variant.variant_name, price: money(Number(variant.price_modifier)) });
      variantsByProduct.set(variant.product_id, list);
    }
  }

  const visibleProducts = products.results.flatMap((product) => {
    let channelPrices: Record<string, { price?: number; available?: boolean }> = {};
    try { channelPrices = product.channel_prices ? JSON.parse(String(product.channel_prices)) : {}; } catch { channelPrices = {}; }
    const override = channelPrices[channel] || {};
    if (override.available === false) return [];
    const base = override.price !== undefined ? Number(override.price) : Number(product.base_price) * (1 + adjustment / 100);
    const options = (variantsByProduct.get(String(product.id)) || []).map((variant) => ({
      ...variant, price: money(base + variant.price),
    }));
    return [{
      id: String(product.id), name: String(product.name), description: product.description ?? null,
      price: money(base), category_id: product.category_id ?? null,
      is_veg: product.is_veg == null ? null : Number(product.is_veg) === 1,
      variants: options,
    }];
  });

  const mode = String(settings.qr_payment_mode || "counter");
  const upiEnabled = ["upi", "both"].includes(mode) && Boolean(settings.upi_id);
  return c.json({
    business: {
      name: settings.business_name, address: settings.address, phone: settings.phone,
      currency_symbol: settings.currency_symbol || "Rs.", prices_include_tax: Number(settings.prices_include_tax) === 1,
      fssai: settings.fssai,
    },
    ordering: {
      store: Number(settings.store_enabled) === 1,
      qr: Number(settings.qr_ordering_enabled) === 1,
      qr_payment: {
        counter: ["counter", "both"].includes(mode), upi: upiEnabled,
        upi_id: upiEnabled ? settings.upi_id : null, payee_name: settings.business_name,
      },
    },
    categories: categories.results,
    products: visibleProducts,
  });
});

routes.get("/public/:tenantId/tables/:tableId", async (c) => {
  const tenantId = c.req.param("tenantId");
  const tableId = c.req.param("tableId");
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(tableId)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid business or table id" } }, 400);
  }
  const table = await c.env.DB.prepare(`SELECT id,table_number FROM tables
    WHERE id=? AND tenant_id=? AND is_active=1 LIMIT 1`).bind(tableId, tenantId)
    .first<{ id: string; table_number: string }>();
  if (!table) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Table not found" } }, 404);
  return c.json(table);
});

export default routes;
