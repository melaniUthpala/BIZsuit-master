import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";
import orderRoutes from "./orders";
import offersCompatRoutes from "./offers-compat";

const router = new Hono<BusinessAuthEnv>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** The Worker stores extended item amounts in order_items.subtotal; mobile OrderItem expects line_total. */
export function serializeOrderItem<T extends Record<string, unknown>>(item: T) {
  const storedTotal = item.subtotal ?? item.line_total ?? 0;
  const lineTotal = Number(storedTotal);
  return { ...item, line_total: Number.isFinite(lineTotal) ? money(lineTotal) : 0 };
}

/** Server-side guard for counter-entered delivery orders; aggregator imports carry their own customer contract. */
export function validateDeliveryInput(input: Record<string, unknown>): string | null {
  if (String(input.order_type || "TAKEAWAY").toUpperCase() !== "DELIVERY") return null;
  const channel = typeof input.channel === "string" ? input.channel.toUpperCase() : "POS";
  if (["SWIGGY", "ZOMATO", "ONDC", "MAGICPIN", "OTHER"].includes(channel)) return null;
  const name = typeof input.customer_name === "string" ? input.customer_name.trim() : "";
  const phone = typeof input.customer_phone === "string" ? input.customer_phone.replace(/\\s/g, "") : "";
  const address = typeof input.delivery_address === "string" ? input.delivery_address.trim() : "";
  if (!name || !phone) return "Add the customer name and phone for delivery";
  if (!/^\\+?[0-9]{6,16}$/.test(phone)) return "Enter a valid delivery customer phone number";
  if (!address) return "Add the delivery address";
  return null;
}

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
  return { response, body: { ...body.order, items: Array.isArray(body.items) ? body.items.map((item: Record<string, unknown>) => serializeOrderItem(item)) : [], payments: body.payments || [], kots: body.kots || [], tax_breakup: body.order.tax_breakup || [] } };
}

