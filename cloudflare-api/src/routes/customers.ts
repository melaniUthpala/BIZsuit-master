import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const customers = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE_RE = /^\+?[0-9][0-9\s().-]{5,30}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELDS = "id,name,phone,email,notes,marketing_opt_in,points,total_spent,visits,last_visit_at,created_at,updated_at";
customers.use("/customers", requireBusinessAuth);
customers.use("/customers/*", requireBusinessAuth);
customers.use("/crm/customers", requireBusinessAuth);
customers.use("/crm/customers/*", requireBusinessAuth);

function serialize(row: Record<string, unknown>) {
  const points = Number(row.points || 0);
  return { ...row, marketing_opt_in: Boolean(row.marketing_opt_in),
    tier: points >= 500 ? "Gold" : points >= 100 ? "Silver" : "Bronze" };
}

async function listCustomers(c: Context<BusinessAuthEnv>) {
  const tenantId = c.get("businessPrincipal").tenantId;
  const search = (c.req.query("q") || "").trim().slice(0, 60);
  const limit = Number(c.req.query("limit") || 100);
  const offset = Number(c.req.query("offset") || 0);
  const sort = c.req.query("sort") || "recent";
  const tier = c.req.query("tier");
  const optedIn = c.req.query("opted_in");
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0 ||
      !["recent", "name", "points", "spent", "visits"].includes(sort) ||
      (tier && !["Gold", "Silver", "Bronze"].includes(tier)) ||
      (optedIn && optedIn !== "true" && optedIn !== "false")) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer filters or pagination" } }, 400);
  }
  const where = ["tenant_id=?"];
  const args: unknown[] = [tenantId];
  if (search) {
    where.push("(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')");
    const escaped = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    args.push(escaped, escaped, escaped);
  }
  if (optedIn === "true") where.push("marketing_opt_in=1 AND email IS NOT NULL");
  if (optedIn === "false") where.push("(marketing_opt_in=0 OR email IS NULL)");
  if (tier === "Gold") where.push("points>=500");
  if (tier === "Silver") where.push("points>=100 AND points<500");
  if (tier === "Bronze") where.push("points<100");
  const clause = where.join(" AND ");
  const counts = await c.env.DB.prepare(`SELECT
    SUM(CASE WHEN points>=500 THEN 1 ELSE 0 END) AS Gold,
    SUM(CASE WHEN points>=100 AND points<500 THEN 1 ELSE 0 END) AS Silver,
    SUM(CASE WHEN points<100 THEN 1 ELSE 0 END) AS Bronze,
    COUNT(*) AS all_count,
    SUM(CASE WHEN marketing_opt_in=1 AND email IS NOT NULL THEN 1 ELSE 0 END) AS opted_in
    FROM customers WHERE tenant_id=?`).bind(tenantId).first<Record<string, number>>();
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM customers WHERE ${clause}`).bind(...args).first<{total:number}>();
  const order = ({recent:"last_visit_at DESC, name COLLATE NOCASE",name:"name COLLATE NOCASE",points:"points DESC, name COLLATE NOCASE",spent:"total_spent DESC, name COLLATE NOCASE",visits:"visits DESC, name COLLATE NOCASE"} as Record<string,string>)[sort];
  const rows = await c.env.DB.prepare(`SELECT ${FIELDS} FROM customers WHERE ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...args, limit, offset).all<Record<string, unknown>>();
  if (!rows.success || !total || !counts) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load customers" } }, 503);
  c.header("X-Total-Count", String(total.total));
  c.header("X-Counts", JSON.stringify({
    Gold: counts.Gold || 0, Silver: counts.Silver || 0, Bronze: counts.Bronze || 0,
    all: counts.all_count || 0, opted_in: counts.opted_in || 0,
  }));
  return c.json(rows.results.map(serialize));
}

async function getCustomer(c: Context<BusinessAuthEnv>) {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id") || "";
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer id" } }, 400);
  const row = await c.env.DB.prepare(`SELECT ${FIELDS} FROM customers WHERE id=? AND tenant_id=?`)
    .bind(id, tenantId).first<Record<string, unknown>>();
  if (!row) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Customer not found" } }, 404);
  const orders = await c.env.DB.prepare(`SELECT id,code,invoice_no,total_amount,type,channel,status,created_at
    FROM orders WHERE customer_id=? AND tenant_id=? ORDER BY created_at DESC LIMIT 50`).bind(id, tenantId).all<Record<string, unknown>>();
  if (!orders.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load customer orders" } }, 503);
  return c.json({ ...serialize(row), orders: orders.results });
}

async function createCustomer(c: Context<BusinessAuthEnv>) {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const name = input.name, phone = input.phone, email = input.email, notes = input.notes, marketing = input.marketing_opt_in;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100 ||
      typeof phone !== "string" || !PHONE_RE.test(phone.trim()) ||
      (email !== undefined && email !== null && (typeof email !== "string" || email.length > 254 || !EMAIL_RE.test(email))) ||
      (notes !== undefined && notes !== null && (typeof notes !== "string" || notes.length > 500)) ||
      (marketing !== undefined && typeof marketing !== "boolean")) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer name, phone, email, notes or marketing preference" } }, 400);
  }
  const normalizedPhone = phone.replace(/\s/g, "");
  const duplicate = await c.env.DB.prepare("SELECT id FROM customers WHERE tenant_id=? AND phone=? LIMIT 1").bind(tenantId, normalizedPhone).first();
  if (duplicate) return c.json({ success: false, error: { code: "CUSTOMER_EXISTS", message: "A customer with this phone number already exists" } }, 409);
  const id = crypto.randomUUID();
  const result = await c.env.DB.prepare("INSERT INTO customers (id,tenant_id,name,phone,email,notes,marketing_opt_in) VALUES (?,?,?,?,?,?,?)")
    .bind(id, tenantId, name.trim(), normalizedPhone, email ?? null, notes ?? null, marketing === true ? 1 : 0).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not create customer" } }, 503);
  return c.json({ id, name: name.trim(), phone: normalizedPhone, email: email ?? null, notes: notes ?? null, marketing_opt_in: marketing === true, points: 0, total_spent: 0, visits: 0, tier: "Bronze" }, 201);
}

