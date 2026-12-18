import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const catalog = new Hono<BusinessAuthEnv>();
catalog.use("/catalog", requireBusinessAuth, requireBusinessPermission("menu.view"));
catalog.use("/catalog/*", requireBusinessAuth, requireBusinessPermission("menu.view"));

catalog.get("/catalog/categories", async (c) => {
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

catalog.get("/catalog/products", async (c) => {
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
    filters.push("(instr(lower(name), lower(?)) > 0 OR barcode = ? OR instr(lower(sku), lower(?)) > 0)");
    values.push(q, q, q);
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

catalog.get("/catalog/products/by-barcode/:code", async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const code = (c.req.param("code") || "").trim().slice(0, 48);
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



function ean13WithCheck(twelve: string): string {
  const digits = twelve.split("").map(Number);
  const sum = digits.reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 1 : 3), 0);
  return twelve + String((10 - (sum % 10)) % 10);
}

catalog.post("/catalog/products/:id/barcode", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product id" } }, 400);

  const product = await c.env.DB.prepare("SELECT id, barcode FROM products WHERE id = ? AND tenant_id = ? LIMIT 1")
    .bind(id, tenantId).first<{ id: string; barcode: string | null }>();
  if (!product) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  if (product.barcode) return c.json({ success: false, error: { code: "CONFLICT", message: "Product already has a barcode" } }, 409);

  const latest = await c.env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM product_versions WHERE tenant_id = ? AND product_id = ?")
    .bind(tenantId, id).first<{ version: number }>();
  if (Number(latest?.version || 0) === 0) {
    const baseline = await productSnapshot(c, tenantId, id);
    if (!baseline) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
    const principal = c.get("businessPrincipal");
    const saved = await c.env.DB.prepare("INSERT INTO product_versions (id, tenant_id, product_id, version, snapshot, change, changed_by_staff_id, changed_by_name) VALUES (?, ?, ?, 1, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), tenantId, id, JSON.stringify(baseline), "Existing item (history starts here)", principal.staffId, null).run();
    if (!saved.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not initialize product history" } }, 503);
  }

  let barcode: string | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const counter = await c.env.DB.prepare(`INSERT INTO tenant_counters (tenant_id, name, value) VALUES (?, 'barcode', 1)
      ON CONFLICT(tenant_id, name) DO UPDATE SET value = tenant_counters.value + 1 RETURNING value`)
      .bind(tenantId).first<{ value: number }>();
    if (!counter) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not allocate barcode" } }, 503);
    const candidate = ean13WithCheck("2" + String(Number(counter.value) % 100000000000).padStart(11, "0"));
    const duplicate = await c.env.DB.prepare("SELECT id FROM products WHERE tenant_id = ? AND barcode = ? LIMIT 1")
      .bind(tenantId, candidate).first();
    if (!duplicate) { barcode = candidate; break; }
  }
  if (!barcode) return c.json({ success: false, error: { code: "BARCODE_ALLOCATION_FAILED", message: "Could not allocate a barcode, try again" } }, 500);

  const updated = await c.env.DB.prepare("UPDATE products SET barcode = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND (barcode IS NULL OR barcode = '')")
    .bind(barcode, id, tenantId).run();
  if (!updated.success || updated.meta.changes === 0) return c.json({ success: false, error: { code: "CONFLICT", message: "Product barcode changed; refresh and try again" } }, 409);
  try {
    await appendProductVersion(c, tenantId, id, "Barcode changed");
  } catch {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Barcode saved but product history could not be recorded" } }, 503);
  }
  const saved = await productSnapshot(c, tenantId, id);
  return c.json(saved);
});

catalog.get("/catalog/products/:id", async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product id" } }, 400);
  }

  const product = await c.env.DB.prepare(`SELECT id, name, description, base_price, cost_price, tax_rate,
    tax_class_id, channel_prices, category_id, brand_id, barcode, sku, unit, is_veg, is_active,
    print_to_kitchen, track_stock, low_stock_threshold, sort_order
    FROM products WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(id, tenantId).first<Record<string, unknown>>();
  if (!product) {
    return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  }

  const variants = await c.env.DB.prepare(`SELECT v.id, v.variant_name, v.price_modifier, p.base_price
    FROM product_variants v INNER JOIN products p ON p.id = v.product_id
    WHERE p.id = ? AND p.tenant_id = ? AND v.is_active = 1
    ORDER BY v.sort_order ASC`).bind(id, tenantId).all<{
      id: string; variant_name: string; price_modifier: number; base_price: number;
    }>();
  if (!variants.success) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load product options" } }, 503);
  }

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
    variants: variants.results.map((v) => ({
      id: v.id,
      name: v.variant_name,
      price: Number(v.base_price) + Number(v.price_modifier),
    })),
  });
});

type CatalogContext = Context<BusinessAuthEnv>;
type CatalogWriteBody = Record<string, unknown> & {
  name?: unknown; description?: unknown; base_price?: unknown; cost_price?: unknown;
  tax_rate?: unknown; tax_class_id?: unknown; channel_prices?: unknown; category_id?: unknown;
  brand_id?: unknown; barcode?: unknown; sku?: unknown; unit?: unknown; is_veg?: unknown;
  is_active?: unknown; print_to_kitchen?: unknown; track_stock?: unknown;
  low_stock_threshold?: unknown; sort_order?: unknown;
  variants?: unknown;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const validText = (value: unknown, max: number, required = false): value is string | null =>
  value === null ? !required : typeof value === "string" && value.trim().length > (required ? 0 : -1) && value.length <= max;
const validNumber = (value: unknown, min = 0, max = 1_000_000): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const asFlag = (value: unknown): number => value === true ? 1 : 0;

async function validateCatalogRefs(c: CatalogContext, tenantId: string, body: CatalogWriteBody) {
  for (const [field, table] of [["category_id", "product_categories"], ["brand_id", "brands"], ["tax_class_id", "tax_classes"]] as const) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !UUID_RE.test(value)) return `${field} is invalid`;
    const row = await c.env.DB.prepare(`SELECT id FROM ${table} WHERE id = ? AND tenant_id = ? LIMIT 1`).bind(value, tenantId).first<{id:string}>();
    if (!row) return `${field} was not found in this business`;
  }
  return null;
}

function validateProductBody(body: CatalogWriteBody, creating: boolean): string | null {
  if (!isRecord(body)) return "A JSON object is required";
  if (creating && !validText(body.name, 120, true)) return "Product name is required (max 120 characters)";
  if (creating && !validNumber(body.base_price)) return "A valid base_price is required";
  if (body.name !== undefined && !validText(body.name, 120, true)) return "Product name is invalid";
  if (body.description !== undefined && !validText(body.description, 500)) return "Description is invalid";
  for (const key of ["base_price", "cost_price"] as const) if (body[key] !== undefined && body[key] !== null && !validNumber(body[key])) return `${key} is invalid`;
  if (body.tax_rate !== undefined && body.tax_rate !== null && !validNumber(body.tax_rate, 0, 40)) return "tax_rate is invalid";
  if (body.barcode !== undefined && body.barcode !== null && (typeof body.barcode !== "string" || body.barcode.length > 48 || !/^[0-9A-Za-z .-]*$/.test(body.barcode))) return "barcode is invalid";
  if (body.sku !== undefined && body.sku !== null && (typeof body.sku !== "string" || body.sku.length > 48)) return "sku is invalid";
  if (body.unit !== undefined && body.unit !== null && (typeof body.unit !== "string" || body.unit.length > 12)) return "unit is invalid";
  if (body.low_stock_threshold !== undefined && body.low_stock_threshold !== null && (!Number.isInteger(body.low_stock_threshold) || Number(body.low_stock_threshold) < 0 || Number(body.low_stock_threshold) > 1_000_000)) return "low_stock_threshold is invalid";
  if (body.sort_order !== undefined && (!Number.isInteger(body.sort_order) || Number(body.sort_order) < 0 || Number(body.sort_order) > 100_000)) return "sort_order is invalid";
  for (const key of ["is_veg", "is_active", "print_to_kitchen", "track_stock"] as const) if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "boolean") return `${key} must be boolean`;
  if (body.channel_prices !== undefined && body.channel_prices !== null && !isRecord(body.channel_prices)) return "channel_prices must be an object";
  if (body.variants !== undefined) {
    if (!Array.isArray(body.variants) || body.variants.length > 20) return "variants must contain at most 20 options";
    for (const v of body.variants) {
      if (!isRecord(v) || !validText(v.name, 40, true) || !validNumber(v.price)) return "Each variant needs a name and a valid absolute price";
      if (v.id !== undefined && (typeof v.id !== "string" || !UUID_RE.test(v.id))) return "Variant id is invalid";
    }
  }
  return null;
}

async function productSnapshot(c: CatalogContext, tenantId: string, productId: string) {
  const row = await c.env.DB.prepare("SELECT id, name, description, base_price, cost_price, tax_rate, tax_class_id, channel_prices, category_id, brand_id, barcode, sku, unit, is_veg, is_active, print_to_kitchen, track_stock, low_stock_threshold, sort_order FROM products WHERE id = ? AND tenant_id = ? LIMIT 1")
    .bind(productId, tenantId).first<Record<string, unknown>>();
  if (!row) return null;
  const variants = await c.env.DB.prepare("SELECT id, variant_name AS name, price_modifier, sort_order FROM product_variants WHERE product_id = ? AND is_active = 1 ORDER BY sort_order")
    .bind(productId).all<Record<string, unknown>>();
  if (!variants.success) throw new Error("Could not load product variants");
  return { ...row, channel_prices: row.channel_prices ? JSON.parse(String(row.channel_prices)) : {}, variants: variants.results };
}

async function appendProductVersion(c: CatalogContext, tenantId: string, productId: string, change: string) {
  const current = await productSnapshot(c, tenantId, productId);
  if (!current) throw new Error("Product not found after write");
  const latest = await c.env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM product_versions WHERE tenant_id = ? AND product_id = ?")
    .bind(tenantId, productId).first<{version:number}>();
  const version = Number(latest?.version || 0) + 1;
  const principal = c.get("businessPrincipal");
  const result = await c.env.DB.prepare("INSERT INTO product_versions (id, tenant_id, product_id, version, snapshot, change, changed_by_staff_id, changed_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), tenantId, productId, version, JSON.stringify(current), change, principal.staffId, null).run();
  if (!result.success) throw new Error("Could not record product history");
}

catalog.post("/catalog/categories", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!isRecord(body) || !validText(body.name, 60, true) || (body.sort_order !== undefined && (!Number.isInteger(body.sort_order) || Number(body.sort_order) < 0 || Number(body.sort_order) > 100000))) {
    return c.json({ success:false, error:{code:"VALIDATION_ERROR",message:"Category name and sort_order are invalid"} },400);
  }
  const name = String(body.name).trim();
  const existing = await c.env.DB.prepare("SELECT id, name, sort_order, is_active FROM product_categories WHERE tenant_id = ? AND lower(name) = lower(?) LIMIT 1")
    .bind(tenantId,name).first<{id:string;name:string;sort_order:number;is_active:number}>();
  if (existing) {
    if (existing.is_active !== 1) await c.env.DB.prepare("UPDATE product_categories SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?").bind(existing.id,tenantId).run();
    return c.json({ ...existing, is_active:true });
  }
  const id=crypto.randomUUID();
  const result=await c.env.DB.prepare("INSERT INTO product_categories (id,tenant_id,name,sort_order) VALUES (?,?,?,?)")
    .bind(id,tenantId,name,body.sort_order === undefined ? 0 : body.sort_order).run();
  if(!result.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not create category"}},503);
  return c.json({id,name,sort_order:body.sort_order === undefined ? 0 : body.sort_order,is_active:true},201);
});

catalog.put("/catalog/categories/:id", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  if(!UUID_RE.test(id)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid category id"}},400);
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!isRecord(body) || (!("name" in body) && !("sort_order" in body) && !("is_active" in body)) ||
    (body.name !== undefined && !validText(body.name,60,true)) ||
    (body.sort_order !== undefined && (!Number.isInteger(body.sort_order) || Number(body.sort_order)<0 || Number(body.sort_order)>100000)) ||
    (body.is_active !== undefined && typeof body.is_active !== "boolean")) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid category update"}},400);
  }
  const current=await c.env.DB.prepare("SELECT id FROM product_categories WHERE id = ? AND tenant_id = ?").bind(id,tenantId).first();
  if(!current) return c.json({success:false,error:{code:"NOT_FOUND",message:"Category not found"}},404);
  const sets:string[]=[]; const values:unknown[]=[];
  if(body.name !== undefined){sets.push("name = ?");values.push(String(body.name).trim());}
  if(body.sort_order !== undefined){sets.push("sort_order = ?");values.push(body.sort_order);}
  if(body.is_active !== undefined){sets.push("is_active = ?");values.push(asFlag(body.is_active));}
  sets.push("updated_at = CURRENT_TIMESTAMP");
  const result=await c.env.DB.prepare(`UPDATE product_categories SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`).bind(...values,id,tenantId).run();
  if(!result.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update category"}},503);
  const updated=await c.env.DB.prepare("SELECT id,name,sort_order,is_active FROM product_categories WHERE id = ? AND tenant_id = ?").bind(id,tenantId).first<Record<string,unknown>>();
  return c.json(updated ? {...updated,is_active:updated.is_active===1} : {success:false,error:{code:"NOT_FOUND",message:"Category not found"}}, updated ? 200 : 404);
});

catalog.post("/catalog/products", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const body=await c.req.json<CatalogWriteBody>().catch(()=>null);
  const invalid=validateProductBody(body || {},true);
  if(invalid) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:invalid}},400);
  const refs=await validateCatalogRefs(c,tenantId,body!);
  if(refs) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:refs}},400);
  const barcode=typeof body!.barcode==="string" ? body!.barcode.trim() : null;
  if(barcode){
    const duplicate=await c.env.DB.prepare("SELECT id FROM products WHERE tenant_id = ? AND barcode = ? AND is_active = 1 LIMIT 1").bind(tenantId,barcode).first();
    if(duplicate) return c.json({success:false,error:{code:"BARCODE_CONFLICT",message:"Another active product already uses this barcode"}},409);
  }
  const id=crypto.randomUUID();
  const base=Number(body!.base_price);
  const variants=Array.isArray(body!.variants)?body!.variants as Array<Record<string,unknown>>:[];
  const fields:Record<string,unknown>={
    id,tenant_id:tenantId,name:String(body!.name).trim(),description:body!.description ?? null,base_price:base,
    cost_price:body!.cost_price ?? null,tax_rate:body!.tax_rate ?? null,tax_class_id:body!.tax_class_id ?? null,
    channel_prices:body!.channel_prices ? JSON.stringify(body!.channel_prices) : null,
    category_id:body!.category_id ?? null,brand_id:body!.brand_id ?? null,barcode,sku:body!.sku ?? null,
    unit:body!.unit || "pcs",is_veg:body!.is_veg === null || body!.is_veg === undefined ? null : asFlag(body!.is_veg),
    is_active:body!.is_active === false ? 0 : 1,print_to_kitchen:body!.print_to_kitchen === true ? 1 : 0,
    track_stock:body!.track_stock === true ? 1 : 0,low_stock_threshold:body!.low_stock_threshold ?? null,
    sort_order:body!.sort_order ?? 0
  };
  const cols=Object.keys(fields);const vals=Object.values(fields);
  const statements=[c.env.DB.prepare(`INSERT INTO products (${cols.join(",")}) VALUES (${cols.map(()=>"?").join(",")})`).bind(...vals)];
  for(let i=0;i<variants.length;i++){
    const v=variants[i]; statements.push(c.env.DB.prepare("INSERT INTO product_variants (id,product_id,variant_name,price_modifier,sort_order,is_active) VALUES (?,?,?,?,?,1)")
      .bind(crypto.randomUUID(),id,String(v.name).trim(),Number(v.price)-base,i));
  }
  const results=await c.env.DB.batch(statements);
  if(results.some(r=>!r.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not create product"}},503);
  await appendProductVersion(c,tenantId,id,"Created");
  const created=await productSnapshot(c,tenantId,id);
  return c.json(created,201);
});

catalog.put("/catalog/products/:id", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId; const id=c.req.param("id");
  if(!UUID_RE.test(id)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid product id"}},400);
  const body=await c.req.json<CatalogWriteBody>().catch(()=>null);
  if(!isRecord(body) || !Object.keys(body).length) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A product update is required"}},400);
  const invalid=validateProductBody(body,false); if(invalid) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:invalid}},400);
  const current=await c.env.DB.prepare("SELECT id,base_price,barcode FROM products WHERE id = ? AND tenant_id = ?").bind(id,tenantId).first<{id:string;base_price:number;barcode:string|null}>();
  if(!current) return c.json({success:false,error:{code:"NOT_FOUND",message:"Product not found"}},404);
  const refs=await validateCatalogRefs(c,tenantId,body); if(refs) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:refs}},400);
  const nextBarcode=body.barcode === undefined ? current.barcode : (typeof body.barcode==="string" ? body.barcode.trim() : null);
  if(nextBarcode){
    const duplicate=await c.env.DB.prepare("SELECT id FROM products WHERE tenant_id = ? AND barcode = ? AND is_active = 1 AND id != ? LIMIT 1").bind(tenantId,nextBarcode,id).first();
    if(duplicate) return c.json({success:false,error:{code:"BARCODE_CONFLICT",message:"Another active product already uses this barcode"}},409);
  }
  const columns:Record<string,string>={name:"name",description:"description",base_price:"base_price",cost_price:"cost_price",tax_rate:"tax_rate",tax_class_id:"tax_class_id",category_id:"category_id",brand_id:"brand_id",barcode:"barcode",sku:"sku",unit:"unit",low_stock_threshold:"low_stock_threshold",sort_order:"sort_order"};
  const sets:string[]=[];const values:unknown[]=[];
  for(const [key,col] of Object.entries(columns)) if(body[key]!==undefined){const value=(body as Record<string,unknown>)[key];sets.push(`${col} = ?`);values.push(key==="name"||key==="barcode"||key==="sku"||key==="unit" ? (value===null?null:String(value).trim()) : value);}
  for(const key of ["is_veg","is_active","print_to_kitchen","track_stock"] as const) if(body[key]!==undefined){sets.push(`${key} = ?`);values.push(body[key]===null?null:asFlag(body[key]));}
  if(body.channel_prices!==undefined){sets.push("channel_prices = ?");values.push(body.channel_prices===null?null:JSON.stringify(body.channel_prices));}
  sets.push("updated_at = CURRENT_TIMESTAMP");
  const statements=[c.env.DB.prepare(`UPDATE products SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`).bind(...values,id,tenantId)];
  if(Array.isArray(body.variants)){
    statements.push(c.env.DB.prepare("UPDATE product_variants SET is_active = 0 WHERE product_id = ?").bind(id));
    for(let i=0;i<body.variants.length;i++){
      const v=body.variants[i] as Record<string,unknown>;
      const variantId=typeof v.id==="string"?v.id:crypto.randomUUID();
      const exists=typeof v.id==="string" ? await c.env.DB.prepare("SELECT id FROM product_variants WHERE id = ? AND product_id = ?").bind(v.id,id).first() : null;
      if(exists){
        statements.push(c.env.DB.prepare("UPDATE product_variants SET variant_name=?,price_modifier=?,sort_order=?,is_active=1 WHERE id=? AND product_id=?")
          .bind(String(v.name).trim(),Number(v.price)-Number(body.base_price ?? current.base_price),i,variantId,id));
      } else {
        statements.push(c.env.DB.prepare("INSERT INTO product_variants (id,product_id,variant_name,price_modifier,sort_order,is_active) VALUES (?,?,?,?,?,1)")
          .bind(variantId,id,String(v.name).trim(),Number(v.price)-Number(body.base_price ?? current.base_price),i));
      }
    }
  }
  const results=await c.env.DB.batch(statements);
  if(results.some(r=>!r.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update product"}},503);
  await appendProductVersion(c,tenantId,id,"Updated");
  const updated=await productSnapshot(c,tenantId,id);
  return c.json(updated);
});


catalog.delete("/catalog/categories/:id", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid category id" } }, 400);
  }
  const result = await c.env.DB.prepare(
    "UPDATE product_categories SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND is_active = 1",
  ).bind(id, tenantId).run();
  if (!result.success) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not delete category" } }, 503);
  }
  if (result.meta?.changes === 0) {
    return c.json({ success: false, error: { code: "NOT_FOUND", message: "Category not found" } }, 404);
  }
  return c.json({ success: true });
});

catalog.delete("/catalog/products/:id", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product id" } }, 400);
  }
  const current = await c.env.DB.prepare(
    "SELECT id FROM products WHERE id = ? AND tenant_id = ? LIMIT 1",
  ).bind(id, tenantId).first<{ id: string }>();
  if (!current) {
    return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  }
  const update = await c.env.DB.prepare(
    "UPDATE products SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND is_active = 1",
  ).bind(id, tenantId).run();
  if (!update.success) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not delete product" } }, 503);
  }
  if (update.meta?.changes === 0) {
    return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  }
  await appendProductVersion(c, tenantId, id, "Deleted");
  return c.json({ success: true, message: "Product deleted successfully" });
});


catalog.get("/catalog/products/:id/history", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product id" } }, 400);
  const product = await c.env.DB.prepare("SELECT id FROM products WHERE id = ? AND tenant_id = ? LIMIT 1").bind(id, tenantId).first();
  if (!product) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  const rows = await c.env.DB.prepare("SELECT version, change, changed_by_name, changed_by_staff_id, created_at, snapshot FROM product_versions WHERE product_id = ? AND tenant_id = ? ORDER BY version DESC LIMIT 200")
    .bind(id, tenantId).all<{version:number;change:string;changed_by_name:string|null;changed_by_staff_id:string|null;created_at:string;snapshot:string}>();
  if (!rows.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load product history" } }, 503);
  return c.json(rows.results.map((row) => ({
    version: row.version, change: row.change, changed_by: row.changed_by_name,
    changed_by_staff_id: row.changed_by_staff_id, created_at: row.created_at,
    snapshot: typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot,
  })));
});

catalog.post("/catalog/products/:id/history/:version/restore", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  const version = Number(c.req.param("version"));
  if (!UUID_RE.test(id) || !Number.isSafeInteger(version) || version < 1) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product id or version" } }, 400);
  }
  const current = await c.env.DB.prepare("SELECT id, barcode FROM products WHERE id = ? AND tenant_id = ? LIMIT 1")
    .bind(id, tenantId).first<{id:string;barcode:string|null}>();
  if (!current) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  const old = await c.env.DB.prepare("SELECT snapshot FROM product_versions WHERE product_id = ? AND tenant_id = ? AND version = ? LIMIT 1")
    .bind(id, tenantId, version).first<{snapshot:string|Record<string,unknown>}>();
  if (!old) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Version not found" } }, 404);
  const snap = typeof old.snapshot === "string" ? JSON.parse(old.snapshot) as Record<string,unknown> : old.snapshot;
  if (!isRecord(snap)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Stored product version is invalid" } }, 409);
  const nextBarcode = typeof snap.barcode === "string" ? snap.barcode : null;
  if (nextBarcode && nextBarcode !== current.barcode) {
    const duplicate = await c.env.DB.prepare("SELECT id FROM products WHERE tenant_id = ? AND barcode = ? AND is_active = 1 AND id != ? LIMIT 1")
      .bind(tenantId, nextBarcode, id).first();
    if (duplicate) return c.json({ success: false, error: { code: "BARCODE_CONFLICT", message: "Another active product already uses this barcode" } }, 409);
  }
  const fields = ["name","description","base_price","cost_price","tax_rate","tax_class_id","category_id","brand_id","barcode","sku","unit","is_veg","is_active","print_to_kitchen","track_stock","low_stock_threshold","sort_order","channel_prices"];
  const columns:string[]=[]; const values:unknown[]=[];
  for (const field of fields) if (field in snap) {
    columns.push(field + " = ?");
    const value=snap[field];
    values.push(field==="channel_prices" && value !== null ? JSON.stringify(value) :
      ["is_veg","is_active","print_to_kitchen","track_stock"].includes(field) && value !== null ? (value ? 1 : 0) : value);
  }
  if (!columns.length) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Version contains no restorable fields" } }, 409);
  columns.push("updated_at = CURRENT_TIMESTAMP");
  const statements = [c.env.DB.prepare(`UPDATE products SET ${columns.join(", ")} WHERE id = ? AND tenant_id = ?`).bind(...values,id,tenantId)];
  if (Array.isArray(snap.variants)) {
    statements.push(c.env.DB.prepare("UPDATE product_variants SET is_active = 0 WHERE product_id = ?").bind(id));
    const base = Number(snap.base_price ?? 0);
    for (let i=0;i<snap.variants.length;i++) {
      const v=snap.variants[i];
      if (!Array.isArray(v) || typeof v[0] !== "string" || !Number.isFinite(Number(v[1]))) continue;
      statements.push(c.env.DB.prepare("INSERT INTO product_variants (id,product_id,variant_name,price_modifier,sort_order,is_active) VALUES (?,?,?,?,?,1)")
        .bind(crypto.randomUUID(),id,v[0],Number(v[1])-base,i));
    }
  }
  const results=await c.env.DB.batch(statements);
  if(results.some(r=>!r.success)) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not restore product version" } },503);
  try { await appendProductVersion(c,tenantId,id,`Restored version ${version}`); }
  catch { return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Product restored but history could not be recorded" } },503); }
  return c.json(await productSnapshot(c,tenantId,id));
});

catalog.post("/catalog/bulk-import", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!isRecord(body) || !Array.isArray(body.items) || body.items.length<1 || body.items.length>500 ||
    (body.print_to_kitchen!==undefined && typeof body.print_to_kitchen!=="boolean") ||
    (body.skip_duplicates!==undefined && typeof body.skip_duplicates!=="boolean")) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid bulk import request"}},400);
  }
  for(const item of body.items) {
    if(!isRecord(item) || !validText(item.name,120,true) || !validNumber(item.price,0,1_000_000) ||
      (item.category!==undefined && item.category!==null && !validText(item.category,60)) ||
      (item.tax_rate!==undefined && item.tax_rate!==null && !validNumber(item.tax_rate,0,40)) ||
      (item.is_veg!==undefined && item.is_veg!==null && typeof item.is_veg!=="boolean") ||
      (item.variants!==undefined && (!Array.isArray(item.variants) || item.variants.length>20 ||
        item.variants.some(v=>!isRecord(v)||!validText(v.name,80,true)||!validNumber(v.price,0,1_000_000))))) {
      return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"One or more imported products are invalid"}},400);
    }
  }
  const cats=await c.env.DB.prepare("SELECT id,name,is_active FROM product_categories WHERE tenant_id = ?").bind(tenantId).all<{id:string;name:string;is_active:number}>();
  const prods=await c.env.DB.prepare("SELECT name FROM products WHERE tenant_id = ? AND is_active = 1").bind(tenantId).all<{name:string}>();
  if(!cats.success || !prods.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not inspect existing catalog"}},503);
  const categories=new Map(cats.results.map(x=>[x.name.trim().toLowerCase(),x]));
  const names=new Set(prods.results.map(x=>x.name.trim().toLowerCase()));
  const statements:D1PreparedStatement[]=[]; const imported:Array<{id:string;name:string;categoryId:string|null;base:number;variants:Array<{name:string;price:number}>;item:Record<string,unknown>}>=[]; const skipped:string[]=[];
  for(const raw of body.items) {
    const item=raw as Record<string,unknown>; const name=String(item.name).trim(); const key=name.toLowerCase();
    if(body.skip_duplicates!==false && names.has(key)){skipped.push(name);continue;}
    let categoryId:string|null=null;
    if(typeof item.category==="string" && item.category.trim()){
      const categoryName=item.category.trim(); const categoryKey=categoryName.toLowerCase(); let category=categories.get(categoryKey);
      if(!category){
        category={id:crypto.randomUUID(),name:categoryName,is_active:1}; categories.set(categoryKey,category);
        statements.push(c.env.DB.prepare("INSERT INTO product_categories (id,tenant_id,name,sort_order,is_active) VALUES (?,?,?,?,1)")
          .bind(category.id,tenantId,categoryName,categories.size-1));
      } else if(category.is_active!==1) {
        statements.push(c.env.DB.prepare("UPDATE product_categories SET is_active=1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(category.id,tenantId));
      }
      categoryId=category.id;
    }
    const variants=Array.isArray(item.variants)?item.variants as Array<Record<string,unknown>>:[];
    const base=variants.length?Math.min(...variants.map(v=>Number(v.price))):Number(item.price);
    const id=crypto.randomUUID();
    statements.push(c.env.DB.prepare("INSERT INTO products (id,tenant_id,name,base_price,tax_rate,category_id,is_veg,print_to_kitchen,sort_order) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id,tenantId,name,base,item.tax_rate??null,categoryId,item.is_veg==null?null:asFlag(item.is_veg),body.print_to_kitchen===false?0:1,imported.length));
    variants.forEach((v,i)=>statements.push(c.env.DB.prepare("INSERT INTO product_variants (id,product_id,variant_name,price_modifier,sort_order,is_active) VALUES (?,?,?,?,?,1)")
      .bind(crypto.randomUUID(),id,String(v.name).trim(),Number(v.price)-base,i)));
    imported.push({id,name,categoryId,base,variants:variants.map(v=>({name:String(v.name),price:Number(v.price)})),item});
    names.add(key);
  }
  if(statements.length){
    const results=await c.env.DB.batch(statements);
    if(results.some(r=>!r.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Bulk import failed"}},503);
    try { for(const p of imported) await appendProductVersion(c,tenantId,p.id,"Created (menu import)"); }
    catch { return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Products imported but history could not be recorded"}},503); }
  }
  return c.json({created:imported.length,skipped});
});



catalog.post("/catalog/products/bulk", requireBusinessPermission("menu.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => null);
  const actions = ["price_set", "price_pct", "price_add", "category", "channel_hide", "channel_show", "remove", "restore"];
  if (!isRecord(body) || !Array.isArray(body.product_ids) || body.product_ids.length < 1 ||
      body.product_ids.length > 2000 || !body.product_ids.every(id => typeof id === "string" && UUID_RE.test(id)) ||
      typeof body.action !== "string" || !actions.includes(body.action) ||
      (body.value !== undefined && body.value !== null && !validNumber(body.value, -1_000_000, 1_000_000)) ||
      (body.round_to_rupee !== undefined && typeof body.round_to_rupee !== "boolean") ||
      (body.category_id !== undefined && body.category_id !== null && (typeof body.category_id !== "string" || !UUID_RE.test(body.category_id))) ||
      (body.channel !== undefined && body.channel !== null && (typeof body.channel !== "string" || body.channel.length > 20))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid bulk product action" } }, 400);
  }
  const action = body.action as string;
  if (action.startsWith("price_") && body.value == null) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Enter the price or the change" } }, 422);
  }
  const channel = typeof body.channel === "string" ? body.channel.toUpperCase() : "";
  if ((action === "channel_hide" || action === "channel_show") && !/^[A-Z0-9_-]{1,20}$/.test(channel)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Choose a valid sales channel" } }, 422);
  }
  if (action === "category" && body.category_id) {
    const category = await c.env.DB.prepare("SELECT id FROM product_categories WHERE id = ? AND tenant_id = ? LIMIT 1")
      .bind(body.category_id, tenantId).first();
    if (!category) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Category not found" } }, 404);
  }

  const ids = [...new Set(body.product_ids as string[])];
  const products: Array<Record<string, unknown>> = [];
  for (let start = 0; start < ids.length; start += 400) {
    const chunk = ids.slice(start, start + 400);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await c.env.DB.prepare(`SELECT id, base_price, category_id, channel_prices, is_active
      FROM products WHERE tenant_id = ? AND id IN (${placeholders})`)
      .bind(tenantId, ...chunk).all<Record<string, unknown>>();
    if (!rows.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load products" } }, 503);
    products.push(...rows.results);
  }
  const found = new Map(products.map(p => [String(p.id), p]));
  const skipped: Array<{id:string;reason:string}> = (body.product_ids as string[])
    .filter(id => !found.has(id)).map(id => ({id,reason:"Not found"}));
  let updated = 0;
  for (const id of ids) {
    const product = found.get(id);
    if (!product) continue;
    const variantsResult = await c.env.DB.prepare("SELECT id, variant_name, price_modifier FROM product_variants WHERE product_id = ? AND is_active = 1 ORDER BY sort_order")
      .bind(id).all<{id:string;variant_name:string;price_modifier:number}>();
    if (!variantsResult.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load product variants"}},503);
    const oldBase = Number(product.base_price);
    const sets: string[] = [];
    const values: unknown[] = [];
    let change = "Bulk " + action;
    if (action.startsWith("price_")) {
      const value = Number(body.value);
      let next = action === "price_set" ? value : action === "price_pct" ? oldBase * (1 + value / 100) : oldBase + value;
      const factor = body.round_to_rupee === false ? 100 : 1;
      next = Math.sign(next) * Math.floor(Math.abs(next) * factor + 0.5) / factor;
      if (next < 0) { skipped.push({id,reason:"Price would go below zero"}); continue; }
      if (action === "price_pct") {
        for (const variant of variantsResult.results) {
          const absolute = (oldBase + Number(variant.price_modifier)) * (1 + value / 100);
          const rounded = Math.sign(absolute) * Math.floor(Math.abs(absolute) * factor + 0.5) / factor;
          await c.env.DB.prepare("UPDATE product_variants SET price_modifier = ? WHERE id = ? AND product_id = ?")
            .bind(rounded - next, variant.id, id).run();
        }
      }
      sets.push("base_price = ?"); values.push(next);
    } else if (action === "category") {
      sets.push("category_id = ?"); values.push(body.category_id ?? null);
    } else if (action === "channel_hide" || action === "channel_show") {
      let prices: Record<string, unknown> = {};
      try { prices = product.channel_prices ? JSON.parse(String(product.channel_prices)) as Record<string,unknown> : {}; } catch { prices = {}; }
      const entry = isRecord(prices[channel]) ? {...prices[channel] as Record<string,unknown>} : {};
      if (action === "channel_hide") entry.available = false;
      else delete entry.available;
      if (Object.keys(entry).length) prices[channel] = entry; else delete prices[channel];
      sets.push("channel_prices = ?"); values.push(Object.keys(prices).length ? JSON.stringify(prices) : null);
    } else if (action === "remove" || action === "restore") {
      sets.push("is_active = ?"); values.push(action === "restore" ? 1 : 0);
    }
    if (sets.length) {
      const result = await c.env.DB.prepare(`UPDATE products SET ${sets.join(", ")}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
        .bind(...values,id,tenantId).run();
      if (!result.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update products"}},503);
    }
    try { await appendProductVersion(c,tenantId,id,change); }
    catch { return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Bulk changes applied but product history could not be recorded"}},503); }
    updated++;
  }

  const fresh: unknown[] = [];
  for (let start = 0; start < ids.length; start += 400) {
    const chunk = ids.slice(start,start+400).filter(id=>found.has(id));
    if (!chunk.length) continue;
    const placeholders=chunk.map(()=>"?").join(",");
    const rows=await c.env.DB.prepare(`SELECT id, name, description, base_price, cost_price, tax_rate, tax_class_id, channel_prices,
      category_id, brand_id, barcode, sku, unit, is_veg, is_active, print_to_kitchen, track_stock, low_stock_threshold, sort_order
      FROM products WHERE tenant_id = ? AND id IN (${placeholders}) ORDER BY sort_order, name`)
      .bind(tenantId,...chunk).all<Record<string,unknown>>();
    if (!rows.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not reload updated products"}},503);
    for (const row of rows.results) {
      const variants=await c.env.DB.prepare("SELECT id,variant_name,price_modifier FROM product_variants WHERE product_id=? AND is_active=1 ORDER BY sort_order")
        .bind(row.id).all<{id:string;variant_name:string;price_modifier:number}>();
      if (!variants.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not reload product variants"}},503);
      fresh.push({...row,base_price:Number(row.base_price),cost_price:row.cost_price==null?null:Number(row.cost_price),
        tax_rate:row.tax_rate==null?null:Number(row.tax_rate),channel_prices:row.channel_prices?JSON.parse(String(row.channel_prices)):{},
        is_veg:row.is_veg==null?null:row.is_veg===1,is_active:row.is_active===1,print_to_kitchen:row.print_to_kitchen===1,
        track_stock:row.track_stock===1,variants:variants.results.map(v=>({id:v.id,name:v.variant_name,price:Number(row.base_price)+Number(v.price_modifier)}))});
    }
  }
  return c.json({updated,skipped,products:fresh});
});


export default catalog;