async function recalculate(c: any, orderId: string, tenantId: string) {
  const totals = await c.env.DB.prepare(`
    SELECT COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(tax_amount),0) AS tax
    FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed')
  `).bind(orderId).first();
  if (!totals) throw new Error("Could not recalculate order totals");
  const current = await c.env.DB.prepare("SELECT discount_amount FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId, tenantId).first();
  if (!current) throw new Error("Order not found");
  const discount = Math.min(Number(totals.subtotal), Number(current.discount_amount || 0));
  const total = money(Number(totals.subtotal) - discount + Number(totals.tax));
  await c.env.DB.prepare("UPDATE orders SET subtotal=?,discount_amount=?,tax_amount=?,total_amount=?,updated_at=? WHERE id=? AND tenant_id=?")
    .bind(money(Number(totals.subtotal)), discount, money(Number(totals.tax)), total, new Date().toISOString(), orderId, tenantId).run();
}

router.get("/orders", requireBusinessAuth, requireBusinessPermission("orders.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const q = (c.req.query("q") || "").trim().slice(0, 80);
  const status = c.req.query("status") || "";
  const channel = c.req.query("channel") || "";
  const tableId = c.req.query("table_id") || "";
  const from = c.req.query("date_from") || "";
  const to = c.req.query("date_to") || "";
  const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") || 50)));
  const offset = Math.max(0, Number(c.req.query("offset") || 0));
  if (!Number.isInteger(limit) || !Number.isInteger(offset) || offset < 0 ||
      (tableId && !UUID.test(tableId)) || (from && !Number.isFinite(Date.parse(from))) || (to && !Number.isFinite(Date.parse(to)))) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order filters"}},400);
  }
  const where = ["o.tenant_id=?"];
  const values: unknown[] = [tenantId];
  if (status) { where.push("o.status=?"); values.push(status); }
  if (channel) { where.push("o.channel=?"); values.push(channel.toUpperCase()); }
  if (tableId) { where.push("o.table_id=?"); values.push(tableId); }
  if (from) { where.push("o.created_at>=?"); values.push(new Date(from).toISOString()); }
  if (to) { where.push("o.created_at<=?"); values.push(new Date(to).toISOString()); }
  if (q) { where.push("(o.code LIKE ? OR o.invoice_no LIKE ? OR o.customer_name LIKE ?)"); values.push(`%${q}%`,`%${q}%`,`%${q}%`); }
  const clause = where.join(" AND ");
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM orders o WHERE ${clause}`).bind(...values).first<{total:number}>();
  const rows = await c.env.DB.prepare(`
    SELECT o.*, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.order_id=o.id),0) AS paid_amount,
      MAX(0,o.total_amount-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.order_id=o.id),0)) AS balance_due,
      (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id=o.id AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed')) AS item_count
    FROM orders o WHERE ${clause} ORDER BY o.created_at DESC LIMIT ? OFFSET ?
  `).bind(...values,limit,offset).all<any>();
  if (!count || !rows.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load orders"}},503);
  return c.json({items:rows.results,total:Number(count.total)});
});

router.get("/orders/:id", requireBusinessAuth, requireBusinessPermission("orders.view"), async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"}},400);
  const result = await orderPayload(c,id);
  if (!result.response.ok) return new Response(JSON.stringify({success:false,error:{code:"NOT_FOUND",message:"Order not found"}}),{status:404,headers:{"Content-Type":"application/json"}});
  const paid = (result.body.payments || []).reduce((sum:number,p:any)=>sum+Number(p.amount||0),0);
  return c.json({...result.body,paid_amount:money(paid),balance_due:money(Math.max(0,Number(result.body.total_amount||0)-paid))});
});

router.post("/orders", requireBusinessAuth, requireBusinessPermission("orders.create"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const input = await c.req.json<any>().catch(() => null);
  if (!input || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 100) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"At least one order item is required"}},400);
  }
  if (input.discount != null && (!["flat","percent"].includes(input.discount.type) || typeof input.discount.value!=="number" ||
      !Number.isFinite(input.discount.value) || input.discount.value<0 || (input.discount.type==="percent" && input.discount.value>100))) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid discount"}},400);
  }
  if (input.redeem_points !== undefined && (!Number.isInteger(input.redeem_points) || input.redeem_points<0 || input.redeem_points>1_000_000)) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid loyalty points"}},400);
  }
  if (input.payments !== undefined && (!Array.isArray(input.payments) || input.payments.length>10 ||
      input.payments.some((p:any)=>!p || !["CASH","CARD","WALLET","AGGREGATOR","CREDIT","OTHER","cash","card","wallet","aggregator","credit","other"].includes(p.method) ||
      typeof p.amount!=="number" || !Number.isFinite(p.amount) || p.amount<=0))) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid payment list"}},400);
  }
  if (input.offer_id != null && (typeof input.offer_id!=="string" || !UUID.test(input.offer_id))) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer id"}},400);
  if (input.offer_code != null && (typeof input.offer_code!=="string" || input.offer_code.length>32)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer code"}},400);
  let projectedSubtotal=0;
  for (const line of input.items) {
    if (!line || typeof line.product_id!=="string" || !UUID.test(line.product_id) || !Number.isSafeInteger(line.quantity) || line.quantity<1 || line.quantity>10000) {
      return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order item"}},400);
    }
    const product=await c.env.DB.prepare("SELECT id,base_price,is_active FROM products WHERE id=? AND tenant_id=?").bind(line.product_id,tenantId).first<any>();
    if (!product || product.is_active!==1) return c.json({success:false,error:{code:"NOT_FOUND",message:"An active product was not found in this business"}},404);
    let price=Number(product.base_price);
    if (line.variant_id != null) {
      if (typeof line.variant_id!=="string" || !UUID.test(line.variant_id)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid product option"}},400);
      const variant=await c.env.DB.prepare("SELECT price_modifier FROM product_variants WHERE id=? AND product_id=? AND is_active=1").bind(line.variant_id,product.id).first<any>();
      if (!variant) return c.json({success:false,error:{code:"NOT_FOUND",message:"Product option not found"}},404);
      price+=Number(variant.price_modifier);
    }
    projectedSubtotal+=price*Number(line.quantity);
  }
  if (input.discount?.type==="flat" && input.discount.value>projectedSubtotal) return c.json({success:false,error:{code:"INVALID_DISCOUNT",message:"Discount cannot exceed subtotal"}},400);
  const deliveryError = validateDeliveryInput(input);
  if (deliveryError) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:deliveryError}},400);
  const typeMap: Record<string,string> = {DINE_IN:"dine_in",TAKEAWAY:"takeaway",DELIVERY:"delivery",RETAIL_WALKIN:"pickup"};
  const type = typeMap[String(input.order_type || "TAKEAWAY").toUpperCase()];
  if (!type) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order type"}},400);
  const location = await c.env.DB.prepare("SELECT id FROM locations WHERE tenant_id=? ORDER BY created_at,id LIMIT 1")
    .bind(tenantId).first<{id:string}>();
  if (!location) return c.json({success:false,error:{code:"LOCATION_NOT_FOUND",message:"Business location is not configured"}},503);

  let customerId = input.customer_id ?? null;
  if (!customerId && typeof input.customer_phone === "string" && input.customer_phone.trim()) {
    const phone = input.customer_phone.replace(/\s/g,"").slice(0,20);
    const existing = await c.env.DB.prepare("SELECT id FROM customers WHERE tenant_id=? AND phone=? LIMIT 1").bind(tenantId,phone).first<{id:string}>();
    if (existing) customerId = existing.id;
    else {
      customerId = crypto.randomUUID();
      await c.env.DB.prepare("INSERT INTO customers (id,tenant_id,name,phone,points) VALUES (?,?,?,?,0)")
        .bind(customerId,tenantId,(typeof input.customer_name==="string"&&input.customer_name.trim()?input.customer_name.trim():"Guest").slice(0,100),phone).run();
    }
  }
  const created = await forward(c,"/orders","POST",{
    location_id:location.id,
    type,
    table_id:input.table_id ?? null,
    customer_id:customerId,
    notes:input.notes ?? null,
    items:input.items,
    discount_amount:0,
  });
  const createdBody = await created.json().catch(()=>null) as any;
  if (!created.ok || !createdBody?.order?.id) return new Response(JSON.stringify(createdBody || {success:false,error:{code:"ORDER_CREATE_FAILED",message:"Could not create order"}}),{status:created.status,headers:{"Content-Type":"application/json"}});
  const id = createdBody.order.id;
  const extra: string[] = [];
  const extraValues: unknown[] = [];
  if (typeof input.channel === "string" && /^[A-Z_]{2,20}$/i.test(input.channel)) { extra.push("channel=?"); extraValues.push(input.channel.toUpperCase()); }
  if (input.brand_id === null || typeof input.brand_id === "string") { extra.push("brand_id=?"); extraValues.push(input.brand_id ?? null); }
  if (input.external_order_id === null || typeof input.external_order_id === "string") { extra.push("external_order_id=?"); extraValues.push(input.external_order_id ?? null); }
  if (typeof input.delivery_address === "string") { extra.push("delivery_address=?"); extraValues.push(input.delivery_address.slice(0,500)); }
  if (typeof input.customer_name === "string") { extra.push("customer_name=?"); extraValues.push(input.customer_name.slice(0,100)); }
  if (typeof input.customer_phone === "string") { extra.push("customer_phone=?"); extraValues.push(input.customer_phone.slice(0,20)); }
  if (extra.length) await c.env.DB.prepare(`UPDATE orders SET ${extra.join(",")},updated_at=? WHERE id=? AND tenant_id=?`)
    .bind(...extraValues,new Date().toISOString(),id,tenantId).run();

  const payments = Array.isArray(input.payments) ? input.payments : [];
  if (payments.length) {
    const paid = await router.request(`/orders/${id}/pay`,{method:"POST",headers:authHeaders(c),body:JSON.stringify({
      payments, discount:input.discount ?? null, redeem_points:input.redeem_points ?? undefined, offer_id:input.offer_id ?? undefined, offer_code:input.offer_code ?? undefined,
    })},c.env);
    if (!paid.ok) return new Response(paid.body,{status:paid.status,headers:paid.headers});
  } else {
    let offerId=input.offer_id ?? null;
    let offerCode=input.offer_code ?? null;
    if (!offerId && !offerCode && input.auto_offers !== false) {
      const candidatesResponse=await offersCompatRoutes.request(`/orders/${id}/offers`,{headers:authHeaders(c)},c.env);
      if(candidatesResponse.ok) {
        const candidates=await candidatesResponse.json().catch(()=>[]) as any[];
        const best=candidates.filter((item:any)=>item.eligible&&item.auto_apply).sort((a:any,b:any)=>Number(b.discount||0)-Number(a.discount||0))[0];
        if(best)offerId=best.offer_id;
      }
    }
    if (offerId || offerCode) {
      const applied = await offersCompatRoutes.request(`/orders/${id}/offer`,{method:"POST",headers:authHeaders(c),
        body:JSON.stringify({offer_id:offerId,offer_code:offerCode})},c.env);
      if (!applied.ok) return new Response(applied.body,{status:applied.status,headers:applied.headers});
    }
    if (input.discount || Number(input.redeem_points||0)>0) {
      const totals = await c.env.DB.prepare("SELECT subtotal,tax_amount,offer_discount,customer_id FROM orders WHERE id=? AND tenant_id=?").bind(id,tenantId).first<any>();
      const settings = await c.env.DB.prepare("SELECT loyalty_enabled,loyalty_point_value FROM business_settings WHERE tenant_id=?").bind(tenantId).first<any>();
      const discount = input.discount ? (input.discount.type==="percent" ? Number(totals.subtotal)*input.discount.value/100 : input.discount.value) : 0;
      const points = Number(input.redeem_points||0);
      let pointsValue=0;
      if(points) {
        if(!settings?.loyalty_enabled||!totals.customer_id)return c.json({success:false,error:{code:"LOYALTY_UNAVAILABLE",message:"Add a customer and enable loyalty before redeeming points"}},400);
        const customer=await c.env.DB.prepare("SELECT points FROM customers WHERE id=? AND tenant_id=?").bind(totals.customer_id,tenantId).first<any>();
        if(!customer||Number(customer.points)<points)return c.json({success:false,error:{code:"INSUFFICIENT_POINTS",message:"Customer does not have enough points"}},400);
        pointsValue=points*Number(settings.loyalty_point_value||0);
      }
      const totalDiscount=Number(totals.offer_discount||0)+discount+pointsValue;
      if(totalDiscount>Number(totals.subtotal))return c.json({success:false,error:{code:"INVALID_DISCOUNT",message:"Discount cannot exceed subtotal"}},400);
      await c.env.DB.prepare("UPDATE orders SET discount_amount=?,total_amount=?,loyalty_points_redeemed=?,updated_at=? WHERE id=? AND tenant_id=?")
        .bind(totalDiscount,money(Number(totals.subtotal)-totalDiscount+Number(totals.tax_amount||0)),points,new Date().toISOString(),id,tenantId).run();
    }
  }
  const result = await orderPayload(c,id);
  if (!result.response.ok) return new Response(result.response.body,{status:result.response.status,headers:result.response.headers});
  const paidAmount=(result.body.payments||[]).reduce((sum:number,p:any)=>sum+Number(p.amount||0),0);
  return c.json({...result.body,paid_amount:money(paidAmount),balance_due:money(Math.max(0,Number(result.body.total_amount||0)-paidAmount)),created:true},201);
});

router.post("/orders/:id/items", requireBusinessAuth, requireBusinessPermission("orders.create"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const orderId = c.req.param("id");
  if (!UUID.test(orderId)) return c.json({ success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"} },400);
  const body = await c.req.json<any>().catch(() => null);
  if (!body || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 200 ||
      (body.send_to_kitchen !== undefined && typeof body.send_to_kitchen !== "boolean")) {
    return c.json({ success:false,error:{code:"VALIDATION_ERROR",message:"A list of order items is required"} },400);
  }
  const order = await c.env.DB.prepare("SELECT id,status FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId,tenantId).first<{id:string;status:string}>();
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
      if (!variant) return c.json({success:false,error:{code:"NOT_FOUND",message:"Product option not found"}},404);
      variantId=variant.id; variantName=variant.variant_name; price += Number(variant.price_modifier);
    }
    rows.push({productId:product.id,variantId,name:product.name,variantName,quantity:item.quantity,price,notes:item.notes ?? null,kitchen:product.print_to_kitchen===1});
  }
  const kitchenRows = rows.filter(row => body.send_to_kitchen !== false && row.kitchen);
  const kotId = kitchenRows.length ? crypto.randomUUID() : null;
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (kotId) statements.push(c.env.DB.prepare("INSERT INTO kots (id,tenant_id,order_id,status,created_at) VALUES (?,?,?,'pending',?)").bind(kotId,tenantId,orderId,now));
  for (const row of rows) {
    const subtotal = money(row.price * row.quantity);
    statements.push(c.env.DB.prepare(`INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status)
      VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?)`).bind(crypto.randomUUID(),orderId,row.productId,row.variantId,row.kitchen && body.send_to_kitchen !== false ? kotId : null,
      row.name,row.variantName,row.quantity,row.price,subtotal,row.notes,row.kitchen && body.send_to_kitchen !== false ? "pending" : null));
  }
  const results = await c.env.DB.batch(statements);
  if (results.some(result => !result.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not add order items"}},503);
  await recalculate(c,orderId,tenantId);
  const result = await orderPayload(c,orderId);
  if (!result.response.ok) return new Response(JSON.stringify({success:false,error:{code:"ORDER_RELOAD_FAILED",message:"Items were added but the order could not be reloaded"}}),{status:503,headers:{"Content-Type":"application/json"}});
  return c.json(result.body);
});

router.delete("/orders/:id/items/:itemId", requireBusinessAuth, requireBusinessPermission("orders.create"), async (c) => {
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

router.post("/orders/:id/pay", requireBusinessAuth, requireBusinessPermission("orders.pay"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const orderId = c.req.param("id");
  if (!UUID.test(orderId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"}},400);
  const body = await c.req.json<any>().catch(() => null);
  if (!body || !Array.isArray(body.payments) || body.payments.length < 1 || body.payments.length > 10) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"At least one payment is required"}},400);
  }
  let order = await c.env.DB.prepare("SELECT id,total_amount,subtotal,tax_amount,status,discount_amount,offer_discount,customer_id,loyalty_points_redeemed FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId,tenantId).first<any>();
  if (!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if (["completed","cancelled","merged"].includes(order.status)) return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This bill is already closed"}},409);
  if (body.offer_id || body.offer_code || body.remove_offer === true) {
    const offerResponse = await offersCompatRoutes.request(`/orders/${orderId}/offer`, {
      method:"POST", headers:authHeaders(c),
      body:JSON.stringify({offer_id:body.offer_id ?? null,offer_code:body.offer_code ?? null,remove:body.remove_offer === true}),
    }, c.env);
    if (!offerResponse.ok) return new Response(offerResponse.body,{status:offerResponse.status,headers:offerResponse.headers});
    order = await c.env.DB.prepare("SELECT id,total_amount,subtotal,tax_amount,status,discount_amount,offer_discount,customer_id,loyalty_points_redeemed FROM orders WHERE id=? AND tenant_id=?")
      .bind(orderId,tenantId).first<any>();
    if (!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  }
  const existing = await c.env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE order_id=?").bind(orderId).first<{paid:number}>();
  const paidAlready = Number(existing?.paid || 0);
  if (body.discount || body.redeem_points !== undefined) {
    if (paidAlready > 0) return c.json({success:false,error:{code:"DISCOUNT_AFTER_PAYMENT",message:"Discounts must be applied before the first payment"}},409);
    const settings = await c.env.DB.prepare("SELECT loyalty_enabled,loyalty_point_value FROM business_settings WHERE tenant_id=?").bind(tenantId).first<any>();
    let manualDiscount = 0;
    if (body.discount !== undefined && body.discount !== null) {
      if (!["flat","percent"].includes(body.discount.type) || typeof body.discount.value !== "number" || !Number.isFinite(body.discount.value) ||
          body.discount.value < 0 || (body.discount.type === "percent" && body.discount.value > 100)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid discount"}},400);
      manualDiscount = body.discount.type === "percent" ? Number(order.subtotal) * body.discount.value / 100 : body.discount.value;
    } else manualDiscount = Math.max(0,Number(order.discount_amount || 0)-Number(order.offer_discount || 0));
    const points = body.redeem_points === undefined ? Number(order.loyalty_points_redeemed || 0) : body.redeem_points;
    if (!Number.isInteger(points) || points < 0 || points > 1_000_000) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid loyalty points"}},400);
    let pointsValue = 0;
    if (points) {
      if (!settings?.loyalty_enabled || !order.customer_id) return c.json({success:false,error:{code:"LOYALTY_UNAVAILABLE",message:"Add a customer and enable loyalty before redeeming points"}},400);
      const customer = await c.env.DB.prepare("SELECT points FROM customers WHERE id=? AND tenant_id=?").bind(order.customer_id,tenantId).first<{points:number}>();
      if (!customer || Number(customer.points) < points) return c.json({success:false,error:{code:"INSUFFICIENT_POINTS",message:"Customer does not have enough points"}},400);
      pointsValue = points * Number(settings.loyalty_point_value || 0);
    }
    const totalDiscount = Number(order.offer_discount || 0) + manualDiscount + pointsValue;
    if (manualDiscount < 0 || totalDiscount > Number(order.subtotal)) return c.json({success:false,error:{code:"INVALID_DISCOUNT",message:"Discount cannot exceed subtotal"}},400);
    await c.env.DB.prepare("UPDATE orders SET discount_amount=?,total_amount=?,loyalty_points_redeemed=?,updated_at=? WHERE id=? AND tenant_id=? AND COALESCE((SELECT SUM(amount) FROM payments WHERE order_id=?),0)=0")
      .bind(totalDiscount,money(Number(order.subtotal)-totalDiscount+Number(order.tax_amount || 0)),points,new Date().toISOString(),orderId,tenantId,orderId).run();
  }
  const fresh = await c.env.DB.prepare("SELECT total_amount,status FROM orders WHERE id=? AND tenant_id=?").bind(orderId,tenantId).first<{total_amount:number;status:string}>();
  if (!fresh) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  const due = Math.max(0,Number(fresh.total_amount)-paidAlready);
  const methods: Record<string,string> = {CASH:"cash",cash:"cash",CARD:"card",card:"card",WALLET:"mobile",wallet:"mobile",AGGREGATOR:"bank_transfer",aggregator:"bank_transfer",CREDIT:"other",credit:"other",OTHER:"other",other:"other"};
  const mapped: Array<{method:string;amount:number;reference:string|null}> = body.payments.map((p:any)=>({method:methods[p.method],amount:Number(p.amount),reference:p.reference ?? null}));
  if (mapped.some(p=>!p.method || !Number.isFinite(p.amount) || p.amount<=0 || (p.reference!==null && (typeof p.reference!=="string" || p.reference.length>120)))) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid payment method, amount or reference"}},400);
  const nonCash=mapped.filter(p=>p.method!=="cash"), cash=mapped.filter(p=>p.method==="cash");
  const nonCashTotal=nonCash.reduce((sum,p)=>sum+p.amount,0), cashTotal=cash.reduce((sum,p)=>sum+p.amount,0);
  if(nonCashTotal>due)return c.json({success:false,error:{code:"PAYMENT_EXCEEDS_BALANCE",message:"Non-cash payments cannot exceed the remaining bill"}},400);
  const cashDue=Math.max(0,due-nonCashTotal), cashAccepted=Math.min(cashTotal,cashDue), change=money(Math.max(0,cashTotal-cashDue));
  const nonZero=[...nonCash,...(cashAccepted>0?[{method:"cash",amount:money(cashAccepted),reference:cash[cash.length-1]?.reference??null}]:[])];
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
