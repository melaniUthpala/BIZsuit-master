import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const kitchen = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = ["pending", "preparing", "ready", "served", "cancelled"] as const;
type TicketStatus = typeof STATUSES[number];
kitchen.use("/kitchen", requireBusinessAuth);
kitchen.use("/kitchen/*", requireBusinessAuth);
kitchen.use("/kots/*", requireBusinessAuth);

kitchen.get("/kitchen/tickets", requireBusinessPermission("orders.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const status = c.req.query("status") || "active";
  if (!["active", "ready", "recent", "all"].includes(status)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid kitchen ticket filter" } }, 400);
  }
  const predicates = ["k.tenant_id = ?", "o.tenant_id = ?"];
  const values: unknown[] = [tenantId, tenantId];
  if (status === "active") predicates.push("k.status IN ('pending','preparing','ready')");
  else if (status === "ready") predicates.push("k.status = 'ready'");
  else if (status === "recent") {
    predicates.push("k.status IN ('served','cancelled')", "k.updated_at >= datetime('now','-2 hours')");
  } else predicates.push("k.created_at >= datetime('now','-24 hours')");
  const orderBy = status === "recent" ? "k.updated_at DESC" : "k.created_at ASC";
  const tickets = await c.env.DB.prepare(`
    SELECT k.id,k.kot_no,k.status,k.order_id,k.created_at,k.updated_at,
      o.code AS order_code,o.token_no,o.type,o.channel,o.table_id,o.brand_id,
      o.customer_name,o.notes AS order_notes,o.bill_label,
      t.table_number AS table_label,b.name AS brand
    FROM kots k
    INNER JOIN orders o ON o.id=k.order_id AND o.tenant_id=k.tenant_id
    LEFT JOIN tables t ON t.id=o.table_id AND t.tenant_id=o.tenant_id
    LEFT JOIN brands b ON b.id=o.brand_id AND b.tenant_id=o.tenant_id
    WHERE ${predicates.join(" AND ")}
    ORDER BY ${orderBy} LIMIT ?
  `).bind(...values, status === "recent" ? 50 : 200).all<Record<string, unknown>>();
  if (!tickets.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load kitchen tickets" } }, 503);
  if (!tickets.results.length) return c.json({ success: true, items: [] });

  const ids = tickets.results.map((ticket) => String(ticket.id));
  const placeholders = ids.map(() => "?").join(",");
  const lines = await c.env.DB.prepare(`
    SELECT oi.id,oi.kot_id,oi.name,oi.variant_name,oi.quantity,oi.notes,
      oi.kitchen_status,oi.void_reason
    FROM order_items oi
    INNER JOIN kots k ON k.id=oi.kot_id
    WHERE k.tenant_id=? AND oi.kot_id IN (${placeholders})
    ORDER BY oi.created_at,oi.id
  `).bind(tenantId, ...ids).all<Record<string, unknown>>();
  if (!lines.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load kitchen ticket items" } }, 503);
  const byTicket = new Map<string, Record<string, unknown>[]>();
  for (const line of lines.results) {
    const key = String(line.kot_id);
    const items = byTicket.get(key) || [];
    items.push({
      id: line.id, name: line.name, variant_name: line.variant_name,
      quantity: line.quantity, notes: line.notes,
      status: line.kitchen_status || "pending",
      is_void: line.kitchen_status === "void" || line.kitchen_status === "removed",
      void_reason: line.void_reason,
    });
    byTicket.set(key, items);
  }
  return c.json({ success: true, items: tickets.results.map((ticket) => ({
    id: ticket.id, kot_no: ticket.kot_no, status: ticket.status,
    order_id: ticket.order_id, order_code: ticket.order_code, token_no: ticket.token_no,
    type: ticket.type, channel: ticket.channel, table_label: ticket.table_label,
    brand: ticket.brand, customer_name: ticket.customer_name, notes: ticket.order_notes,
    bill_label: ticket.bill_label, created_at: ticket.created_at, updated_at: ticket.updated_at,
    bumped_at: ["served", "cancelled"].includes(String(ticket.status)) ? ticket.updated_at : null,
    items: byTicket.get(String(ticket.id)) || [],
  })) });
});

async function updateTicket(c: Context<BusinessAuthEnv>) {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("kot_id") || "";
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid kitchen ticket id" } }, 400);
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const status = (body as Record<string, unknown>).status;
  if (typeof status !== "string" || !STATUSES.includes(status as TicketStatus)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Unknown kitchen status" } }, 400);
  }
  const ticket = await c.env.DB.prepare("SELECT id,status FROM kots WHERE id=? AND tenant_id=? LIMIT 1")
    .bind(id, tenantId).first<{ id: string; status: string }>();
  if (!ticket) return c.json({ success: false, error: { code: "NOT_FOUND", message: "KOT not found" } }, 404);
  if (ticket.status === "cancelled" && status !== "cancelled") {
    return c.json({ success: false, error: { code: "TICKET_CANCELLED", message: "This ticket was cancelled" } }, 409);
  }
  const now = new Date().toISOString();
  const lineUpdate = status === "cancelled"
    ? c.env.DB.prepare("UPDATE order_items SET kitchen_status='void',void_reason=COALESCE(void_reason,'Ticket cancelled'),status_at=? WHERE kot_id=? AND COALESCE(kitchen_status,'pending')<>'void'").bind(now, id)
    : c.env.DB.prepare("UPDATE order_items SET kitchen_status=?,status_at=? WHERE kot_id=? AND COALESCE(kitchen_status,'pending')<>'void' AND COALESCE(kitchen_status,'pending')<>'removed'").bind(status, now, id);
  const updated = await c.env.DB.batch([
    lineUpdate,
    c.env.DB.prepare("UPDATE kots SET status=?,updated_at=? WHERE id=? AND tenant_id=?").bind(status, now, id, tenantId),
  ]);
  if (updated.some((result) => !result.success)) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not update kitchen ticket" } }, 503);
  }
  return c.json({ success: true, id, status });
}

kitchen.put("/kitchen/tickets/:kot_id/status", requireBusinessPermission("kot.manage"), updateTicket);
// Compatibility aliases retained by the FastAPI backend for older app builds.
kitchen.get("/kitchen/kds/orders", requireBusinessPermission("orders.view"), async (c) => {
  const url = new URL(c.req.url);
  url.pathname = "/api/v1/kitchen/tickets";
  url.search = "?status=active";
  return c.redirect(url.toString(), 307);
});
kitchen.put("/kitchen/kds/orders/:kot_id/status", requireBusinessPermission("kot.manage"), updateTicket);

export default kitchen;
