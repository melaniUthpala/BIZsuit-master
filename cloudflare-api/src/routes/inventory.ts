import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const inventory = new Hono<BusinessAuthEnv>();
type InventoryContext = Context<BusinessAuthEnv>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

inventory.use("/inventory", requireBusinessAuth);
inventory.use("/inventory/*", requireBusinessAuth);

inventory.get("/inventory/stock", requireBusinessPermission("inventory.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const locationId = c.req.query("location_id");
  if (locationId && !UUID_RE.test(locationId)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid location_id" } }, 400);
  }
  const result = await c.env.DB.prepare(`
    SELECT p.id AS product_id, p.name AS product_name, p.sku, p.barcode,
      l.id AS location_id, l.name AS location_name,
      COALESCE(SUM(il.quantity_change), 0) AS quantity
    FROM products p
    CROSS JOIN locations l
    LEFT JOIN inventory_logs il
      ON il.product_id = p.id AND il.location_id = l.id AND il.tenant_id = p.tenant_id
    WHERE p.tenant_id = ? AND l.tenant_id = ? AND p.track_stock = 1 AND p.is_active = 1
      ${locationId ? "AND l.id = ?" : ""}
    GROUP BY p.id, p.name, p.sku, p.barcode, l.id, l.name
    ORDER BY p.name COLLATE NOCASE, l.name COLLATE NOCASE
  `).bind(...(locationId ? [tenantId, tenantId, locationId] : [tenantId, tenantId])).all<{
    product_id: string; product_name: string; sku: string | null; barcode: string | null;
    location_id: string; location_name: string; quantity: number;
  }>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load stock" } }, 503);
  return c.json({ success: true, items: result.results.map((row) => ({ ...row, quantity: Number(row.quantity) })) });
});

inventory.get("/inventory/movements", requireBusinessPermission("inventory.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const productId = c.req.query("product_id");
  const locationId = c.req.query("location_id");
  const limitRaw = c.req.query("limit") || "100";
  const limit = Number(limitRaw);
  if ((productId && !UUID_RE.test(productId)) || (locationId && !UUID_RE.test(locationId)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 200) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid movement filters or limit (1-200)" } }, 400);
  }
  const filters = ["il.tenant_id = ?"];
  const values: unknown[] = [tenantId];
  if (productId) { filters.push("il.product_id = ?"); values.push(productId); }
  if (locationId) { filters.push("il.location_id = ?"); values.push(locationId); }
  values.push(limit);
  const result = await c.env.DB.prepare(`
    SELECT il.id, il.product_id, p.name AS product_name, il.location_id, l.name AS location_name,
      il.quantity_change, il.reason, il.note, il.unit_cost, il.order_id, il.created_at
    FROM inventory_logs il
    INNER JOIN products p ON p.id = il.product_id AND p.tenant_id = il.tenant_id
    INNER JOIN locations l ON l.id = il.location_id AND l.tenant_id = il.tenant_id
    WHERE ${filters.join(" AND ")}
    ORDER BY il.created_at DESC, il.id DESC LIMIT ?
  `).bind(...values).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load stock movements" } }, 503);
  return c.json({ success: true, items: result.results });
});

