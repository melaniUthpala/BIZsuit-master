import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const reports = new Hono<BusinessAuthEnv>();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (v: unknown): v is string => { if (typeof v !== "string" || !DATE_RE.test(v)) return false; const parsed = Date.parse(v + "T00:00:00Z"); return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === v; };
function period(c: { req: { query(name: string): string | undefined } }) {
  const from = c.req.query("date_from") || c.req.query("from");
  const to = c.req.query("date_to") || c.req.query("to");
  const parse = (value: string | undefined, fallback: Date) => {
    if (!value) return fallback;
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d : null;
  };
  const now = new Date();
  const start = parse(from, new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  const end = parse(to, new Date(start ? start.getTime() + 86400000 : now.getTime()));
  if (!start || !end || end <= start || end.getTime() - start.getTime() > 367 * 86400000) return null;
  return { start: start.toISOString(), end: end.toISOString(), from: start.toISOString(), to: end.toISOString() };
}
reports.use("/reports", requireBusinessAuth);
reports.use("/reports/*", requireBusinessAuth);

reports.get("/reports/summary", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const range = period(c);
  if (!range) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Use valid date_from/date_to timestamps and a range under 367 days" } }, 400);
  const db = c.env.DB;
  // Qualify the joined orders columns: payments also has created_at, so an
  // unqualified completed clause makes the payment breakdown fail with an
  // "ambiguous column name: created_at" SQL error.
  const completed = "tenant_id=? AND status='completed' AND archived_at IS NULL AND created_at>=? AND created_at<?";
  const completedOrder = "o.tenant_id=? AND o.status='completed' AND o.archived_at IS NULL AND o.created_at>=? AND o.created_at<?";
  const base = "tenant_id=? AND created_at>=? AND created_at<?";
  const totals = await db.prepare(`SELECT COUNT(*) AS orders,COALESCE(SUM(total_amount),0) AS gross_sales,
    COALESCE(SUM(subtotal-discount_amount),0) AS net_sales,COALESCE(SUM(tax_amount),0) AS tax,
    COALESCE(SUM(discount_amount),0) AS discounts,COALESCE(SUM(commission_amount),0) AS commission,
    COALESCE(SUM(round_off),0) AS round_off FROM orders WHERE ${completed}`)
    .bind(tenantId,range.start,range.end).first<Record<string,number>>();
  if (!totals) return c.json({ success:false,error:{code:"DATABASE_ERROR",message:"Could not load sales summary"}},503);
  const [cancelled,open,byPayment,byChannel,byType,topItems,byCategory,orders] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS count,COALESCE(SUM(total_amount),0) AS amount FROM orders WHERE ${base} AND status='cancelled'`).bind(tenantId,range.start,range.end).first<{count:number;amount:number}>(),
    db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(total_amount),0) AS amount FROM orders WHERE tenant_id=? AND status IN ('open','placed')").bind(tenantId).first<{count:number;amount:number}>(),
    db.prepare(`SELECT p.method,SUM(p.amount) AS amount,COUNT(p.id) AS count FROM payments p INNER JOIN orders o ON o.id=p.order_id WHERE ${completedOrder} GROUP BY p.method`).bind(tenantId,range.start,range.end).all(),
    db.prepare(`SELECT channel,COUNT(*) AS orders,SUM(total_amount) AS amount,SUM(commission_amount) AS commission FROM orders WHERE ${completed} GROUP BY channel`).bind(tenantId,range.start,range.end).all(),
    db.prepare(`SELECT type,COUNT(*) AS orders,SUM(total_amount) AS amount FROM orders WHERE ${completed} GROUP BY type`).bind(tenantId,range.start,range.end).all(),
    db.prepare(`SELECT COALESCE(oi.name,p.name) AS name,SUM(oi.quantity) AS quantity,SUM(oi.subtotal) AS revenue FROM order_items oi INNER JOIN orders o ON o.id=oi.order_id INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=o.tenant_id WHERE ${completedOrder} AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed') GROUP BY COALESCE(oi.name,p.name) ORDER BY revenue DESC LIMIT 10`).bind(tenantId,range.start,range.end).all(),
    db.prepare(`SELECT COALESCE(pc.name,'Uncategorised') AS category,SUM(oi.quantity) AS quantity,SUM(oi.subtotal) AS revenue FROM order_items oi INNER JOIN orders o ON o.id=oi.order_id INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=o.tenant_id LEFT JOIN product_categories pc ON pc.id=p.category_id AND pc.tenant_id=o.tenant_id WHERE ${completedOrder} AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed') GROUP BY pc.name ORDER BY revenue DESC`).bind(tenantId,range.start,range.end).all(),
    db.prepare(`SELECT created_at,total_amount FROM orders WHERE ${completed}`).bind(tenantId,range.start,range.end).all<{created_at:string;total_amount:number}>(),
  ]);
  if ([byPayment,byChannel,byType,topItems,byCategory,orders].some(r=>!r.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load sales breakdown"}},503);
  const hourly=Array(24).fill(0) as number[];
  const timezone=c.env.TIMEZONE||"Asia/Colombo";
  for(const order of orders.results){const hour=Number(new Intl.DateTimeFormat("en-GB",{timeZone:timezone,hour:"2-digit",hourCycle:"h23"}).format(new Date(order.created_at)));if(hour>=0&&hour<24)hourly[hour]+=Number(order.total_amount||0);}
  const count=Number(totals.orders||0),gross=Number(totals.gross_sales||0),discounts=Number(totals.discounts||0);
  return c.json({
    from:range.start,to:range.end,orders:count,gross_sales:gross,net_sales:Number(totals.net_sales||0),tax:Number(totals.tax||0),
    discounts,commission:Number(totals.commission||0),round_off:Number(totals.round_off||0),
    average_order_value:count?Math.round((gross/count+Number.EPSILON)*100)/100:0,
    cancelled_orders:Number(cancelled?.count||0),cancelled_value:Number(cancelled?.amount||0),
    open_orders:Number(open?.count||0),open_value:Number(open?.amount||0),
    by_payment:byPayment.results,by_channel:byChannel.results.map((r:any)=>({...r,net:Number(r.amount||0)-Number(r.commission||0)})),
    by_type:byType.results,hourly:hourly.map(v=>Math.round((v+Number.EPSILON)*100)/100),
    top_items:topItems.results,by_category:byCategory.results,
  });
});

