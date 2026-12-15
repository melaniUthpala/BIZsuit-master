import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const reports = new Hono<BusinessAuthEnv>();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (v: unknown): v is string => { if (typeof v !== "string" || !DATE_RE.test(v)) return false; const parsed = Date.parse(v + "T00:00:00Z"); return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === v; };
function period(c: { req: { query(name: string): string | undefined } }) {
  const from = c.req.query("from") || new Date().toISOString().slice(0,10);
  const to = c.req.query("to") || from;
  return validDate(from) && validDate(to) && from <= to ? { from, to } : null;
}
reports.use("*", requireBusinessAuth);

reports.get("/reports/summary", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const range = period(c);
  if (!range) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Use valid from/to dates in YYYY-MM-DD format" } }, 400);
  const row = await c.env.DB.prepare(`SELECT
    COUNT(*) AS order_count,
    COALESCE(SUM(CASE WHEN status='completed' THEN total_amount ELSE 0 END),0) AS completed_sales,
    COALESCE(SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END),0) AS cancelled_orders,
    COALESCE(SUM(CASE WHEN payment_status='paid' THEN 1 ELSE 0 END),0) AS paid_orders,
    COALESCE(SUM(CASE WHEN payment_status IN ('unpaid','partial') THEN 1 ELSE 0 END),0) AS outstanding_orders
    FROM orders WHERE tenant_id=? AND date(created_at) BETWEEN ? AND ?`).bind(tenantId, range.from, range.to).first<Record<string, number>>();
  if (!row) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load sales summary" } }, 503);
  return c.json({ success: true, period: range, summary: { order_count: Number(row.order_count), completed_sales: Number(row.completed_sales), cancelled_orders: Number(row.cancelled_orders), paid_orders: Number(row.paid_orders), outstanding_orders: Number(row.outstanding_orders) } });
});

reports.get("/reports/sales-by-day", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const range = period(c);
  if (!range) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Use valid from/to dates in YYYY-MM-DD format" } }, 400);
  const result = await c.env.DB.prepare(`SELECT date(created_at) AS day, COUNT(*) AS orders,
    COALESCE(SUM(CASE WHEN status='completed' THEN total_amount ELSE 0 END),0) AS sales
    FROM orders WHERE tenant_id=? AND date(created_at) BETWEEN ? AND ?
    GROUP BY date(created_at) ORDER BY day ASC`).bind(tenantId, range.from, range.to).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load daily sales" } }, 503);
  return c.json({ success: true, period: range, items: result.results });
});

reports.get("/reports/top-products", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const range = period(c);
  const limit = Number(c.req.query("limit") || 10);
  if (!range || !Number.isInteger(limit) || limit < 1 || limit > 50) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid date range or limit (1-50)" } }, 400);
  const result = await c.env.DB.prepare(`SELECT oi.product_id,COALESCE(oi.name,p.name) AS product_name,
    SUM(oi.quantity) AS quantity_sold,SUM(oi.subtotal) AS revenue
    FROM order_items oi INNER JOIN orders o ON o.id=oi.order_id AND o.tenant_id=?
    INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=?
    WHERE o.status='completed' AND date(o.created_at) BETWEEN ? AND ?
    GROUP BY oi.product_id,COALESCE(oi.name,p.name)
    ORDER BY quantity_sold DESC,revenue DESC LIMIT ?`).bind(tenantId, tenantId, range.from, range.to, limit).all();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load top products" } }, 503);
  return c.json({ success: true, period: range, items: result.results });
});

reports.get("/reports/low-stock", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const result = await c.env.DB.prepare(`SELECT p.id,p.name,p.sku,p.low_stock_threshold,
    COALESCE(SUM(il.quantity_change),0) AS quantity
    FROM products p LEFT JOIN inventory_logs il ON il.product_id=p.id AND il.tenant_id=p.tenant_id
    WHERE p.tenant_id=? AND p.is_active=1 AND p.track_stock=1
    GROUP BY p.id,p.name,p.sku,p.low_stock_threshold
    HAVING COALESCE(SUM(il.quantity_change),0) <= COALESCE(p.low_stock_threshold,10)
    ORDER BY quantity ASC,p.name COLLATE NOCASE LIMIT 200`).bind(tenantId).all();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load low-stock report" } }, 503);
  return c.json({ success: true, items: result.results });
});

export default reports;
