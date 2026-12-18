import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessRoles, type BusinessAuthEnv } from "../lib/business-auth";

const r = new Hono<BusinessAuthEnv>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OWNER_ACTIONS = ["order.cancel","order.void_item","order.remove_item","order.comp","order.discount","order.split","order.merge","order.reprint","order.archive","menu.change"];
const LABELS: Record<string,string> = {
 "order.cancel":"Cancelled a bill","order.void_item":"Cancelled items","order.remove_item":"Removed items",
 "order.comp":"Gave items on the house","order.discount":"Gave a discount","order.split":"Split a bill",
 "order.merge":"Merged bills","order.reprint":"Reprinted a bill","order.archive":"Archived bills (by BIZsuit)",
 "menu.change":"Changed a menu item"
};
const parse = <T>(value: unknown, fallback: T): T => {
 try { return (typeof value === "string" ? JSON.parse(value) : value) as T ?? fallback; } catch { return fallback; }
};
const money = (value: unknown) => Number((Number(value ?? 0)).toFixed(2));
const iso = (value: unknown): string | null => {
 if (typeof value !== "string" || !value) return null;
 const normalized = /(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(value) ? value : value.replace(" ", "T") + "Z";
 const date = new Date(normalized);
 return Number.isFinite(date.getTime()) ? date.toISOString() : value;
};
const dateValue = (value: string | undefined, fallback: Date) => {
 if (!value) return fallback;
 const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + "Z";
 const date = new Date(normalized);
 return Number.isFinite(date.getTime()) ? date : null;
};
const eventItem = (row: any) => ({
 id: row.id, action: row.action, order_id: row.entity_type === "order" ? row.entity_id : null,
 label: LABELS[row.action] || row.action, by: row.actor_name,
 by_staff_id: row.actor_staff_id || null, summary: row.summary,
 details: parse(row.details, null), at: iso(row.created_at),
});
const fail = (c: any, status: number, code: string, message: string) =>
 c.json({ success: false, error: { code, message } }, status);

r.use("/owner/*", requireBusinessAuth);
r.get("/owner/watch/events", requireBusinessRoles("owner"), async c => {
 const now = new Date(), end = dateValue(c.req.query("date_to"), now);
 const start = dateValue(c.req.query("date_from"), new Date(now.getTime() - 7 * 86400000));
 const staffId = c.req.query("staff_id") || "";
 const limit = Number(c.req.query("limit") || 200), offset = Number(c.req.query("offset") || 0);
 if (!start || !end || end <= start || (staffId && !UUID.test(staffId)) ||
  !Number.isInteger(limit) || limit < 1 || limit > 1000 || !Number.isInteger(offset) || offset < 0)
  return fail(c, 422, "VALIDATION_ERROR", "Invalid owner watch filters");
 const tenant = c.get("businessPrincipal").tenantId;
 const where = "tenant_id=? AND action IN (" + OWNER_ACTIONS.map(() => "?").join(",") + ") AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)" + (staffId ? " AND actor_staff_id=?" : "");
 const values: unknown[] = [tenant, ...OWNER_ACTIONS, start.toISOString(), end.toISOString()];
 if (staffId) values.push(staffId);
 const [count, rows] = await Promise.all([
  c.env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE " + where).bind(...values).first<any>(),
  c.env.DB.prepare("SELECT id,action,entity_type,entity_id,actor_staff_id,actor_name,summary,details,created_at FROM audit_logs WHERE " + where + " ORDER BY created_at DESC LIMIT ? OFFSET ?")
   .bind(...values, limit, offset).all<any>(),
 ]);
 return c.json({ total: Number(count?.total || 0), events: (rows.results || []).map(eventItem) });
});

r.get("/owner/watch", requireBusinessRoles("owner"), async c => {
 const now = new Date(), end = dateValue(c.req.query("date_to"), now);
 const start = dateValue(c.req.query("date_from"), new Date(now.getTime() - 7 * 86400000));
 const staffId = c.req.query("staff_id") || "";
 const limit = Number(c.req.query("limit") || 200), offset = Number(c.req.query("offset") || 0);
 if (!start || !end || end <= start || (staffId && !UUID.test(staffId)) ||
  !Number.isInteger(limit) || limit < 1 || limit > 1000 || !Number.isInteger(offset) || offset < 0)
  return fail(c, 422, "VALIDATION_ERROR", "Invalid owner watch filters");
 const tenant = c.get("businessPrincipal").tenantId, from = start.toISOString(), to = end.toISOString();
 const [staffRows, cancelledRows, goneRows, compRows, discountRows, eventCount, eventRows, versionRows] = await Promise.all([
  c.env.DB.prepare("SELECT id,username,full_name FROM users WHERE tenant_id=?").bind(tenant).all<any>(),
  c.env.DB.prepare("SELECT id,code,invoice_no,total_amount,cancel_reason,table_id,created_at,updated_at FROM orders WHERE tenant_id=? AND status='cancelled' AND datetime(updated_at)>=datetime(?) AND datetime(updated_at)<datetime(?)")
   .bind(tenant, from, to).all<any>(),
  c.env.DB.prepare("SELECT i.order_id,o.code,o.status,i.name,i.variant_name,i.quantity,i.unit_price,i.kitchen_status,i.void_reason,i.voided_by,i.status_at FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.tenant_id=? AND i.kitchen_status IN ('void','removed') AND datetime(i.status_at)>=datetime(?) AND datetime(i.status_at)<datetime(?)")
   .bind(tenant, from, to).all<any>(),
  c.env.DB.prepare("SELECT i.order_id,o.code,i.name,i.quantity,i.comp_value,i.comp_reason,o.waiter_id,o.settled_by FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.tenant_id=? AND i.comp_reason IS NOT NULL AND o.status<>'cancelled' AND datetime(o.created_at)>=datetime(?) AND datetime(o.created_at)<datetime(?)")
   .bind(tenant, from, to).all<any>(),
  c.env.DB.prepare("SELECT id,code,invoice_no,total_amount,discount_amount,offer_discount,settled_by FROM orders WHERE tenant_id=? AND status='completed' AND datetime(completed_at)>=datetime(?) AND datetime(completed_at)<datetime(?) AND discount_amount>offer_discount")
   .bind(tenant, from, to).all<any>(),
  c.env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE tenant_id=? AND action IN ("+OWNER_ACTIONS.map(()=>"?").join(",")+") AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)"+(staffId?" AND actor_staff_id=?":""))
   .bind(...[tenant,...OWNER_ACTIONS,from,to,...(staffId?[staffId]:[])]).first<any>(),
  c.env.DB.prepare("SELECT id,action,entity_type,entity_id,actor_staff_id,actor_name,summary,details,created_at FROM audit_logs WHERE tenant_id=? AND action IN ("+OWNER_ACTIONS.map(()=>"?").join(",")+") AND created_at>=? AND created_at<?"+(staffId?" AND actor_staff_id=?":"")+" ORDER BY created_at DESC LIMIT ? OFFSET ?")
   .bind(...[tenant,...OWNER_ACTIONS,from,to,...(staffId?[staffId]:[]),limit,offset]).all<any>(),
  c.env.DB.prepare("SELECT v.product_id,v.version,v.snapshot,v.change,v.changed_by_staff_id,v.changed_by_name,v.created_at,p.name FROM product_versions v JOIN products p ON p.id=v.product_id WHERE v.tenant_id=? AND v.version>1 AND datetime(v.created_at)>=datetime(?) AND datetime(v.created_at)<datetime(?) ORDER BY v.created_at DESC LIMIT 200")
   .bind(tenant,from,to).all<any>(),
 ]);
 const names = new Map((staffRows.results||[]).map((x:any)=>[x.id,x.full_name||x.username]));
 const cancelled = cancelledRows.results||[], gone = goneRows.results||[], comps = compRows.results||[], discounts = discountRows.results||[];
 const cancelledIds = cancelled.map((x:any)=>x.id), compIds = [...new Set(comps.map((x:any)=>x.order_id))];
 const fetchActors = async (action:string, ids:string[]) => {
  if(!ids.length)return new Map<string,any>();
  const placeholders=ids.map(()=>"?").join(",");
  const rows=await c.env.DB.prepare("SELECT entity_id,actor_staff_id,actor_name FROM audit_logs WHERE tenant_id=? AND action=? AND entity_id IN ("+placeholders+") ORDER BY created_at DESC")
   .bind(tenant,action,...ids).all<any>();
  const map=new Map<string,any>(); for(const row of rows.results||[])if(!map.has(row.entity_id))map.set(row.entity_id,row);
  return map;
 };
 const [cancelActors,compActors]=await Promise.all([fetchActors("order.cancel",cancelledIds),fetchActors("order.comp",compIds)]);
 const cancelledBills=cancelled.map((x:any)=>{const actor=cancelActors.get(x.id);return {id:x.id,bill:x.invoice_no||x.code,total:money(x.total_amount),reason:x.cancel_reason,by:actor?.actor_name||null,by_staff_id:actor?.actor_staff_id||null,table_id:x.table_id,created_at:iso(x.created_at),cancelled_at:iso(x.updated_at)};});
 const items=gone.map((x:any)=>({order_id:x.order_id,bill:x.code,bill_status:x.status,name:x.name,variant:x.variant_name,quantity:Number(x.quantity),value:money(Number(x.unit_price||0)*Number(x.quantity||0)),after_kitchen:x.kitchen_status==="void",reason:x.void_reason,by:names.get(x.voided_by)||null,by_staff_id:x.voided_by||null,at:iso(x.status_at)}));
 const onTheHouse=comps.map((x:any)=>{const actor=compActors.get(x.order_id);return {order_id:x.order_id,bill:x.code,name:x.name,quantity:Number(x.quantity),value:money(x.comp_value),reason:x.comp_reason,by:actor?.actor_name||null,by_staff_id:actor?.actor_staff_id||null};});
 const discountItems=discounts.map((x:any)=>({order_id:x.id,bill:x.invoice_no||x.code,total:money(x.total_amount),discount:money(Number(x.discount_amount||0)-Number(x.offer_discount||0)),by:names.get(x.settled_by)||null,by_staff_id:x.settled_by||null}));
 const menuChanges=(versionRows.results||[]).map((x:any)=>({product_id:x.product_id,name:x.name,version:Number(x.version),change:x.change,changed_by:x.changed_by_name,changed_by_staff_id:x.changed_by_staff_id||null,created_at:iso(x.created_at),snapshot:parse(x.snapshot,{})}));
 const filterByStaff=(rows:any[],key="by_staff_id")=>staffId?rows.filter(x=>x[key]===staffId):rows;
 const selectedCancelled=filterByStaff(cancelledBills),selectedItems=filterByStaff(items),selectedComps=filterByStaff(onTheHouse),selectedDiscounts=filterByStaff(discountItems);
 const totals={
  cancelled_bills:selectedCancelled.length,cancelled_bills_value:money(selectedCancelled.reduce((s:number,x:any)=>s+x.total,0)),
  items_cancelled:selectedItems.filter((x:any)=>x.after_kitchen).reduce((s:number,x:any)=>s+x.quantity,0),
  items_cancelled_value:money(selectedItems.filter((x:any)=>x.after_kitchen).reduce((s:number,x:any)=>s+x.value,0)),
  items_removed:selectedItems.filter((x:any)=>!x.after_kitchen).reduce((s:number,x:any)=>s+x.quantity,0),
  items_removed_value:money(selectedItems.filter((x:any)=>!x.after_kitchen).reduce((s:number,x:any)=>s+x.value,0)),
  on_the_house:selectedComps.length,on_the_house_value:money(selectedComps.reduce((s:number,x:any)=>s+x.value,0)),
  discounted_bills:selectedDiscounts.length,discount_value:money(selectedDiscounts.reduce((s:number,x:any)=>s+x.discount,0)),
  menu_changes:staffId?menuChanges.filter((x:any)=>x.changed_by_staff_id===staffId).length:menuChanges.length
 };
 const byStaff=new Map<string,any>();
 const add=(id:string|null,key:string,count:number,value:number)=>{
  const k=id||"__system",row=byStaff.get(k)||{staff_id:id,name:id?(names.get(id)||"Unknown"):"Unknown / system",cancelled_bills:0,cancelled_bills_value:0,items_cancelled:0,items_cancelled_value:0,items_removed:0,items_removed_value:0,discounts:0,discount_value:0};
  row[key]+=count;const valueKey=key+"_value";if(valueKey in row)row[valueKey]=money(row[valueKey]+value);
  byStaff.set(k,row);
 };
 for(const x of selectedCancelled){const actor=cancelActors.get(x.id);add(actor?.actor_staff_id||null,"cancelled_bills",1,x.total);}
 for(const x of selectedItems)add(x.by_staff_id,"items_"+(x.after_kitchen?"cancelled":"removed"),x.quantity,x.value);
 for(const x of selectedDiscounts)add(x.by_staff_id,"discounts",1,x.discount);
 const events=(eventRows.results||[]).map(eventItem);
 return c.json({
  from,to,totals,events_total:Number(eventCount?.total||0),
  by_staff:[...byStaff.values()].sort((a:any,b:any)=>(b.cancelled_bills_value+b.items_cancelled_value+b.items_removed_value)-(a.cancelled_bills_value+a.items_cancelled_value+a.items_removed_value)),
  cancelled_bills:selectedCancelled,items:selectedItems,on_the_house:selectedComps,discounts:selectedDiscounts,
  menu_changes:staffId?menuChanges.filter((x:any)=>x.changed_by_staff_id===staffId):menuChanges,events
 });
});
export default r;
