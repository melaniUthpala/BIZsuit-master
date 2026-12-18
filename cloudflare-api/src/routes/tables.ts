import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const tables = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
tables.use("/tables", requireBusinessAuth);
tables.use("/tables/*", requireBusinessAuth);

tables.get("/tables", requireBusinessPermission("tables.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const result = await c.env.DB.prepare(`
    SELECT t.id,t.table_number,t.section,t.capacity,t.status,t.current_order_id,
      t.assigned_staff_id,u.full_name AS assigned_staff_name
    FROM tables t LEFT JOIN users u ON u.id=t.assigned_staff_id AND u.tenant_id=t.tenant_id
    WHERE t.tenant_id=? AND t.is_active=1
    ORDER BY COALESCE(t.section,''),t.table_number
  `).bind(tenantId).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success:false,error:{code:"DATABASE_ERROR",message:"Could not load tables"} },503);

  const rows = result.results;
  const orderIds = rows.map((row) => row.current_order_id).filter((id): id is string => typeof id === "string" && UUID_RE.test(id));
  let openOrders: Record<string, unknown>[] = [];
  if (orderIds.length) {
    const placeholders = orderIds.map(() => "?").join(",");
    const orders = await c.env.DB.prepare(`
      SELECT id,code,bill_label,total_amount,status,payment_status,customer_name,guests,waiter_id,created_at
      FROM orders WHERE tenant_id=? AND id IN (${placeholders}) AND status NOT IN ('completed','cancelled')
    `).bind(tenantId,...orderIds).all<Record<string, unknown>>();
    if (!orders.success) return c.json({ success:false,error:{code:"DATABASE_ERROR",message:"Could not load open table bills"} },503);
    openOrders = orders.results;
  }
  const byId = new Map(openOrders.map((order) => [String(order.id),order]));
  return c.json({ success:true,items:rows.map((row) => ({
    ...row,
    status: byId.has(String(row.current_order_id)) ? "occupied" : "free",
    current_order: row.current_order_id ? byId.get(String(row.current_order_id)) ?? null : null,
  })) });
});

tables.post("/tables", requireBusinessPermission("tables.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A JSON object is required"}},400);
  const input = body as Record<string,unknown>;
  const number = clean(input.table_number,20);
  const section = input.section === undefined || input.section === null ? null : clean(input.section,40) || null;
  const capacity = input.capacity === undefined ? 4 : input.capacity;
  const staffId = input.assigned_staff_id === undefined ? null : input.assigned_staff_id;
  if (!number || typeof capacity !== "number" || !Number.isInteger(capacity) || capacity < 1 || capacity > 100 ||
      (staffId !== null && (typeof staffId !== "string" || !UUID_RE.test(staffId)))) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid table number, capacity or staff assignment"}},400);
  }
  const duplicate = await c.env.DB.prepare("SELECT id FROM tables WHERE tenant_id=? AND table_number=? AND is_active=1 LIMIT 1").bind(principal.tenantId,number).first();
  if (duplicate) return c.json({success:false,error:{code:"CONFLICT",message:"An active table with this number already exists"}},409);
  if (staffId) {
    const staff = await c.env.DB.prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(staffId,principal.tenantId).first();
    if (!staff) return c.json({success:false,error:{code:"NOT_FOUND",message:"Active staff member not found"}},404);
  }
  const location = await c.env.DB.prepare("SELECT id FROM locations WHERE tenant_id=? ORDER BY created_at,id LIMIT 1").bind(principal.tenantId).first<{id:string}>();
  if (!location) return c.json({success:false,error:{code:"LOCATION_REQUIRED",message:"Create a business location before adding tables"}},409);
  const id = crypto.randomUUID();
  const inserted = await c.env.DB.prepare("INSERT INTO tables (id,tenant_id,location_id,table_number,section,capacity,status,assigned_staff_id,is_active) VALUES (?,?,?,?,?,?,'free',?,1)")
    .bind(id,principal.tenantId,location.id,number,section,capacity,staffId).run();
  if (!inserted.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not create table"}},503);
  return c.json({success:true,item:{id,table_number:number,section,capacity,status:"free",assigned_staff_id:staffId}},201);
});

tables.patch("/tables/:id", requireBusinessPermission("tables.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid table id"}},400);
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A JSON object is required"}},400);
  const input = body as Record<string,unknown>;
  const current = await c.env.DB.prepare("SELECT id,table_number,current_order_id FROM tables WHERE id=? AND tenant_id=? AND is_active=1").bind(id,principal.tenantId).first<{id:string;table_number:string;current_order_id:string|null}>();
  if (!current) return c.json({success:false,error:{code:"NOT_FOUND",message:"Table not found"}},404);
  const sets:string[]=[]; const values:unknown[]=[];
  if ("table_number" in input) {
    const number=clean(input.table_number,20);
    if (!number) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Table number is required"}},400);
    const duplicate=await c.env.DB.prepare("SELECT id FROM tables WHERE tenant_id=? AND table_number=? AND is_active=1 AND id<>? LIMIT 1").bind(principal.tenantId,number,id).first();
    if (duplicate) return c.json({success:false,error:{code:"CONFLICT",message:"An active table with this number already exists"}},409);
    sets.push("table_number=?");values.push(number);
  }
  if ("section" in input) { if (input.section!==null && typeof input.section!=="string") return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid section"}},400);sets.push("section=?");values.push(input.section===null?null:clean(input.section,40)||null); }
  if ("capacity" in input) { if (typeof input.capacity!=="number"||!Number.isInteger(input.capacity)||input.capacity<1||input.capacity>100) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Capacity must be between 1 and 100"}},400);sets.push("capacity=?");values.push(input.capacity); }
  if ("assigned_staff_id" in input) {
    const staffId=input.assigned_staff_id;
    if (staffId!==null && (typeof staffId!=="string"||!UUID_RE.test(staffId))) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid staff assignment"}},400);
    if (staffId) {const staff=await c.env.DB.prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(staffId,principal.tenantId).first();if(!staff)return c.json({success:false,error:{code:"NOT_FOUND",message:"Active staff member not found"}},404);}
    sets.push("assigned_staff_id=?");values.push(staffId);
  }
  if ("is_active" in input) {
    if (typeof input.is_active!=="boolean") return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"is_active must be boolean"}},400);
    if (!input.is_active && current.current_order_id) {
      const order=await c.env.DB.prepare("SELECT id FROM orders WHERE id=? AND tenant_id=? AND status NOT IN ('completed','cancelled')").bind(current.current_order_id,principal.tenantId).first();
      if(order)return c.json({success:false,error:{code:"TABLE_OCCUPIED",message:"Close the running bill before deactivating this table"}},409);
    }
    sets.push("is_active=?");values.push(input.is_active?1:0);
  }
  if (!sets.length) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"No supported fields supplied"}},400);
  sets.push("updated_at=CURRENT_TIMESTAMP");
  const result=await c.env.DB.prepare(`UPDATE tables SET ${sets.join(",")} WHERE id=? AND tenant_id=?`).bind(...values,id,principal.tenantId).run();
  if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update table"}},503);
  return c.json({success:true,table_id:id});
});

tables.delete("/tables/:id", requireBusinessPermission("tables.manage"), async (c) => {
  const id=c.req.param("id");
  if(!UUID_RE.test(id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid table id"}},400);
  const principal=c.get("businessPrincipal");
  const table=await c.env.DB.prepare("SELECT current_order_id FROM tables WHERE id=? AND tenant_id=? AND is_active=1").bind(id,principal.tenantId).first<{current_order_id:string|null}>();
  if(!table)return c.json({success:false,error:{code:"NOT_FOUND",message:"Table not found"}},404);
  if(table.current_order_id){const order=await c.env.DB.prepare("SELECT id FROM orders WHERE id=? AND tenant_id=? AND status NOT IN ('completed','cancelled')").bind(table.current_order_id,principal.tenantId).first();if(order)return c.json({success:false,error:{code:"TABLE_OCCUPIED",message:"Close the running bill before deleting this table"}},409);}
  const result=await c.env.DB.prepare("UPDATE tables SET is_active=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(id,principal.tenantId).run();
  if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not delete table"}},503);
  return c.json({success:true,table_id:id});
});

export default tables;
