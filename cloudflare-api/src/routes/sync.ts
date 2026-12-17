import { Hono } from "hono";
import { requireBusinessAuth, type BusinessAuthEnv } from "../lib/business-auth";

const sync = new Hono<BusinessAuthEnv>();
sync.use("*", requireBusinessAuth);

type Row = Record<string, unknown>;
const MAX_CUSTOMERS = 2000;

/**
 * Authenticated offline snapshot/delta pull.
 * The client sends the server_time returned by its previous pull. A five-second
 * overlap avoids losing updates when client and Worker clocks differ.
 */
sync.post("/sync/pull", async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => ({}));
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  }
  const rawSince = (body as Record<string, unknown>).since;
  let since: string | null = null;
  if (rawSince !== undefined && rawSince !== null) {
    if (typeof rawSince !== "string" || !Number.isFinite(Date.parse(rawSince))) {
      return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "since must be a valid ISO timestamp" } }, 400);
    }
    since = new Date(Date.parse(rawSince) - 5000).toISOString();
  }
  const serverTime = new Date().toISOString();
  const delta = since ? " AND updated_at > ?" : "";
  const bindTenant = (sql: string) => c.env.DB.prepare(sql).bind(...(since ? [tenantId, since] : [tenantId]));

  const [settings, channels, categories, products, tables, brands, customers, taxClasses] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM business_settings WHERE tenant_id=? LIMIT 1").bind(tenantId).first<Row>(),
    c.env.DB.prepare("SELECT code,name,enabled,commission_pct,price_adjust_pct,auto_accept,updated_at FROM sales_channels WHERE tenant_id=? ORDER BY code").bind(tenantId).all<Row>(),
    bindTenant(`SELECT id,name,sort_order,is_active,updated_at FROM product_categories WHERE tenant_id=?${delta} ORDER BY sort_order,name`).all<Row>(),
    bindTenant(`SELECT * FROM products WHERE tenant_id=?${delta} ORDER BY sort_order,name`).all<Row>(),
    bindTenant(`SELECT id,location_id,table_number,section,capacity,status,current_order_id,assigned_staff_id,is_active,updated_at FROM tables WHERE tenant_id=?${delta} ORDER BY table_number`).all<Row>(),
    bindTenant(`SELECT id,name,is_active,updated_at FROM brands WHERE tenant_id=?${delta} ORDER BY name`).all<Row>(),
    c.env.DB.prepare(`SELECT id,name,phone,email,notes,marketing_opt_in,points,total_spent,visits,last_visit_at,created_at,updated_at
      FROM customers WHERE tenant_id=?${delta} ORDER BY updated_at DESC LIMIT ${MAX_CUSTOMERS}`)
      .bind(...(since ? [tenantId, since] : [tenantId])).all<Row>(),
    c.env.DB.prepare(`SELECT id,name,code,hsn_sac,is_active,updated_at FROM tax_classes WHERE tenant_id=? ORDER BY name`).bind(tenantId).all<Row>(),
  ]);
  const required = [channels,categories,products,tables,brands,customers,taxClasses];
  if (required.some((result) => !result.success)) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not build offline snapshot" } }, 503);
  }
  if (!settings) return c.json({ success: false, error: { code: "SETTINGS_NOT_FOUND", message: "Business settings are unavailable" } }, 503);

  // Select variants through the same tenant-scoped product query instead of building
  // an IN (?, ?, ...) list. Large catalogues can exceed SQLite/D1 bind-variable limits.
  const variantResult = await c.env.DB.prepare(`SELECT v.id,v.product_id,v.variant_name,v.price_modifier,v.sort_order,v.is_active
    FROM product_variants v INNER JOIN products p ON p.id=v.product_id
    WHERE p.tenant_id=?${since ? " AND p.updated_at > ?" : ""} ORDER BY v.sort_order,v.variant_name`)
    .bind(...(since ? [tenantId, since] : [tenantId])).all<Row>();
  if (!variantResult.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load product variants" } }, 503);
  const variants = variantResult.results;
  const variantsByProduct = new Map<string, Row[]>();
  for (const variant of variants) {
    const key = String(variant.product_id);
    variantsByProduct.set(key, [...(variantsByProduct.get(key) || []), variant]);
  }

  // Tax classes are tenant-scoped; join rates to their parent classes so this query
  // also remains safe when a business has many tax classes.
  const rateResult = await c.env.DB.prepare(`SELECT r.id,r.tax_class_id,r.effective_from,r.components,r.total_rate,r.note,r.source
    FROM tax_class_rates r INNER JOIN tax_classes tc ON tc.id=r.tax_class_id
    WHERE tc.tenant_id=? ORDER BY r.effective_from`)
    .bind(tenantId).all<Row>();
  if (!rateResult.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load tax rates" } }, 503);
  const rates = rateResult.results;
  const ratesByClass = new Map<string, Row[]>();
  for (const rate of rates) {
    const key = String(rate.tax_class_id);
    ratesByClass.set(key, [...(ratesByClass.get(key) || []), rate]);
  }

  return c.json({
    server_time: serverTime,
    full: since === null,
    settings,
    channels: channels.results,
    categories: categories.results,
    products: products.results.map((product) => ({
      ...product, variants: variantsByProduct.get(String(product.id)) || [],
    })),
    tables: tables.results,
    brands: brands.results,
    customers: customers.results,
    tax: {
      registration: settings.gst_registration,
      default_tax_class_id: settings.default_tax_class_id,
      classes: taxClasses.results.map((taxClass) => ({
        ...taxClass, rates: ratesByClass.get(String(taxClass.id)) || [],
      })),
    },
  });
});

export default sync;
