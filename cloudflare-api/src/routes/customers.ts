import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const customers = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
customers.use("*", requireBusinessAuth);

customers.get("/customers", requireBusinessPermission("customers.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const search = (c.req.query("q") || "").trim().slice(0, 80);
  const limit = Number(c.req.query("limit") || 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "limit must be between 1 and 100" } }, 400);
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  const result = await c.env.DB.prepare(`SELECT id,name,phone,email,notes,marketing_opt_in,points,total_spent,visits,last_visit_at,created_at,updated_at
    FROM customers WHERE tenant_id=? AND (?='' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')
    ORDER BY name COLLATE NOCASE LIMIT ?`).bind(tenantId, search, pattern, pattern, pattern, limit).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load customers" } }, 503);
  return c.json({ success: true, items: result.results });
});

customers.get("/customers/:id", requireBusinessPermission("customers.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer id" } }, 400);
  const row = await c.env.DB.prepare("SELECT id,name,phone,email,notes,marketing_opt_in,points,total_spent,visits,last_visit_at,created_at,updated_at FROM customers WHERE id=? AND tenant_id=?")
    .bind(id, tenantId).first<Record<string, unknown>>();
  if (!row) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Customer not found" } }, 404);
  return c.json({ success: true, customer: row });
});

customers.post("/customers", requireBusinessPermission("customers.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const name = input.name;
  const phone = input.phone;
  const email = input.email;
  const notes = input.notes;
  const marketing = input.marketing_opt_in;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120 ||
      typeof phone !== "string" || !phone.trim() || phone.trim().length > 32 ||
      (email !== undefined && email !== null && (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
      (notes !== undefined && notes !== null && (typeof notes !== "string" || notes.length > 1000)) ||
      (marketing !== undefined && typeof marketing !== "boolean")) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer name, phone, email, notes or marketing preference" } }, 400);
  }
  const normalizedPhone = phone.trim();
  const duplicate = await c.env.DB.prepare("SELECT id FROM customers WHERE tenant_id=? AND phone=? LIMIT 1").bind(tenantId, normalizedPhone).first();
  if (duplicate) return c.json({ success: false, error: { code: "CUSTOMER_EXISTS", message: "A customer with this phone number already exists" } }, 409);
  const id = crypto.randomUUID();
  const result = await c.env.DB.prepare("INSERT INTO customers (id,tenant_id,name,phone,email,notes,marketing_opt_in) VALUES (?,?,?,?,?,?,?)")
    .bind(id, tenantId, name.trim(), normalizedPhone, email ?? null, notes ?? null, marketing === true ? 1 : 0).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not create customer" } }, 503);
  return c.json({ success: true, customer: { id, name: name.trim(), phone: normalizedPhone, email: email ?? null, notes: notes ?? null, marketing_opt_in: marketing === true, points: 0, total_spent: 0, visits: 0 } }, 201);
});

customers.patch("/customers/:id", requireBusinessPermission("customers.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer id" } }, 400);
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const allowed = ["name", "phone", "email", "notes", "marketing_opt_in"];
  if (!Object.keys(input).length || Object.keys(input).some((key) => !allowed.includes(key))) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Unsupported or empty customer update" } }, 400);
  if ((input.name !== undefined && (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 120)) ||
      (input.phone !== undefined && (typeof input.phone !== "string" || !input.phone.trim() || input.phone.trim().length > 32)) ||
      (input.email !== undefined && input.email !== null && (typeof input.email !== "string" || input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email))) ||
      (input.notes !== undefined && input.notes !== null && (typeof input.notes !== "string" || input.notes.length > 1000)) ||
      (input.marketing_opt_in !== undefined && typeof input.marketing_opt_in !== "boolean")) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer update" } }, 400);
  }
  const current = await c.env.DB.prepare("SELECT id FROM customers WHERE id=? AND tenant_id=?").bind(id, tenantId).first();
  if (!current) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Customer not found" } }, 404);
  if (typeof input.phone === "string") {
    const duplicate = await c.env.DB.prepare("SELECT id FROM customers WHERE tenant_id=? AND phone=? AND id<>? LIMIT 1").bind(tenantId, input.phone.trim(), id).first();
    if (duplicate) return c.json({ success: false, error: { code: "CUSTOMER_EXISTS", message: "A customer with this phone number already exists" } }, 409);
  }
  const columns: Record<string, string> = { name: "name", phone: "phone", email: "email", notes: "notes", marketing_opt_in: "marketing_opt_in" };
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of Object.entries(columns)) {
    if (input[key] === undefined) continue;
    sets.push(`${column}=?`);
    const value = input[key];
    values.push(key === "marketing_opt_in" ? (value === true ? 1 : 0) : (key === "name" || key === "phone" ? String(value).trim() : value));
  }
  sets.push("updated_at=CURRENT_TIMESTAMP");
  const result = await c.env.DB.prepare(`UPDATE customers SET ${sets.join(",")} WHERE id=? AND tenant_id=?`).bind(...values, id, tenantId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not update customer" } }, 503);
  const updated = await c.env.DB.prepare("SELECT id,name,phone,email,notes,marketing_opt_in,points,total_spent,visits,last_visit_at,updated_at FROM customers WHERE id=? AND tenant_id=?").bind(id, tenantId).first();
  return c.json({ success: true, customer: updated });
});

export default customers;
