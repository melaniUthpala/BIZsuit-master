import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const router = new Hono<BusinessAuthEnv>();
router.use("*", requireBusinessAuth);

router.get("/reports/me", requireBusinessPermission("staff.self"), async (c) => {
  const principal = c.get("businessPrincipal");
  const tenantId = principal.tenantId;
  const staffId = principal.staffId;
  if (!staffId) return c.json({success:false,error:{code:"STAFF_PROFILE_NOT_FOUND",message:"This session has no staff profile"}},404);
  const fromInput = c.req.query("date_from");
  const toInput = c.req.query("date_to");
  const parseDate = (value: string | undefined, fallback: Date) => {
    if (!value) return fallback;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  };
  const now = new Date();
  const start = parseDate(fromInput,new Date(now.getFullYear(),now.getMonth(),now.getDate()));
  const end = parseDate(toInput,new Date((start || now).getTime()+86400000));
  if (!start || !end || end <= start || end.getTime()-start.getTime()>367*86400000) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid staff performance date range"}},400);
  }
  const row = await c.env.DB.prepare(`
    SELECT u.id AS staff_id,COALESCE(u.full_name,u.username,'Staff') AS name,u.role,
      COUNT(DISTINCT CASE WHEN o.status='completed' AND o.waiter_id=u.id THEN o.id END) AS orders,
      COALESCE(SUM(CASE WHEN o.status='completed' AND o.waiter_id=u.id THEN o.total_amount ELSE 0 END),0) AS sales,
      COUNT(DISTINCT CASE WHEN o.status='completed' AND o.waiter_id=u.id AND o.table_id IS NOT NULL THEN o.table_id END) AS tables_served,
      COALESCE(SUM(CASE WHEN o.status='completed' AND o.waiter_id=u.id THEN COALESCE(o.guests,1) ELSE 0 END),0) AS covers,
      COALESCE(SUM(CASE WHEN o.status='completed' AND o.waiter_id=u.id THEN
        (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi WHERE oi.order_id=o.id AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed'))
        ELSE 0 END),0) AS items,
      COUNT(DISTINCT CASE WHEN o.status='completed' AND o.settled_by=u.id THEN o.id END) AS bills_settled,
      COALESCE(SUM(CASE WHEN o.status='completed' AND o.settled_by=u.id THEN o.total_amount ELSE 0 END),0) AS collected,
      COUNT(DISTINCT CASE WHEN o.status='cancelled' AND (o.waiter_id=u.id OR o.created_by=u.id) THEN o.id END) AS cancelled
    FROM users u LEFT JOIN orders o ON o.tenant_id=u.tenant_id AND o.created_at>=? AND o.created_at<?
    WHERE u.id=? AND u.tenant_id=? GROUP BY u.id,u.full_name,u.username,u.role
  `).bind(start.toISOString(),end.toISOString(),staffId,tenantId).first<any>();
  if (!row) return c.json({success:false,error:{code:"STAFF_PROFILE_NOT_FOUND",message:"Staff profile not found"}},404);
  const orders = Number(row.orders||0), sales = Number(row.sales||0);
  return c.json({
    staff_id:staffId,name:row.name,role:row.role,
    orders,sales,average_bill:orders?Math.round((sales/orders+Number.EPSILON)*100)/100:0,
    tables_served:Number(row.tables_served||0),covers:Number(row.covers||0),items:Number(row.items||0),
    bills_settled:Number(row.bills_settled||0),collected:Number(row.collected||0),cancelled:Number(row.cancelled||0),
  });
});

export default router;