inventory.post("/inventory/adjustments", requireBusinessPermission("inventory.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  }
  const input = body as Record<string, unknown>;
  const productId = input.product_id;
  const locationId = input.location_id;
  const quantityChange = input.quantity_change;
  const reason = input.reason;
  const note = input.note;
  const unitCost = input.unit_cost;
  if (typeof productId !== "string" || !UUID_RE.test(productId) ||
      typeof locationId !== "string" || !UUID_RE.test(locationId) ||
      !Number.isSafeInteger(quantityChange) || quantityChange === 0 ||
      typeof reason !== "string" || !["opening", "purchase", "return", "damage", "loss", "correction"].includes(reason) ||
      (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500)) ||
      (unitCost !== undefined && unitCost !== null && (typeof unitCost !== "number" || !Number.isFinite(unitCost) || unitCost < 0))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product, location, quantity_change, reason, note or unit_cost" } }, 400);
  }
  const id = crypto.randomUUID();
  // The INSERT...SELECT keeps the tenant, product tracking, location and non-negative
  // stock checks in the same D1 statement, avoiding a check-then-write race.
  const inserted = await c.env.DB.prepare(`
    INSERT INTO inventory_logs
      (id, tenant_id, product_id, location_id, quantity_change, reason, note, unit_cost, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP
    WHERE EXISTS (SELECT 1 FROM products WHERE id = ? AND tenant_id = ? AND track_stock = 1)
      AND EXISTS (SELECT 1 FROM locations WHERE id = ? AND tenant_id = ?)
      AND (SELECT COALESCE(SUM(quantity_change), 0) FROM inventory_logs
        WHERE tenant_id = ? AND product_id = ? AND location_id = ?) + ? >= 0
  `).bind(
    id, principal.tenantId, productId, locationId, quantityChange, reason,
    note ?? null, unitCost ?? null, productId, principal.tenantId,
    locationId, principal.tenantId, principal.tenantId, productId, locationId, quantityChange,
  ).run();
  if (!inserted.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not record stock adjustment" } }, 503);
  if ((inserted.meta?.changes ?? 0) !== 1) {
    const product = await c.env.DB.prepare("SELECT id FROM products WHERE id = ? AND tenant_id = ? AND track_stock = 1")
      .bind(productId, principal.tenantId).first();
    if (!product) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Stock-tracked product not found in this business" } }, 404);
    const location = await c.env.DB.prepare("SELECT id FROM locations WHERE id = ? AND tenant_id = ?")
      .bind(locationId, principal.tenantId).first();
    if (!location) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Location not found in this business" } }, 404);
    return c.json({ success: false, error: { code: "INSUFFICIENT_STOCK", message: "Adjustment would make stock negative" } }, 409);
  }
  const balance = await c.env.DB.prepare("SELECT COALESCE(SUM(quantity_change), 0) AS quantity FROM inventory_logs WHERE tenant_id = ? AND product_id = ? AND location_id = ?")
    .bind(principal.tenantId, productId, locationId).first<{ quantity: number }>();
  if (!balance) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Adjustment saved but balance could not be loaded" } }, 503);
  return c.json({ success: true, movement_id: id, product_id: productId, location_id: locationId, quantity_change: quantityChange, quantity: Number(balance.quantity) }, 201);
});


async function legacyLowStockRows(c: InventoryContext, tenantId: string) {
  const settings = await c.env.DB.prepare("SELECT low_stock_default FROM business_settings WHERE tenant_id = ?")
    .bind(tenantId).first<{low_stock_default:number}>();
  const thresholdDefault = Number(settings?.low_stock_default ?? 10);
  const rows = await c.env.DB.prepare(`
    SELECT p.id, p.name, p.category_id, p.barcode, p.unit, p.low_stock_threshold, p.cost_price,
      COALESCE(SUM(il.quantity_change),0) AS stock
    FROM products p LEFT JOIN inventory_logs il
      ON il.product_id = p.id AND il.tenant_id = p.tenant_id
    WHERE p.tenant_id = ? AND p.is_active = 1 AND p.track_stock = 1
    GROUP BY p.id ORDER BY p.name COLLATE NOCASE
  `).bind(tenantId).all<Record<string,unknown>>();
  if (!rows.success) return null;
  return rows.results.map(row => {
    const stock=Number(row.stock);
    const threshold=row.low_stock_threshold == null ? thresholdDefault : Number(row.low_stock_threshold);
    return {id:row.id,name:row.name,category_id:row.category_id,barcode:row.barcode,unit:row.unit,
      stock,low_stock_threshold:threshold,is_low:stock<=threshold,
      cost_price:row.cost_price==null?null:Number(row.cost_price),
      stock_value:Number(row.cost_price??0)*Math.max(stock,0)};
  });
}

inventory.get("/inventory", requireBusinessPermission("inventory.view"), async (c) => {
  const rows = await legacyLowStockRows(c, c.get("businessPrincipal").tenantId);
  if (!rows) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load inventory" } }, 503);
  return c.json(rows);
});