reports.get("/reports/items", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId,range=period(c);
  if(!range)return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid report date range"}},400);
  const result=await c.env.DB.prepare(`SELECT oi.name,oi.variant_name AS variant,SUM(oi.quantity) AS quantity,SUM(oi.subtotal) AS revenue,SUM(oi.tax_amount) AS tax
    FROM order_items oi INNER JOIN orders o ON o.id=oi.order_id
    WHERE o.tenant_id=? AND o.status='completed' AND o.archived_at IS NULL AND o.created_at>=? AND o.created_at<?
      AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed')
    GROUP BY oi.name,oi.variant_name ORDER BY revenue DESC`).bind(tenantId,range.start,range.end).all();
  if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load item sales"}},503);
  return c.json(result.results);
});

reports.get("/reports/staff", requireBusinessPermission("reports.view"), requireBusinessPermission("staff.view"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId,range=period(c);
  if(!range)return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid report date range"}},400);
  const result=await c.env.DB.prepare(`SELECT o.waiter_id AS user_id,COALESCE(u.full_name,u.username,'Former staff') AS name,
    COUNT(o.id) AS orders,COALESCE(SUM(o.total_amount),0) AS amount
    FROM orders o LEFT JOIN users u ON u.id=o.waiter_id AND u.tenant_id=o.tenant_id
    WHERE o.tenant_id=? AND o.status='completed' AND o.archived_at IS NULL AND o.waiter_id IS NOT NULL AND o.created_at>=? AND o.created_at<?
    GROUP BY o.waiter_id,u.full_name,u.username ORDER BY amount DESC`).bind(tenantId,range.start,range.end).all();
  if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load staff performance"}},503);
  return c.json(result.results);
});

reports.get("/reports/wastage", requireBusinessPermission("reports.view"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId,range=period(c);
  if(!range)return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid report date range"}},400);
  const result=await c.env.DB.prepare(`SELECT p.name AS product,ABS(SUM(il.quantity_change)) AS quantity,
    ABS(SUM(il.quantity_change*COALESCE(il.unit_cost,p.cost_price,0))) AS cost
    FROM inventory_logs il INNER JOIN products p ON p.id=il.product_id AND p.tenant_id=il.tenant_id
    WHERE il.tenant_id=? AND il.reason='wastage' AND il.created_at>=? AND il.created_at<?
    GROUP BY p.id,p.name ORDER BY cost DESC`).bind(tenantId,range.start,range.end).all();
  if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load wastage report"}},503);
  return c.json(result.results);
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