async function updateCustomer(c: Context<BusinessAuthEnv>) {
  const tenantId = c.get("businessPrincipal").tenantId;
  const principal = c.get("businessPrincipal");
  const id = c.req.param("id") || "";
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer id" } }, 400);
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const allowed = ["name", "phone", "email", "notes", "marketing_opt_in", "points"];
  if (!Object.keys(input).length || Object.keys(input).some((key) => !allowed.includes(key))) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Unsupported or empty customer update" } }, 400);
  if (input.points !== undefined && !["owner", "manager"].includes(principal.role)) return c.json({ success: false, error: { code: "FORBIDDEN", message: "Only managers can change loyalty points" } }, 403);
  if ((input.name !== undefined && (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 100)) ||
      (input.phone !== undefined && (typeof input.phone !== "string" || !PHONE_RE.test(input.phone.trim()))) ||
      (input.email !== undefined && input.email !== null && (typeof input.email !== "string" || input.email.length > 254 || !EMAIL_RE.test(input.email))) ||
      (input.notes !== undefined && input.notes !== null && (typeof input.notes !== "string" || input.notes.length > 500)) ||
      (input.marketing_opt_in !== undefined && typeof input.marketing_opt_in !== "boolean") ||
      (input.points !== undefined && (!Number.isInteger(input.points) || Number(input.points) < 0 || Number(input.points) > 10000000))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer update" } }, 400);
  }
  const current = await c.env.DB.prepare("SELECT id FROM customers WHERE id=? AND tenant_id=?").bind(id, tenantId).first();
  if (!current) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Customer not found" } }, 404);
  if (typeof input.phone === "string") {
    const phone = input.phone.replace(/\s/g, "");
    const duplicate = await c.env.DB.prepare("SELECT id FROM customers WHERE tenant_id=? AND phone=? AND id<>? LIMIT 1").bind(tenantId, phone, id).first();
    if (duplicate) return c.json({ success: false, error: { code: "CUSTOMER_EXISTS", message: "A customer with this phone number already exists" } }, 409);
    input.phone = phone;
  }
  const columns: Record<string, string> = { name:"name",phone:"phone",email:"email",notes:"notes",marketing_opt_in:"marketing_opt_in",points:"points" };
  const sets: string[] = [], values: unknown[] = [];
  for (const [key,column] of Object.entries(columns)) {
    if (input[key] === undefined) continue;
    sets.push(`${column}=?`);
    const value=input[key];
    values.push(key==="marketing_opt_in" ? (value===true?1:0) : key==="name" ? String(value).trim() : value);
  }
  sets.push("updated_at=CURRENT_TIMESTAMP");
  const result=await c.env.DB.prepare(`UPDATE customers SET ${sets.join(",")} WHERE id=? AND tenant_id=?`).bind(...values,id,tenantId).run();
  if (!result.success) return c.json({ success:false,error:{code:"DATABASE_ERROR",message:"Could not update customer"} },503);
  const updated=await c.env.DB.prepare(`SELECT ${FIELDS} FROM customers WHERE id=? AND tenant_id=?`).bind(id,tenantId).first<Record<string,unknown>>();
  return c.json(updated?serialize(updated):null);
}

customers.get("/customers", requireBusinessPermission("customers.view"), listCustomers);
customers.get("/customers/lookup", requireBusinessPermission("customers.view"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId, phone=c.req.query("phone")||"";
  if(!PHONE_RE.test(phone)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid phone number"}},400);
  const row=await c.env.DB.prepare(`SELECT ${FIELDS} FROM customers WHERE tenant_id=? AND phone=? LIMIT 1`).bind(tenantId,phone.replace(/\s/g,"")).first<Record<string,unknown>>();
  if(!row) return c.json({success:false,error:{code:"NOT_FOUND",message:"Customer not found"}},404);
  return c.json(serialize(row));
});
customers.get("/customers/:id", requireBusinessPermission("customers.view"), getCustomer);
customers.post("/customers", requireBusinessPermission("customers.manage"), createCustomer);
customers.patch("/customers/:id", requireBusinessPermission("customers.manage"), updateCustomer);
customers.put("/customers/:id", requireBusinessPermission("customers.manage"), updateCustomer);
customers.get("/crm/customers", requireBusinessPermission("customers.view"), listCustomers);
customers.get("/crm/customers/lookup", requireBusinessPermission("customers.view"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId, phone=c.req.query("phone")||"";
  if(!PHONE_RE.test(phone)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid phone number"}},400);
  const row=await c.env.DB.prepare(`SELECT ${FIELDS} FROM customers WHERE tenant_id=? AND phone=? LIMIT 1`).bind(tenantId,phone.replace(/\s/g,"")).first<Record<string,unknown>>();
  if(!row) return c.json({success:false,error:{code:"NOT_FOUND",message:"Customer not found"}},404);
  return c.json({success:true,customer:serialize(row)});
});
customers.get("/crm/customers/:id", requireBusinessPermission("customers.view"), getCustomer);
customers.post("/crm/customers", requireBusinessPermission("customers.manage"), createCustomer);
customers.patch("/crm/customers/:id", requireBusinessPermission("customers.manage"), updateCustomer);
customers.put("/crm/customers/:id", requireBusinessPermission("customers.manage"), updateCustomer);

export default customers;
