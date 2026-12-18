import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";
import orderRoutes from "./orders";

const router = new Hono<BusinessAuthEnv>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
router.use("*", requireBusinessAuth);

function authHeaders(c: any) {
  const headers = new Headers(c.req.raw.headers);
  headers.set("Content-Type", "application/json");
  return headers;
}

async function forward(c: any, path: string, method: string, body?: unknown) {
  return orderRoutes.request(path, {
    method,
    headers: authHeaders(c),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, c.env);
}

async function orderPayload(c: any, id: string) {
  const response = await forward(c, `/orders/${id}`, "GET");
  const body = await response.json().catch(() => null) as any;
  if (!response.ok || !body?.order) return { response, body: null };
  return { response, body: { ...body.order, items: body.items || [], payments: body.payments || [], kots: body.kots || [], tax_breakup: body.order.tax_breakup || [] } };
}

async function recalculate(c: any, orderId: string, tenantId: string) {
  const totals = await c.env.DB.prepare(`
    SELECT COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(tax_amount),0) AS tax
    FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed')
  `).bind(orderId).first<{subtotal:number;tax:number}>();
  if (!totals) throw new Error("Could not recalculate order totals");
  const current = await c.env.DB.prepare("SELECT discount_amount,offer_discount FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId, tenantId).first<{discount_amount:number;offer_discount:number}>();
  if (!current) throw new Error("Order not found");
  const discount = Math.min(Number(totals.subtotal), Number(current.discount_amount || 0));
  const total = money(Number(totals.subtotal) - discount + Number(totals.tax));
  await c.env.DB.prepare("UPDATE orders SET subtotal=?,discount_amount=?,tax_amount=?,total_amount=?,updated_at=? WHERE id=? AND tenant_id=?")
    .bind(money(Number(totals.subtotal)), discount, money(Number(totals.tax)), total, new Date().toISOString(), orderId, tenantId).run();
}

router.post("/orders/:id/items", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const staffId = c.get("businessPrincipal").staffId;
  const orderId = c.req.param("id");
  if (!UUID.test(orderId)) return c.json({ success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"} },400);
  const body = await c.req.json<any>().catch(() => null);
  if (!body || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 200 ||
      (body.send_to_kitchen !== undefined && typeof body.send_to_kitchen !== "boolean")) {
    return c.json({ success:false,error:{code:"VALIDATION_ERROR",message:"A list of order items is required"} },400);
  }
  const order = await c.env.DB.prepare("SELECT id,status,channel FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId,tenantId).first<{id:string;status:string;channel:string}>();
  if (!order) return c.json({ success:false,error:{code:"NOT_FOUND",message:"Order not found"} },404);
  if (!["pending","open"].includes(order.status)) return c.json({ success:false,error:{code:"ORDER_CLOSED",message:"This order is already closed"} },409);

  const rows: Array<{productId:string;variantId:string|null;name:string;variantName:string|null;quantity:number;price:number;notes:string|null;kitchen:boolean}> = [];
  for (const item of body.items) {
    if (!item || typeof item.product_id !== "string" || !UUID.test(item.product_id) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000 ||
        (item.variant_id != null && (typeof item.variant_id !== "string" || !UUID.test(item.variant_id))) ||
        (item.notes != null && (typeof item.notes !== "string" || item.notes.length > 300))) {
      return c.json({ success:false,error:{code:"VALIDATION_ERROR",message:"Invalid product, variant, quantity or note"} },400);
    }
    const product = await c.env.DB.prepare("SELECT id,name,base_price,print_to_kitchen,is_active FROM products WHERE id=? AND tenant_id=?")
      .bind(item.product_id,tenantId).first<{id:string;name:string;base_price:number;print_to_kitchen:number;is_active:number}>();
    if (!product || product.is_active !== 1) return c.json({ success:false,error:{code:"NOT_FOUND",message:"An active product was not found in this business"} },404);
    let variantId: string|null = null, variantName: string|null = null, price = Number(product.base_price);
    if (item.variant_id) {
      const variant = await c.env.DB.prepare("SELECT id,variant_name,price_modifier FROM product_variants WHERE id=? AND product_id=? AND is_active=1")
        .bind(item.variant_id,product.id).first<{id:string;variant_name:string;price_modifier:number}>();
      if (!variant) return c.json({ success:false,error:{code:"NOT_FOUND",message:"Product option not found"} },404);
      variantId=variant.id; variantName=variant.variant_name; price += Number(variant.price_modifier);
    }
    rows.push({productId:product.id,variantId,name:product.name,variantName,quantity:item.quantity,price,notes:item.notes ?? null,kitchen:product.print_to_kitchen===1});
  }

  const sendKitchen = body.send_to_kitchen !== false;
  const kitchenRows = rows.filter(row => sendKitchen && row.kitchen);
  const kotId = kitchenRows.length ? crypto.randomUUID() : null;
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (kotId) statements.push(c.env.DB.prepare("INSERT INTO kots (id,tenant_id,order_id,status,created_at) VALUES (?,?,?,'pending',?)")
    .bind(kotId,tenantId,orderId,now));
  for (const row of rows) {
    const subtotal = money(row.price * row.quantity);
    statements.push(c.env.DB.prepare(`INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status)
      VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?)`).bind(
      crypto.randomUUID(),orderId,row.productId,row.variantId,row.kitchen && sendKitchen ? kotId : null,
      row.name,row.variantName,row.quantity,row.price,subtotal,row.notes,row.kitchen && sendKitchen ? "pending" : null,
    ));
  }
  const results = await c.env.DB.batch(statements);
  if (results.some(result => !result.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not add order items"}},503);
  await recalculate(c,orderId,tenantId);
  const result = await orderPayload(c,orderId);
  if (!result.response.ok) return new Response(JSON.stringify({success:false,error:{code:"ORDER_RELOAD_FAILED",message:"Items were added but the order could not be reloaded"}}),{status:503,headers:{"Content-Type":"application/json"}});
  return c.json(result.body);
});

router.delete("/orders/:id/items/:itemId", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const principal = c.get("businessPrincipal");
  const orderId = c.req.param("id"), itemId = c.req.param("itemId");
  if (!UUID.test(orderId) || !UUID.test(itemId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order or item id"}},400);
  const order = await c.env.DB.prepare("SELECT id,status FROM orders WHERE id=? AND tenant_id=?").bind(orderId,tenantId).first<{id:string;status:string}>();
  if (!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if (!["pending","open"].includes(order.status)) return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This order is already closed"}},409);
  const item = await c.env.DB.prepare("SELECT id,kot_id,quantity,name,unit_price FROM order_items WHERE id=? AND order_id=?")
    .bind(itemId,orderId).first<{id:string;kot_id:string|null;quantity:number;name:string;unit_price:number}>();
  if (!item) return c.json({success:false,error:{code:"NOT_FOUND",message:"Item not found on this order"}},404);
  if (item.kot_id && principal.role !== "owner") {
    const role = await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=?").bind(tenantId,principal.role).first<{permissions:string}>();
    let permissions: string[] = [];
    try { permissions = role ? JSON.parse(role.permissions) : []; } catch { return c.json({success:false,error:{code:"AUTH_UNAVAILABLE",message:"Permission data is invalid"}},503); }
    if (!permissions.includes("orders.void_item")) return c.json({success:false,error:{code:"FORBIDDEN",message:"Item already sent to kitchen. Ask a manager to void it."}},403);
  }
  const now = new Date().toISOString();
  const state = item.kot_id ? "void" : "removed";
  const reason = item.kot_id ? "Cancelled" : "Removed before sending to the kitchen";
  await c.env.DB.prepare("UPDATE order_items SET kitchen_status=?,void_reason=COALESCE(void_reason,?),voided_by=?,status_at=?,subtotal=0,tax_amount=0 WHERE id=? AND order_id=?")
    .bind(state,reason,principal.staffId,now,itemId,orderId).run();
  await recalculate(c,orderId,tenantId);
  const result = await orderPayload(c,orderId);
  if (!result.response.ok) return new Response(JSON.stringify({success:false,error:{code:"ORDER_RELOAD_FAILED",message:"Item was removed but the order could not be reloaded"}}),{status:503,headers:{"Content-Type":"application/json"}});
  return c.json(result.body);
});

router.post("/orders/:id/pay", requireBusinessPermission("orders.pay"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const principal = c.get("businessPrincipal");
  const orderId = c.req.param("id");
  if (!UUID.test(orderId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"}},400);
  const body = await c.req.json<any>().catch(() => null);
  if (!body || !Array.isArray(body.payments) || body.payments.length < 1 || body.payments.length > 10) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"At least one payment is required"}},400);
  }
  const order = await c.env.DB.prepare("SELECT id,total_amount,subtotal,tax_amount,status,discount_amount,offer_discount,customer_id,loyalty_points_redeemed FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId,tenantId).first<any>();
  if (!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if (["completed","cancelled","merged"].includes(order.status)) return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This bill is already closed"}},409);

  const existing = await c.env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE order_id=?").bind(orderId).first<{paid:number}>();
  const paidAlready = Number(existing?.paid || 0);
  if (body.discount || body.redeem_points !== undefined) {
    if (paidAlready > 0) return c.json({success:false,error:{code:"DISCOUNT_AFTER_PAYMENT",message:"Discounts must be applied before the first payment"}},409);
    const settings = await c.env.DB.prepare("SELECT loyalty_enabled,loyalty_point_value FROM business_settings WHERE tenant_id=?").bind(tenantId).first<any>();
    let manualDiscount = 0;
    if (body.discount !== undefined && body.discount !== null) {
      if (!["flat","percent"].includes(body.discount.type) || typeof body.discount.value !== "number" || !Number.isFinite(body.discount.value) ||
          body.discount.value < 0 || (body.discount.type === "percent" && body.discount.value > 100)) {
        return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid discount"}},400);
      }
      manualDiscount = body.discount.type === "percent" ? Number(order.subtotal) * body.discount.value / 100 : body.discount.value;
    } else {
      manualDiscount = Math.max(0,Number(order.discount_amount || 0)-Number(order.offer_discount || 0));
    }
    let points = body.redeem_points === undefined ? Number(order.loyalty_points_redeemed || 0) : body.redeem_points;
    if (!Number.isInteger(points) || points < 0 || points > 1_000_000) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid loyalty points"}},400);
    let pointsValue = 0;
    if (points) {
      if (!settings?.loyalty_enabled || !order.customer_id) return c.json({success:false,error:{code:"LOYALTY_UNAVAILABLE",message:"Add a customer and enable loyalty before redeeming points"}},400);
      const customer = await c.env.DB.prepare("SELECT points FROM customers WHERE id=? AND tenant_id=?").bind(order.customer_id,tenantId).first<{points:number}>();
      if (!customer || Number(customer.points) < points) return c.json({success:false,error:{code:"INSUFFICIENT_POINTS",message:"Customer does not have enough points"}},400);
      pointsValue = points * Number(settings.loyalty_point_value || 0);
    }
    const totalDiscount = Number(order.offer_discount || 0) + manualDiscount + pointsValue;
    if (manualDiscount < 0 || totalDiscount > Number(order.subtotal)) return c.json({success:false,error:{code:"INVALID_DISCOUNT",message:"Discount cannot exceed the subtotal"}},400);
    const total = money(Number(order.subtotal)-totalDiscount+Number(order.tax_amount || 0));
    await c.env.DB.prepare("UPDATE orders SET discount_amount=?,total_amount=?,loyalty_points_redeemed=?,updated_at=? WHERE id=? AND tenant_id=? AND COALESCE((SELECT SUM(amount) FROM payments WHERE order_id=?) ,0)=0")
      .bind(totalDiscount,total,points,new Date().toISOString(),orderId,tenantId,orderId).run();
  }

  const fresh = await c.env.DB.prepare("SELECT total_amount,status FROM orders WHERE id=? AND tenant_id=?").bind(orderId,tenantId).first<{total_amount:number;status:string}>();
  if (!fresh) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  const incoming = body.payments.reduce((sum:number,p:any)=>sum+(typeof p.amount==="number"&&Number.isFinite(p.amount)&&p.amount>0?p.amount:NaN),0);
  if (!Number.isFinite(incoming)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid payment amount"}},400);
  const due = Math.max(0,Number(fresh.total_amount)-paidAlready);
  const cashMethods = new Set(["CASH","cash"]);
  const cashTotal = body.payments.filter((p:any)=>cashMethods.has(p.method)).reduce((sum:number,p:any)=>sum+Number(p.amount),0);
  const change = Math.max(0,incoming-due);
  if (change > cashTotal) return c.json({success:false,error:{code:"PAYMENT_EXCEEDS_BALANCE",message:"Only cash payments can include change"}},400);
  const mapped = body.payments.map((p:any)=> {
    const methods: Record<string,string> = {CASH:"cash",cash:"cash",CARD:"card",card:"card",WALLET:"mobile",wallet:"mobile",AGGREGATOR:"bank_transfer",aggregator:"bank_transfer",CREDIT:"other",credit:"other",OTHER:"other",other:"other"};
    return {method:methods[p.method],amount:Number(p.amount),reference:p.reference ?? null};
  });
  if (mapped.some(p=>!p.method || !Number.isFinite(p.amount) || p.amount<=0 || (p.reference!==null && (typeof p.reference!=="string" || p.reference.length>120)))) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid payment method, amount or reference"}},400);
  }
  let changeLeft = change;
  for (let index=mapped.length-1;index>=0 && changeLeft>0;index--) {
    if (mapped[index].method!=="cash") continue;
    const deduction = Math.min(mapped[index].amount,changeLeft);
    mapped[index].amount = money(mapped[index].amount-deduction);
    changeLeft = money(changeLeft-deduction);
  }
  const nonZero = mapped.filter(p=>p.amount>0);
  if (fresh.status === "placed") {
    const accepted = await forward(c,`/orders/${orderId}/accept`,"POST",{});
    if (!accepted.ok) return new Response(accepted.body,{status:accepted.status,headers:accepted.headers});
  }
  for (const payment of nonZero) {
    const response = await forward(c,`/orders/${orderId}/payments`,"POST",payment);
    if (!response.ok) return new Response(response.body,{status:response.status,headers:response.headers});
  }
  const result = await orderPayload(c,orderId);
  if (!result.response.ok) return new Response(result.response.body,{status:result.response.status,headers:result.response.headers});
  return c.json({...result.body,change});
});

export default router;