inventory.get("/inventory/low-stock", requireBusinessPermission("inventory.view"), async (c) => {
  const rows=await legacyLowStockRows(c,c.get("businessPrincipal").tenantId);
  if(!rows) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load low stock"}},503);
  return c.json(rows.filter(row=>row.is_low));
});

inventory.get("/inventory/logs", requireBusinessPermission("inventory.view"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const productId=c.req.query("product_id");
  const limit=Number(c.req.query("limit")||"100");
  if((productId&&!UUID_RE.test(productId))||!Number.isInteger(limit)||limit<1||limit>500)
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid product_id or limit (1-500)"}},400);
  const result=await c.env.DB.prepare(`
    SELECT il.id,il.product_id,p.name AS product_name,il.quantity_change,il.reason,il.note,il.created_at
    FROM inventory_logs il INNER JOIN products p ON p.id=il.product_id AND p.tenant_id=il.tenant_id
    WHERE il.tenant_id=? ${productId?"AND il.product_id=?":""}
    ORDER BY il.created_at DESC LIMIT ?
  `).bind(...(productId?[tenantId,productId,limit]:[tenantId,limit])).all<Record<string,unknown>>();
  if(!result.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load inventory logs"}},503);
  return c.json(result.results);
});

async function legacyAdjust(c: InventoryContext, receiveOnly: boolean) {
  const tenantId=c.get("businessPrincipal").tenantId;
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!body||typeof body!=="object"||Array.isArray(body))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A JSON object is required"}},400);
  const input=body as Record<string,unknown>;
  const productId=input.product_id;
  const quantity=input.quantity;
  const reason=receiveOnly?"restock":input.reason;
  const note=input.note;
  const unitCost=input.unit_cost;
  if(typeof productId!=="string"||!UUID_RE.test(productId)||
    !Number.isSafeInteger(quantity)||Number(quantity)===0||Number(quantity)<-1_000_000||Number(quantity)>1_000_000||
    (receiveOnly&&Number(quantity)<1)||
    typeof reason!=="string"||!["restock","wastage","adjustment","return"].includes(reason)||
    (note!==undefined&&note!==null&&(typeof note!=="string"||note.length>200))||
    (unitCost!==undefined&&unitCost!==null&&(typeof unitCost!=="number"||!Number.isFinite(unitCost)||unitCost<0||unitCost>1_000_000)))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid product_id, quantity, reason, note or unit_cost"}},400);
  const product=await c.env.DB.prepare("SELECT id FROM products WHERE id=? AND tenant_id=?").bind(productId,tenantId).first();
  if(!product) return c.json({success:false,error:{code:"NOT_FOUND",message:"Product not found"}},404);
  const location=await c.env.DB.prepare("SELECT id FROM locations WHERE tenant_id=? ORDER BY created_at,id LIMIT 1").bind(tenantId).first<{id:string}>();
  if(!location) return c.json({success:false,error:{code:"NOT_FOUND",message:"Business location not found"}},404);
  let delta=Number(quantity);
  if(reason==="wastage"&&delta>0) delta=-delta;
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare("UPDATE products SET track_stock=1, cost_price=CASE WHEN ? IS NOT NULL AND ?='restock' THEN ? ELSE cost_price END, updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind(unitCost??null,reason,unitCost??null,productId,tenantId),
    c.env.DB.prepare("INSERT INTO inventory_logs (id,tenant_id,product_id,location_id,quantity_change,reason,note,unit_cost,created_at) VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)")
      .bind(crypto.randomUUID(),tenantId,productId,location.id,delta,reason,note??null,unitCost??null),
  ];
  const result=await c.env.DB.batch(statements);
  if(result.some(r=>!r.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not record stock adjustment"}},503);
  return c.json({success:true});
}

inventory.post("/inventory/adjust", requireBusinessPermission("inventory.manage"), async c => legacyAdjust(c,false));
inventory.post("/inventory/receive", requireBusinessPermission("inventory.manage"), async c => legacyAdjust(c,true));

export default inventory;
