import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessRoles } from "../lib/business-auth";

type Bindings = { DB: D1Database; JWT_SECRET: string };
type Variables = {
  businessPrincipal: {
    userId: string; tenantId: string; staffId: string; role: string;
    sessionId: string; sessionVersion: number;
  };
};
const catalog = new Hono<{ Bindings: Bindings; Variables: Variables }>();
const canViewMenu = [requireBusinessAuth, requireBusinessRoles("owner", "manager", "cashier", "waiter", "kitchen")];

catalog.get("/catalog/categories", ...canViewMenu, async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const includeInactive = c.req.query("include_inactive") === "true";
  const sql = `SELECT id, name, sort_order, is_active
    FROM product_categories WHERE tenant_id = ? ${includeInactive ? "" : "AND is_active = 1"}
    ORDER BY sort_order ASC, name COLLATE NOCASE ASC`;
  const result = await c.env.DB.prepare(sql).bind(tenantId).all<{
    id: string; name: string; sort_order: number; is_active: number;
  }>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load categories" } }, 503);
  return c.json(result.results.map((row) => ({ ...row, is_active: row.is_active === 1 })));
});

catalog.get("/catalog/products", ...canViewMenu, async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const q = (c.req.query("q") || "").trim().slice(0, 60);
  const categoryId = c.req.query("category_id");
  const includeInactive = c.req.query("include_inactive") === "true";
  const onlyInactive = c.req.query("only_inactive") === "true";
  const limitRaw = c.req.query("limit");
  const offsetRaw = c.req.query("offset") || "0";
  const limit = limitRaw === undefined ? null : Number(limitRaw);
  const offset = Number(offsetRaw);
  if ((limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) ||
      !Number.isInteger(offset) || offset < 0) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid pagination" } }, 400);
  }
  const filters = [
    "tenant_id = ?",
    onlyInactive ? "is_active = 0" : includeInactive ? "1 = 1" : "is_active = 1",
  ];
  const values: unknown[] = [tenantId];
  if (categoryId) { filters.push("category_id = ?"); values.push(categoryId); }
  if (q) {
    filters.push("(name LIKE ? ESCAPE '\\\\' COLLATE NOCASE OR barcode = ? OR sku LIKE ? ESCAPE '\\\\' COLLATE NOCASE)");
    const escaped = q.replace(/[\\%_]/g, "\\\\$&");
    values.push(`%${escaped}%`, q, `%${escaped}%`);
  }
  const where = filters.join(" AND ");
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM products WHERE ${where}`)
    .bind(...values).first<{ total: number }>();
  if (!count) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not count products" } }, 503);
  const pageSql = `SELECT id, name, description, base_price, cost_price, tax_rate, tax_class_id,
    channel_prices, category_id, brand_id, barcode, sku, unit, is_veg, is_active,
    print_to_kitchen, track_stock, low_stock_threshold, sort_order
    FROM products WHERE ${where} ORDER BY sort_order ASC, name COLLATE NOCASE ASC
    ${limit === null ? "" : "LIMIT ? OFFSET ?"}`;
  const pageValues = limit === null ? values : [...values, limit, offset];
  const rows = await c.env.DB.prepare(pageSql).bind(...pageValues).all<Record<string, unknown>>();
  if (!rows.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load products" } }, 503);
  const ids = rows.results.map((row) => String(row.id));
  const variantsByProduct = new Map<string, Array<{ id: string; name: string; price: number }>>();
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(", ");
    const variants = await c.env.DB.prepare(`SELECT v.id, v.product_id, v.variant_name, v.price_modifier, p.base_price
      FROM product_variants v INNER JOIN products p ON p.id = v.product_id
      WHERE p.tenant_id = ? AND p.id IN (${placeholders}) AND v.is_active = 1
      ORDER BY v.sort_order ASC`).bind(tenantId, ...ids).all<{
        id: string; product_id: string; variant_name: string; price_modifier: number; base_price: number;
      }>();
    if (!variants.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load product options" } }, 503);
    for (const v of variants.results) {
      const list = variantsByProduct.get(v.product_id) || [];
      list.push({ id: v.id, name: v.variant_name, price: Number(v.base_price) + Number(v.price_modifier) });
      variantsByProduct.set(v.product_id, list);
    }
  }
  c.header("X-Total-Count", String(count.total));
  return c.json(rows.results.map((row) => ({
    ...row,
    base_price: Number(row.base_price),
    cost_price: row.cost_price == null ? null : Number(row.cost_price),
    tax_rate: row.tax_rate == null ? null : Number(row.tax_rate),
    channel_prices: row.channel_prices ? JSON.parse(String(row.channel_prices)) : {},
    is_veg: row.is_veg == null ? null : row.is_veg === 1,
    is_active: row.is_active === 1,
    print_to_kitchen: row.print_to_kitchen === 1,
    track_stock: row.track_stock === 1,
    variants: variantsByProduct.get(String(row.id)) || [],
  })));
});

catalog.get("/catalog/products/by-barcode/:code", ...canViewMenu, async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const code = c.req.param("code").trim().slice(0, 48);
  const product = await c.env.DB.prepare(`SELECT id, name, description, base_price, cost_price, tax_rate,
    tax_class_id, channel_prices, category_id, brand_id, barcode, sku, unit, is_veg, is_active,
    print_to_kitchen, track_stock, low_stock_threshold, sort_order
    FROM products WHERE tenant_id = ? AND is_active = 1 AND (barcode = ? OR sku = ?) LIMIT 1`)
    .bind(tenantId, code, code).first<Record<string, unknown>>();
  if (!product) return c.json({ success: false, error: { code: "NOT_FOUND", message: "No product with this barcode" } }, 404);
  const variants = await c.env.DB.prepare(`SELECT id, variant_name, price_modifier FROM product_variants
    WHERE product_id = ? AND is_active = 1 ORDER BY sort_order ASC`).bind(product.id).all<{
      id: string; variant_name: string; price_modifier: number;
    }>();
  if (!variants.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load product options" } }, 503);
  return c.json({
    ...product,
    base_price: Number(product.base_price),
    cost_price: product.cost_price == null ? null : Number(product.cost_price),
    tax_rate: product.tax_rate == null ? null : Number(product.tax_rate),
    channel_prices: product.channel_prices ? JSON.parse(String(product.channel_prices)) : {},
    is_veg: product.is_veg == null ? null : product.is_veg === 1,
    is_active: product.is_active === 1,
    print_to_kitchen: product.print_to_kitchen === 1,
    track_stock: product.track_stock === 1,
    variants: variants.results.map((v) => ({ id: v.id, name: v.variant_name, price: Number(product.base_price) + Number(v.price_modifier) })),
  });
});

export default catalog;
