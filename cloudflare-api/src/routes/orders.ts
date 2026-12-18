import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";
import { sendOrderEmail } from "../lib/order-email";

const orders = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

orders.use("/orders", requireBusinessAuth);
orders.use("/orders/*", requireBusinessAuth);
orders.use("/kots/*", requireBusinessAuth);

orders.get("/orders", requireBusinessPermission("orders.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const status = c.req.query("status");
  const locationId = c.req.query("location_id");
  const limit = Number(c.req.query("limit") || 50);
  if ((status && !["pending", "preparing", "ready", "completed", "cancelled"].includes(status)) ||
      (locationId && !UUID_RE.test(locationId)) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid order filters" } }, 400);
  }
  const where = ["o.tenant_id = ?"];
  const values: unknown[] = [tenantId];
  if (status) { where.push("o.status = ?"); values.push(status); }
  if (locationId) { where.push("o.location_id = ?"); values.push(locationId); }
  values.push(limit);
  const result = await c.env.DB.prepare(`
    SELECT o.id, o.code, o.location_id, o.table_id, o.customer_id, o.type, o.channel,
      o.status, o.payment_status, o.customer_name, o.customer_phone, o.subtotal,
      o.discount_amount, o.tax_amount, o.total_amount, o.created_at, o.completed_at,
      COUNT(oi.id) AS item_count
    FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
    WHERE ${where.join(" AND ")}
    GROUP BY o.id ORDER BY o.created_at DESC LIMIT ?
  `).bind(...values).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load orders" } }, 503);
  return c.json({ success: true, items: result.results });
});

orders.get("/orders/:id", requireBusinessPermission("orders.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid order id" } }, 400);
  const order = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1")
    .bind(id, tenantId).first<Record<string, unknown>>();
  if (!order) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Order not found" } }, 404);
  const [items, payments, kots] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at, id").bind(id).all(),
    c.env.DB.prepare("SELECT id, method, amount, reference, created_at FROM payments WHERE order_id = ? ORDER BY created_at, id").bind(id).all(),
    c.env.DB.prepare("SELECT id, kot_no, status, created_at, updated_at FROM kots WHERE order_id = ? AND tenant_id = ? ORDER BY created_at, id").bind(id, tenantId).all(),
  ]);
  if (!items.success || !payments.success || !kots.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load order details" } }, 503);
  return c.json({ success: true, order, items: items.results, payments: payments.results, kots: kots.results });
});

orders.post("/orders", requireBusinessPermission("orders.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const locationId = input.location_id;
  const type = input.type;
  const items = input.items;
  const discount = input.discount_amount === undefined ? 0 : input.discount_amount;
  const notes = input.notes;
  if (typeof locationId !== "string" || !UUID_RE.test(locationId) ||
      typeof type !== "string" || !["dine_in", "takeaway", "delivery", "pickup"].includes(type) ||
      !Array.isArray(items) || items.length < 1 || items.length > 100 ||
      typeof discount !== "number" || !Number.isFinite(discount) || discount < 0 ||
      (notes !== undefined && notes !== null && (typeof notes !== "string" || notes.length > 1000))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid location, order type, items or discount" } }, 400);
  }
  const location = await c.env.DB.prepare("SELECT id FROM locations WHERE id = ? AND tenant_id = ?").bind(locationId, principal.tenantId).first();
  if (!location) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Location not found in this business" } }, 404);
  const customerId = input.customer_id ?? null;
  if (customerId !== null && (typeof customerId !== "string" || !UUID_RE.test(customerId))) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid customer_id" } }, 400);
  if (customerId) {
    const customer = await c.env.DB.prepare("SELECT id FROM customers WHERE id = ? AND tenant_id = ?").bind(customerId, principal.tenantId).first();
    if (!customer) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Customer not found in this business" } }, 404);
  }
  const tableId = input.table_id ?? null;
  if (tableId !== null && (typeof tableId !== "string" || !UUID_RE.test(tableId))) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid table_id" } }, 400);
  if (tableId) {
    const table = await c.env.DB.prepare("SELECT id FROM tables WHERE id = ? AND tenant_id = ? AND location_id = ? AND is_active = 1")
      .bind(tableId, principal.tenantId, locationId).first();
    if (!table) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Table not found at this location" } }, 404);
  }
  const normalized: Array<{ productId: string; variantId: string | null; name: string; variantName: string | null; quantity: number; unitPrice: number; taxRate: number; taxAmount: number; subtotal: number; notes: string | null; kitchen: boolean }> = [];
  let subtotal = 0;
  let taxAmount = 0;
  let kitchen = false;
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid order item" } }, 400);
    const item = raw as Record<string, unknown>;
    if (typeof item.product_id !== "string" || !UUID_RE.test(item.product_id) ||
        !Number.isSafeInteger(item.quantity) || Number(item.quantity) < 1 || Number(item.quantity) > 10000 ||
        (item.variant_id !== undefined && item.variant_id !== null && (typeof item.variant_id !== "string" || !UUID_RE.test(item.variant_id))) ||
        (item.notes !== undefined && item.notes !== null && (typeof item.notes !== "string" || item.notes.length > 300))) {
      return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid product, variant, quantity or item note" } }, 400);
    }
    const product = await c.env.DB.prepare("SELECT id,name,base_price,tax_rate,print_to_kitchen,is_active FROM products WHERE id = ? AND tenant_id = ?")
      .bind(item.product_id, principal.tenantId).first<{id:string;name:string;base_price:number;tax_rate:number|null;print_to_kitchen:number;is_active:number}>();
    if (!product || product.is_active !== 1) return c.json({ success: false, error: { code: "NOT_FOUND", message: "An active product was not found in this business" } }, 404);
    let variantId: string | null = null;
    let variantName: string | null = null;
    let unitPrice = Number(product.base_price);
    if (item.variant_id) {
      const variant = await c.env.DB.prepare("SELECT id,variant_name,price_modifier FROM product_variants WHERE id = ? AND product_id = ? AND is_active = 1")
        .bind(item.variant_id, product.id).first<{id:string;variant_name:string;price_modifier:number}>();
      if (!variant) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Product variant not found" } }, 404);
      variantId = variant.id; variantName = variant.variant_name; unitPrice += Number(variant.price_modifier);
    }
    const quantity = Number(item.quantity);
    const lineSubtotal = money(unitPrice * quantity);
    // Source billing policy is tax-free for all new bills; catalog tax metadata remains historical/configuration data.
    const rate = 0;
    const lineTax = 0;
    subtotal = money(subtotal + lineSubtotal);
    taxAmount = money(taxAmount + lineTax);
    kitchen ||= product.print_to_kitchen === 1;
    normalized.push({ productId: product.id, variantId, name: product.name, variantName, quantity, unitPrice, taxRate: rate, taxAmount: lineTax, subtotal: lineSubtotal, notes: (item.notes as string | null) ?? null, kitchen: product.print_to_kitchen === 1 });
  }
  const totalDiscount = money(discount);
  if (totalDiscount > subtotal) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Discount cannot exceed subtotal" } }, 400);
  const total = money(subtotal - totalDiscount + taxAmount);
  const orderId = crypto.randomUUID();
  const code = `BS-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const now = new Date().toISOString();
  const kotId = kitchen ? crypto.randomUUID() : null;
  const statements = [
    c.env.DB.prepare(`INSERT INTO orders (id,tenant_id,location_id,table_id,customer_id,code,type,channel,status,payment_status,notes,subtotal,discount_amount,tax_amount,total_amount,created_by,waiter_id,created_at)
      VALUES (?,?,?,?,?,?,?,'POS','pending','unpaid',?,?,?,?,?,?,?,?)`)
      .bind(orderId, principal.tenantId, locationId, tableId, customerId, code, type, notes ?? null, subtotal, totalDiscount, taxAmount, total, principal.staffId, principal.staffId, now),
  ];
  if (kotId) statements.push(c.env.DB.prepare("INSERT INTO kots (id,tenant_id,order_id,status,created_at) VALUES (?,?,?,'pending',?)").bind(kotId, principal.tenantId, orderId, now));
  for (const item of normalized) {
    statements.push(c.env.DB.prepare(`INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), orderId, item.productId, item.variantId, item.kitchen ? kotId : null, item.name, item.variantName, item.quantity, item.unitPrice, item.taxRate, item.taxAmount, item.subtotal, item.notes, item.kitchen ? "pending" : null));
  }
  if (tableId) statements.push(c.env.DB.prepare("UPDATE tables SET status='occupied',current_order_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND location_id=? AND status='free'")
    .bind(orderId, tableId, principal.tenantId, locationId));
  const results = await c.env.DB.batch(statements);
  if (results.some((result) => !result.success)) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not create order" } }, 503);
  if (tableId && (results[results.length - 1].meta?.changes ?? 0) !== 1) {
    // D1 batch commits successful statements even when a conditional UPDATE affects zero
    // rows. Explicitly remove the just-created children before returning the conflict.
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM order_items WHERE order_id = ?").bind(orderId),
      c.env.DB.prepare("DELETE FROM kots WHERE order_id = ? AND tenant_id = ?").bind(orderId, principal.tenantId),
      c.env.DB.prepare("DELETE FROM orders WHERE id = ? AND tenant_id = ?").bind(orderId, principal.tenantId),
    ]);
    return c.json({ success: false, error: { code: "TABLE_UNAVAILABLE", message: "Table is no longer available" } }, 409);
  }
  return c.json({ success: true, order: { id: orderId, code, location_id: locationId, table_id: tableId, customer_id: customerId, type, status: "pending", payment_status: "unpaid", subtotal, discount_amount: totalDiscount, tax_amount: taxAmount, total_amount: total, item_count: normalized.length, kot_id: kotId } }, 201);
});

orders.post("/orders/:id/payments", requireBusinessPermission("payments.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const tenantId = principal.tenantId;
  const id = c.req.param("id");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!UUID_RE.test(id) || !body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid order or payment body" } }, 400);
  const input = body as Record<string, unknown>;
  const method = input.method;
  const amount = input.amount;
  const reference = input.reference;
  if (typeof method !== "string" || !["cash", "card", "bank_transfer", "mobile", "other"].includes(method) ||
      typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
      (reference !== undefined && reference !== null && (typeof reference !== "string" || reference.length > 120))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid payment method, amount or reference" } }, 400);
  }

  const order = await c.env.DB.prepare(`SELECT id,total_amount,status,location_id,table_id,customer_id,offer_id,
      stock_deducted,loyalty_points_redeemed
    FROM orders WHERE id=? AND tenant_id=?`)
    .bind(id, tenantId).first<{id:string;total_amount:number;status:string;location_id:string;table_id:string|null;customer_id:string|null;offer_id:string|null;stock_deducted:number;loyalty_points_redeemed:number}>();
  if (!order) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Order not found" } }, 404);
  if (order.status === "cancelled" || order.status === "merged" || order.status === "completed") {
    return c.json({ success: false, error: { code: "ORDER_CLOSED", message: "Closed orders cannot receive payments" } }, 409);
  }
  if (order.status === "placed") {
    return c.json({ success: false, error: { code: "ORDER_NOT_ACCEPTED", message: "Accept the online order before recording its payment" } }, 409);
  }
  if (!["pending", "open", "preparing", "ready"].includes(order.status)) {
    return c.json({ success: false, error: { code: "ORDER_STATE_INVALID", message: "This order is not payable" } }, 409);
  }

  const paymentId = crypto.randomUUID();
  const result = await c.env.DB.prepare(`INSERT INTO payments (id,order_id,method,amount,reference)
    SELECT ?,o.id,?,?,? FROM orders o
    WHERE o.id=? AND o.tenant_id=? AND o.status IN ('pending','open','preparing','ready')
      AND COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.order_id=o.id),0)+? <= o.total_amount`)
    .bind(paymentId, method, money(amount), reference ?? null, id, tenantId, money(amount)).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not record payment" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "PAYMENT_EXCEEDS_BALANCE", message: "Payment exceeds the remaining order balance or the bill has closed" } }, 409);

  const totals = await c.env.DB.prepare("SELECT total_amount,COALESCE((SELECT SUM(amount) FROM payments WHERE order_id=?),0) AS paid FROM orders WHERE id=? AND tenant_id=?")
    .bind(id, id, tenantId).first<{total_amount:number;paid:number}>();
  if (!totals) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Payment saved but balance could not be loaded" } }, 503);
  const paid = Number(totals.paid);
  const total = Number(totals.total_amount);
  const balance = money(Math.max(0, total - paid));
  const status = paid >= total ? "paid" : "partial";
  const now = new Date().toISOString();

  if (status !== "paid") {
    const saved = await c.env.DB.prepare("UPDATE orders SET payment_status='partial',settled_by=?,updated_at=? WHERE id=? AND tenant_id=? AND status IN ('pending','open','preparing','ready')")
      .bind(principal.staffId, now, id, tenantId).run();
    if (!saved.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Payment saved but order balance could not be updated" } }, 503);
    if ((saved.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "ORDER_STATE_CHANGED", message: "Order changed while recording payment; reload the bill" } }, 409);
    return c.json({ success: true, payment_id: paymentId, paid_amount: paid, balance, payment_status: status }, 201);
  }

  // Final settlement mirrors the source billing service: invoice sequence, stock movement,
  // offer redemption, loyalty accounting, table release and an audit record.
  const settings = await c.env.DB.prepare("SELECT invoice_prefix,loyalty_enabled,loyalty_points_per_100 FROM business_settings WHERE tenant_id=?")
    .bind(tenantId).first<{invoice_prefix:string|null;loyalty_enabled:number;loyalty_points_per_100:number}>();
  if (!settings) return c.json({ success: false, error: { code: "SETTINGS_NOT_FOUND", message: "Business billing settings are unavailable; payment was recorded but settlement needs review" } }, 503);
  const timezone = c.env.TIMEZONE || "Asia/Colombo";
  const year = new Intl.DateTimeFormat("en", {timeZone: timezone, year: "numeric"}).format(new Date());
  const counter = await c.env.DB.prepare("INSERT INTO tenant_counters (tenant_id,name,value) VALUES (?,?,1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=value+1 RETURNING value")
    .bind(tenantId, `invoice:${year}`).first<{value:number}>();
  if (!counter) return c.json({ success: false, error: { code: "COUNTER_ERROR", message: "Payment was recorded but an invoice number could not be allocated" } }, 503);
  const invoiceNo = `${settings.invoice_prefix || "INV"}/${year}/${String(counter.value).padStart(5,"0")}`;

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(`UPDATE orders SET payment_status='paid',settled_by=?,status='completed',
      invoice_no=?,completed_at=?,stock_deducted=1,updated_at=?
      WHERE id=? AND tenant_id=? AND status IN ('pending','open','preparing','ready')
        AND COALESCE((SELECT SUM(amount) FROM payments WHERE order_id=?),0)>=total_amount`)
      .bind(principal.staffId, invoiceNo, now, now, id, tenantId, id),
  ];
  if (!order.stock_deducted) {
    statements.push(c.env.DB.prepare(`INSERT INTO inventory_logs (id,tenant_id,product_id,location_id,quantity_change,reason,note,order_id,created_at)
      SELECT lower(hex(randomblob(16))),?,oi.product_id,?,-SUM(oi.quantity),'sale',?, ?,?
      FROM order_items oi INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=? AND p.track_stock=1
      WHERE oi.order_id=? AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed')
        AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.tenant_id=? AND o.status='completed' AND o.invoice_no=?)
      GROUP BY oi.product_id`)
      .bind(tenantId, order.location_id, `Bill ${invoiceNo}`, id, now, tenantId, id, id, tenantId, invoiceNo));
  }
  if (order.table_id) {
    statements.push(c.env.DB.prepare(`UPDATE tables SET
      status=CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready')) THEN 'occupied' ELSE 'free' END,
      current_order_id=(SELECT o.id FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready') ORDER BY o.created_at,o.id LIMIT 1),
      updated_at=? WHERE id=? AND tenant_id=? AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.tenant_id=? AND o.status='completed' AND o.invoice_no=?)`)
      .bind(tenantId, order.table_id, id, tenantId, order.table_id, id, now, order.table_id, tenantId, id, tenantId, invoiceNo));
  }
  let offerRedemptionStatementIndex = -1;
  if (order.offer_id) {
    offerRedemptionStatementIndex = statements.length;
    statements.push(c.env.DB.prepare(`INSERT OR IGNORE INTO offer_redemptions (id,tenant_id,offer_id,order_id,customer_id,discount_amount,created_at)
      SELECT ?,?,o.offer_id,o.id,o.customer_id,o.discount_amount,? FROM orders o
      WHERE o.id=? AND o.tenant_id=? AND o.status='completed' AND o.invoice_no=? AND o.offer_id IS NOT NULL`)
      .bind(crypto.randomUUID(), tenantId, now, id, tenantId, invoiceNo));
  }
  if (order.customer_id) {
    const earned = settings.loyalty_enabled ? Math.floor(total / 100) * Number(settings.loyalty_points_per_100 || 0) : 0;
    statements.push(c.env.DB.prepare(`UPDATE customers SET
      points=MAX(0,points-?+?),total_spent=total_spent+?,visits=visits+1,last_visit_at=?,updated_at=?
      WHERE id=? AND tenant_id=? AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.tenant_id=? AND o.status='completed' AND o.invoice_no=?)`)
      .bind(Number(order.loyalty_points_redeemed || 0), earned, total, now, now, order.customer_id, tenantId, id, tenantId, invoiceNo));
    statements.push(c.env.DB.prepare("UPDATE orders SET loyalty_points_earned=? WHERE id=? AND tenant_id=? AND invoice_no=?")
      .bind(earned, id, tenantId, invoiceNo));
  }
  statements.push(c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) SELECT ?,?,?, 'order.complete','order',?,?,? WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND tenant_id=? AND status='completed' AND invoice_no=?)")
    .bind(crypto.randomUUID(), tenantId, principal.staffId, id, `Bill settled: ${invoiceNo}`, now, id, tenantId, invoiceNo));

  const settled = await c.env.DB.batch(statements);
  if (settled.some(statement => !statement.success)) {
    return c.json({ success: false, error: { code: "SETTLEMENT_INCOMPLETE", message: "Payment was recorded but final settlement needs review" } }, 503);
  }
  if ((settled[0].meta?.changes ?? 0) !== 1) {
    return c.json({ success: false, error: { code: "ORDER_STATE_CHANGED", message: "Payment was recorded but the bill changed before settlement; reload and review it" } }, 409);
  }
  if (order.offer_id && offerRedemptionStatementIndex >= 0 && (settled[offerRedemptionStatementIndex]?.meta?.changes ?? 0) === 1) {
    await c.env.DB.prepare("UPDATE offers SET uses_count=uses_count+1,updated_at=? WHERE id=? AND tenant_id=?")
      .bind(now, order.offer_id, tenantId).run();
  }
  return c.json({ success: true, payment_id: paymentId, paid_amount: paid, balance: 0, payment_status: "paid", order_status: "completed", invoice_no: invoiceNo }, 201);
});

orders.patch("/kots/:id/status", requireBusinessPermission("kot.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!UUID_RE.test(id) || !body || typeof body !== "object" || Array.isArray(body) ||
      !["preparing", "ready", "served", "cancelled"].includes(String((body as Record<string, unknown>).status))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid KOT id or status" } }, 400);
  }
  const status = String((body as Record<string, unknown>).status);
  const result = await c.env.DB.prepare("UPDATE kots SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
    .bind(status, id, tenantId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not update KOT" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "NOT_FOUND", message: "KOT not found" } }, 404);
  return c.json({ success: true, kot_id: id, status });
});


orders.post("/orders/:id/cancel", requireBusinessPermission("orders.cancel"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(id)||!body||typeof body!=="object"||Array.isArray(body)||
    (body as Record<string,unknown>).reason!==undefined&&
    (typeof (body as Record<string,unknown>).reason!=="string"||
     !(body as Record<string,unknown>).reason||
     ((body as Record<string,unknown>).reason as string).length>200))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id or cancellation reason"}},400);
  const reason=String((body as Record<string,unknown>).reason??"Cancelled");
  const order=await c.env.DB.prepare("SELECT id,location_id,table_id,status,stock_deducted,customer_id,loyalty_points_redeemed,loyalty_points_earned,total_amount,offer_id FROM orders WHERE id=? AND tenant_id=? LIMIT 1")
    .bind(id,tenantId).first<{id:string;location_id:string;table_id:string|null;status:string;stock_deducted:number;customer_id:string|null;loyalty_points_redeemed:number;loyalty_points_earned:number;total_amount:number;offer_id:string|null}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(order.status==="cancelled") return c.json({success:true,already_cancelled:true,order_id:id});
  const redemption=await c.env.DB.prepare("SELECT offer_id FROM offer_redemptions WHERE order_id=? AND tenant_id=?").bind(id,tenantId).first<{offer_id:string}>();
  const statements:D1PreparedStatement[]=[
    c.env.DB.prepare("UPDATE orders SET status='cancelled',cancel_reason=?,stock_deducted=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind(reason,id,tenantId),
    c.env.DB.prepare("UPDATE tables SET status='free',current_order_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND current_order_id=?")
      .bind(order.table_id,tenantId,id),
    c.env.DB.prepare("UPDATE kots SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND tenant_id=? AND status!='served'")
      .bind(id,tenantId),
    c.env.DB.prepare(`INSERT INTO inventory_logs (id,tenant_id,product_id,location_id,quantity_change,reason,note,order_id,created_at)
      SELECT lower(hex(randomblob(16))),?,oi.product_id,?,SUM(oi.quantity),'return','Order cancelled',?,CURRENT_TIMESTAMP
      FROM order_items oi INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=?
      WHERE oi.order_id=? AND p.track_stock=1 AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed')
      GROUP BY oi.product_id`)
      .bind(tenantId,order.location_id,id,tenantId,id),
    c.env.DB.prepare("UPDATE customers SET points=MAX(0,points+?-?),total_spent=MAX(0,total_spent-?),visits=MAX(0,visits-1),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND ?='completed'")
      .bind(Number(order.loyalty_points_redeemed||0),Number(order.loyalty_points_earned||0),Number(order.total_amount||0),order.customer_id,tenantId,order.status),
  ];
  if(redemption){
    statements.push(c.env.DB.prepare("UPDATE offers SET uses_count=MAX(0,uses_count-1),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(redemption.offer_id,tenantId));
    statements.push(c.env.DB.prepare("DELETE FROM offer_redemptions WHERE order_id=? AND tenant_id=?").bind(id,tenantId));
  }
  const results=await c.env.DB.batch(statements);
  if(results.some(result=>!result.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not cancel order"}},503);
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.cancel','order',?,?,CURRENT_TIMESTAMP)")
    .bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,id,`Order cancelled: ${reason}`).run();
  return c.json({success:true,order_id:id,status:"cancelled",cancel_reason:reason});
});


orders.put("/orders/:id/customer", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(id)||!body||typeof body!=="object"||Array.isArray(body))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order or customer payload"}},400);
  const input=body as Record<string,unknown>;
  const customerId=input.customer_id??null, name=input.customer_name??null, phone=input.customer_phone??null;
  if((customerId!==null&&(typeof customerId!=="string"||!UUID_RE.test(customerId)))||
    (name!==null&&(typeof name!=="string"||name.length>100))||
    (phone!==null&&(typeof phone!=="string"||phone.length>20||!/^[+0-9() .-]{7,20}$/.test(phone))))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid customer ID, name or phone"}},400);
  const order=await c.env.DB.prepare("SELECT id,status FROM orders WHERE id=? AND tenant_id=?")
    .bind(id,tenantId).first<{id:string;status:string}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(["completed","cancelled","merged"].includes(order.status))
    return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This order is already closed"}},409);
  if(customerId){
    const customer=await c.env.DB.prepare("SELECT id,name,phone FROM customers WHERE id=? AND tenant_id=?")
      .bind(customerId,tenantId).first<{id:string;name:string;phone:string|null}>();
    if(!customer) return c.json({success:false,error:{code:"CUSTOMER_NOT_FOUND",message:"Customer not found"}},404);
    await c.env.DB.prepare("UPDATE orders SET customer_id=?,customer_name=?,customer_phone=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind(customer.id,customer.name,customer.phone,id,tenantId).run();
  } else {
    await c.env.DB.prepare("UPDATE orders SET customer_id=NULL,customer_name=?,customer_phone=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind(name,phone,id,tenantId).run();
  }
  const updated=await c.env.DB.prepare("SELECT id,customer_id,customer_name,customer_phone,status FROM orders WHERE id=? AND tenant_id=?")
    .bind(id,tenantId).first();
  return c.json({success:true,order:updated});
});

orders.put("/orders/:id/details", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(id)||!body||typeof body!=="object"||Array.isArray(body))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order details payload"}},400);
  const input=body as Record<string,unknown>;
  const keys=Object.keys(input);
  if(!keys.length||keys.some(key=>!["bill_label","guests"].includes(key))||
    (input.bill_label!==undefined&&input.bill_label!==null&&(typeof input.bill_label!=="string"||input.bill_label.length>40))||
    (input.guests!==undefined&&input.guests!==null&&(!Number.isInteger(input.guests)||Number(input.guests)<1||Number(input.guests)>500)))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Only bill_label (max 40) and guests (1-500) are supported"}},400);
  const order=await c.env.DB.prepare("SELECT id,status FROM orders WHERE id=? AND tenant_id=?")
    .bind(id,tenantId).first<{id:string;status:string}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(["completed","cancelled","merged"].includes(order.status))
    return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This bill is already closed"}},409);
  const updates:string[]=[];const values:unknown[]=[];
  if(input.bill_label!==undefined){updates.push("bill_label=?");values.push(typeof input.bill_label==="string"?input.bill_label.trim()||null:null);}
  if(input.guests!==undefined){updates.push("guests=?");values.push(input.guests??null);}
  updates.push("updated_at=CURRENT_TIMESTAMP");
  const result=await c.env.DB.prepare(`UPDATE orders SET ${updates.join(",")} WHERE id=? AND tenant_id=?`)
    .bind(...values,id,tenantId).run();
  if(!result.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update bill details"}},503);
  return c.json({success:true,order:await c.env.DB.prepare("SELECT id,bill_label,guests,status FROM orders WHERE id=? AND tenant_id=?").bind(id,tenantId).first()});
});

orders.post("/orders/:id/transfer", requireBusinessPermission("tables.transfer"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId, id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  const tableId=body&&typeof body==="object"&&!Array.isArray(body)?(body as Record<string,unknown>).table_id:null;
  if(!UUID_RE.test(id)||typeof tableId!=="string"||!UUID_RE.test(tableId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A valid target table_id is required"}},400);
  const order=await c.env.DB.prepare("SELECT id,table_id,status FROM orders WHERE id=? AND tenant_id=?").bind(id,tenantId).first<{id:string;table_id:string|null;status:string}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(!["pending","open","preparing","ready"].includes(order.status)) return c.json({success:false,error:{code:"ORDER_CLOSED",message:"Only running orders can move tables"}},409);
  if(order.table_id===tableId) return c.json({success:true,order_id:id,table_id:tableId,unchanged:true});
  const table=await c.env.DB.prepare("SELECT id,table_number,assigned_staff_id FROM tables WHERE id=? AND tenant_id=? AND is_active=1").bind(tableId,tenantId).first<{id:string;table_number:string;assigned_staff_id:string|null}>();
  if(!table) return c.json({success:false,error:{code:"NOT_FOUND",message:"Target table not found"}},404);
  const others=await c.env.DB.prepare("SELECT id FROM orders WHERE tenant_id=? AND table_id=? AND id<>? AND status IN ('pending','open','preparing','ready') ORDER BY created_at,id").bind(tenantId,tableId,id).all<{id:string}>();
  if(!others.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not check target table"}},503);
  const label=others.results.length?"Bill "+(others.results.length+1):null;
  const statements:D1PreparedStatement[]=[
    c.env.DB.prepare("UPDATE orders SET table_id=?,type='DINE_IN',bill_label=CASE WHEN bill_label IS NULL OR bill_label='' THEN ? ELSE bill_label END,waiter_id=COALESCE(waiter_id,?),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(tableId,label,table.assigned_staff_id,id,tenantId),
    c.env.DB.prepare("UPDATE tables SET status='occupied',current_order_id=CASE WHEN ?=0 THEN ? ELSE current_order_id END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(others.results.length,id,tableId,tenantId),
  ];
  if(order.table_id) statements.push(c.env.DB.prepare("UPDATE tables SET status=CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready')) THEN 'occupied' ELSE 'free' END,current_order_id=(SELECT o.id FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready') ORDER BY o.created_at,o.id LIMIT 1),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(tenantId,order.table_id,id,tenantId,order.table_id,id,order.table_id,tenantId));
  const results=await c.env.DB.batch(statements);
  if(results.some(result=>!result.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not transfer order"}},503);
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.transfer','order',?,?,CURRENT_TIMESTAMP)").bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,id,"Order moved to table "+table.table_number).run();
  return c.json({success:true,order_id:id,table_id:tableId,table_number:table.table_number});
});

orders.post("/orders/:id/merge", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId, id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  const sourceId=body&&typeof body==="object"&&!Array.isArray(body)?(body as Record<string,unknown>).source_order_id:null;
  if(!UUID_RE.test(id)||typeof sourceId!=="string"||!UUID_RE.test(sourceId)||sourceId===id) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Choose a different valid source_order_id"}},400);
  const target=await c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(id,tenantId).first<Record<string,unknown>>();
  const source=await c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(sourceId,tenantId).first<Record<string,unknown>>();
  if(!target||!source) return c.json({success:false,error:{code:"NOT_FOUND",message:"One or both bills were not found"}},404);
  const open=["pending","open","preparing","ready"];
  if(!open.includes(String(target.status))||!open.includes(String(source.status))) return c.json({success:false,error:{code:"ORDER_CLOSED",message:"Both bills must be open"}},409);
  const [tp,sp]=await Promise.all([c.env.DB.prepare("SELECT COUNT(*) AS count FROM payments WHERE order_id=?").bind(id).first<{count:number}>(),c.env.DB.prepare("SELECT COUNT(*) AS count FROM payments WHERE order_id=?").bind(sourceId).first<{count:number}>()]);
  if(Number(tp?.count||0)>0||Number(sp?.count||0)>0) return c.json({success:false,error:{code:"PAYMENT_EXISTS",message:"Bills with payments cannot be merged"}},409);
  if(target.offer_id||source.offer_id) return c.json({success:false,error:{code:"OFFER_REPRICE_REQUIRED",message:"Bills with applied offers must be merged in the pricing service"}},409);
  const move=await c.env.DB.prepare("UPDATE order_items SET order_id=? WHERE order_id=? AND NOT (unit_price=0 AND COALESCE(notes,'') LIKE 'Free — %')").bind(id,sourceId).run();
  if(!move.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not move source bill items"}},503);
  const update=await c.env.DB.prepare("UPDATE orders SET subtotal=subtotal+?,discount_amount=discount_amount+?,tax_amount=tax_amount+?,round_off=round_off+?,total_amount=total_amount+?,commission_amount=commission_amount+?,customer_id=COALESCE(customer_id,?),customer_name=COALESCE(customer_name,?),customer_phone=COALESCE(customer_phone,?),guests=COALESCE(guests,0)+COALESCE(?,0),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(Number(source.subtotal||0),Number(source.discount_amount||0),Number(source.tax_amount||0),Number(source.round_off||0),Number(source.total_amount||0),Number(source.commission_amount||0),source.customer_id,source.customer_name,source.customer_phone,source.guests,id,tenantId).run();
  if(!update.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update target bill totals"}},503);
  const close=await c.env.DB.prepare("UPDATE orders SET status='merged',cancel_reason=?,subtotal=0,discount_amount=0,tax_amount=0,round_off=0,total_amount=0,commission_amount=0,offer_id=NULL,offer_name=NULL,offer_discount=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind("Merged into bill "+String(target.bill_label||target.code||id),sourceId,tenantId).run();
  if(!close.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not close source bill"}},503);
  if(source.table_id) await c.env.DB.prepare("UPDATE tables SET status=CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready')) THEN 'occupied' ELSE 'free' END,current_order_id=(SELECT o.id FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready') ORDER BY o.created_at,o.id LIMIT 1),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(tenantId,source.table_id,sourceId,tenantId,source.table_id,sourceId,source.table_id,tenantId).run();
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.merge','order',?,?,CURRENT_TIMESTAMP)").bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,id,"Merged bill "+String(source.code||sourceId)).run();
  return c.json({success:true,target_order_id:id,source_order_id:sourceId,status:"merged"});
});

orders.post("/orders/:id/items/status", requireBusinessPermission("kitchen.update"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const orderId=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(orderId)||!body||typeof body!=="object"||Array.isArray(body))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order status payload"}},400);
  const input=body as Record<string,unknown>;
  const ids=input.item_ids;
  const status=input.status;
  if(!Array.isArray(ids)||ids.length<1||ids.length>200||
    ids.some(id=>typeof id!=="string"||!UUID_RE.test(id))||new Set(ids).size!==ids.length||
    !["pending","preparing","ready","served"].includes(String(status)))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Provide 1-200 unique item IDs and a valid kitchen status"}},400);
  const order=await c.env.DB.prepare("SELECT id,status FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId,tenantId).first<{id:string;status:string}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(order.status==="cancelled"||order.status==="merged"||order.status==="completed")
    return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This bill is closed"}},409);
  const placeholders=ids.map(()=>"?").join(",");
  const selected=await c.env.DB.prepare(`SELECT id,kot_id,kitchen_status FROM order_items WHERE order_id=? AND id IN (${placeholders})`)
    .bind(orderId,...ids).all<{id:string;kot_id:string|null;kitchen_status:string|null}>();
  if(!selected.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load order items"}},503);
  if(selected.results.length!==ids.length) return c.json({success:false,error:{code:"NOT_FOUND",message:"One or more items do not belong to this bill"}},404);
  const invalid=selected.results.find(item=>!item.kot_id||item.kitchen_status==="void"||item.kitchen_status==="removed");
  if(invalid) return c.json({success:false,error:{code:"INVALID_KITCHEN_ITEM",message:"An item is cancelled or has not been sent to the kitchen"}},409);
  const now=new Date().toISOString();
  const updates=selected.results.map(item=>c.env.DB.prepare("UPDATE order_items SET kitchen_status=?,status_at=? WHERE id=? AND order_id=?")
    .bind(status,now,item.id,orderId));
  const kotIds=[...new Set(selected.results.map(item=>item.kot_id).filter((id):id is string=>Boolean(id)))];
  const result=await c.env.DB.batch(updates);
  if(result.some(item=>!item.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update kitchen items"}},503);
  for(const kotId of kotIds){
    const lines=await c.env.DB.prepare("SELECT kitchen_status FROM order_items WHERE kot_id=?").bind(kotId).all<{kitchen_status:string|null}>();
    if(!lines.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not synchronize kitchen ticket"}},503);
    const live=lines.results.map(line=>line.kitchen_status).filter((value):value is string=>value!==null&&value!=="void"&&value!=="removed").map(value=>value||"pending");
    const flow=["pending","preparing","ready","served"];
    const kotStatus=live.length?live.reduce<string>((least,current)=>flow.indexOf(current)<flow.indexOf(least)?current:least,"served"):"cancelled";
    const saved=await c.env.DB.prepare("UPDATE kots SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind(kotStatus,kotId,tenantId).run();
    if(!saved.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update kitchen ticket"}},503);
  }
  const fresh=await c.env.DB.prepare("SELECT * FROM order_items WHERE order_id=? ORDER BY created_at,id").bind(orderId).all();
  if(!fresh.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not reload order items"}},503);
  return c.json({success:true,order_id:orderId,updated:ids.length,status,items:fresh.results});
});


async function applyOrderItemAction(c: Context<BusinessAuthEnv>, mode: "void" | "comp") {
  const tenantId=c.get("businessPrincipal").tenantId, orderId=c.req.param("id") ?? "";
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(orderId)||!body||typeof body!=="object"||Array.isArray(body)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order item action"}},400);
  const input=body as Record<string,unknown>, items=input.items, reason=input.reason, waste=input.waste===true;
  if(!Array.isArray(items)||items.length<1||items.length>200||
    (mode==="void"&&(reason!==undefined&&reason!==null&&(typeof reason!=="string"||reason.length>200)) )||
    (mode==="comp"&&(typeof reason!=="string"||reason.trim().length<2||reason.length>200))||
    (mode==="void"&&input.waste!==undefined&&typeof input.waste!=="boolean"))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Provide 1-200 item lines and a valid reason/waste value"}},400);
  const seen=new Set<string>();
  for(const line of items){
    if(!line||typeof line!=="object"||Array.isArray(line)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid item line"}},400);
    const row=line as Record<string,unknown>;
    if(typeof row.item_id!=="string"||!UUID_RE.test(row.item_id)||seen.has(row.item_id)||
      (row.quantity!==undefined&&row.quantity!==null&&(!Number.isInteger(row.quantity)||Number(row.quantity)<1||Number(row.quantity)>10000)))
      return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Item IDs must be unique and quantities must be positive"}},400);
    seen.add(row.item_id);
  }
  const order=await c.env.DB.prepare("SELECT id,status,location_id,discount_amount FROM orders WHERE id=? AND tenant_id=?")
    .bind(orderId,tenantId).first<{id:string;status:string;location_id:string;discount_amount:number}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(!["pending","open","preparing","ready"].includes(order.status)) return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This bill is closed"}},409);
  const payment=await c.env.DB.prepare("SELECT id FROM payments WHERE order_id=? LIMIT 1").bind(orderId).first();
  if(payment) return c.json({success:false,error:{code:"PAYMENT_EXISTS",message:"Items cannot change after a payment"}},409);
  const changes:D1PreparedStatement[]=[];
  const touchedKots=new Set<string>();
  let compValue=0;
  for(const raw of items as Record<string,unknown>[]){
    const line=await c.env.DB.prepare("SELECT id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status,comp_reason FROM order_items WHERE id=? AND order_id=?")
      .bind(raw.item_id,orderId).first<{id:string;product_id:string;variant_id:string|null;kot_id:string|null;name:string;variant_name:string|null;quantity:number;unit_price:number;tax_rate:number;tax_amount:number;subtotal:number;notes:string|null;kitchen_status:string|null;comp_reason:string|null}>();
    if(!line) return c.json({success:false,error:{code:"NOT_FOUND",message:"An item does not belong to this bill"}},404);
    const qty=raw.quantity===undefined||raw.quantity===null?line.quantity:Number(raw.quantity);
    if(qty>line.quantity) return c.json({success:false,error:{code:"INVALID_QUANTITY",message:"Quantity exceeds the bill line"}},400);
    if(line.kitchen_status==="void"||line.kitchen_status==="removed"||line.comp_reason)
      return c.json({success:false,error:{code:"ITEM_CLOSED",message:"This item is already cancelled or comped"}},409);
    if((line.notes||"").startsWith("Free — ")) return c.json({success:false,error:{code:"FREE_OFFER_ITEM",message:"Free offer items must be changed through the offer"}},409);
    if(mode==="void"&&line.kot_id&&!String(reason||"").trim()) return c.json({success:false,error:{code:"REASON_REQUIRED",message:"A reason is required for items already sent to the kitchen"}},400);
    if(mode==="void"&&line.kot_id&&c.get("businessPrincipal").role!=="owner") {
      const role=c.get("businessPrincipal").role;
      const row=await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=? LIMIT 1").bind(tenantId,role).first<{permissions:string}>();
      let perms:unknown=[];
      try { perms=row?JSON.parse(row.permissions):[]; } catch { return c.json({success:false,error:{code:"AUTH_UNAVAILABLE",message:"Permission data is invalid"}},503); }
      if(!Array.isArray(perms)||!perms.includes("orders.void_item")) return c.json({success:false,error:{code:"FORBIDDEN",message:"Manager permission is required to cancel kitchen items"}},403);
    }
    const partial=qty<line.quantity, now=new Date().toISOString(), newId=crypto.randomUUID();
    const sub=Number(line.subtotal||0), tax=Number(line.tax_amount||0);
    if(partial){
      changes.push(c.env.DB.prepare(`INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status,status_at,void_reason,voided_by,comp_reason,comp_value)
        SELECT ?,order_id,product_id,variant_id,kot_id,name,variant_name,?,unit_price,tax_rate,ROUND(tax_amount*?/quantity,2),ROUND(subtotal*?/quantity,2),notes,kitchen_status,status_at,void_reason,voided_by,comp_reason,comp_value FROM order_items WHERE id=? AND order_id=?`)
        .bind(newId,qty,qty,qty,line.id,orderId));
      changes.push(c.env.DB.prepare("UPDATE order_items SET quantity=quantity-?,subtotal=ROUND(subtotal-?,2),tax_amount=ROUND(tax_amount-?,2) WHERE id=? AND order_id=?")
        .bind(qty,sub*qty/line.quantity,tax*qty/line.quantity,line.id,orderId));
    }
    const targetId=partial?newId:line.id;
    if(mode==="void"){
      changes.push(c.env.DB.prepare("UPDATE order_items SET kitchen_status=?,status_at=?,void_reason=?,voided_by=?,subtotal=0,tax_amount=0 WHERE id=? AND order_id=?")
        .bind(line.kot_id?"void":"removed",now,String(reason||"").trim()||(line.kot_id?"Cancelled":"Removed before kitchen"),c.get("businessPrincipal").staffId,targetId,orderId));
      if(line.kot_id) touchedKots.add(line.kot_id);
      if(waste&&line.kot_id){
        changes.push(c.env.DB.prepare("INSERT INTO inventory_logs (id,tenant_id,product_id,location_id,quantity_change,reason,note,order_id,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM products WHERE id=? AND tenant_id=? AND track_stock=1)")
          .bind(crypto.randomUUID(),tenantId,line.product_id,order.location_id,-qty,"wastage",`Cancelled from bill: ${String(reason||"")}`,orderId,now,line.product_id,tenantId));
      }
    } else {
      compValue+=sub*qty/line.quantity;
      changes.push(c.env.DB.prepare("UPDATE order_items SET comp_reason=?,comp_value=?,unit_price=0,subtotal=0,tax_amount=0 WHERE id=? AND order_id=?")
        .bind(String(reason).trim(),sub*qty/line.quantity,targetId,orderId));
    }
  }
  const result=await c.env.DB.batch(changes);
  if(result.some(row=>!row.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update order items"}},503);
  for(const kotId of touchedKots){
    const lines=await c.env.DB.prepare("SELECT kitchen_status FROM order_items WHERE kot_id=?").bind(kotId).all<{kitchen_status:string|null}>();
    const live=lines.results.filter(x=>x.kitchen_status!=="void"&&x.kitchen_status!=="removed").map(x=>x.kitchen_status||"pending");
    const states=["pending","preparing","ready","served"];
    const status=live.length?live.reduce<string>((a,b)=>states.indexOf(a)<states.indexOf(b)?a:b,"served"):"cancelled";
    await c.env.DB.prepare("UPDATE kots SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(status,kotId,tenantId).run();
  }
  const totals=await c.env.DB.prepare("SELECT COALESCE(SUM(subtotal),0) AS subtotal,COALESCE(SUM(tax_amount),0) AS tax FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed')")
    .bind(orderId).first<{subtotal:number;tax:number}>();
  const subtotal=Number(totals?.subtotal||0),tax=Number(totals?.tax||0),discount=Math.min(Number(order.discount_amount||0),subtotal);
  const saved=await c.env.DB.prepare("UPDATE orders SET subtotal=?,discount_amount=?,tax_amount=?,total_amount=MAX(0,? - ? + ?),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
    .bind(subtotal,discount,tax,subtotal,discount,tax,orderId,tenantId).run();
  if(!saved.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not recalculate bill"}},503);
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,?, 'order',?,?,CURRENT_TIMESTAMP)")
    .bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,mode==="void"?"order.void_item":"order.comp",orderId,mode==="void"?"Cancelled order items":"Comped order items").run();
  const fresh=await c.env.DB.prepare("SELECT * FROM order_items WHERE order_id=? ORDER BY created_at,id").bind(orderId).all();
  return c.json({success:true,order_id:orderId,items:fresh.results,subtotal,discount_amount:discount,tax_amount:tax,total_amount:Math.max(0,subtotal-discount+tax),comp_value:compValue});
}

orders.post("/orders/:id/items/void", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const orderId=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(orderId)||!body||typeof body!=="object"||Array.isArray(body)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order item action"}},400);
  const items=(body as Record<string,unknown>).items;
  if(!Array.isArray(items)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Items are required"}},400);
  const ids=items.map(x=>x&&typeof x==="object"?(x as Record<string,unknown>).item_id:null);
  const sent=ids.some(id=>typeof id==="string");
  const principal=c.get("businessPrincipal");
  if(sent&&items.length>0) {
    const permission=await c.env.DB.prepare("SELECT role FROM staff_memberships WHERE tenant_id=? AND user_id=? AND status='active'").bind(tenantId,principal.userId).first<{role:string}>();
    void permission;
  }
  return applyOrderItemAction(c,"void");
});

orders.post("/orders/:id/items/comp", requireBusinessPermission("orders.discount"), async (c) => applyOrderItemAction(c,"comp"));


orders.post("/orders/:id/items/move", requireBusinessPermission("orders.create"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId, sourceId=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(sourceId)||!body||typeof body!=="object"||Array.isArray(body)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid move request"}},400);
  const input=body as Record<string,unknown>, lines=input.items;
  let targetId=input.target_order_id;
  const newLabel=input.new_bill_label;
  if(!Array.isArray(lines)||lines.length<1||lines.length>200||
    (targetId!==undefined&&targetId!==null&&(typeof targetId!=="string"||!UUID_RE.test(targetId)||targetId===sourceId))||
    (newLabel!==undefined&&newLabel!==null&&(typeof newLabel!=="string"||newLabel.length>40)))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Provide 1-200 items and a valid target bill or new bill label"}},400);
  const seen=new Set<string>();
  for(const line of lines){
    if(!line||typeof line!=="object"||Array.isArray(line)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid item line"}},400);
    const row=line as Record<string,unknown>;
    if(typeof row.item_id!=="string"||!UUID_RE.test(row.item_id)||seen.has(row.item_id)||(row.quantity!==undefined&&(!Number.isInteger(row.quantity)||Number(row.quantity)<1||Number(row.quantity)>10000)))
      return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Item IDs must be unique and quantities positive"}},400);
    seen.add(row.item_id);
  }
  const source=await c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(sourceId,tenantId).first<Record<string,unknown>>();
  if(!source) return c.json({success:false,error:{code:"NOT_FOUND",message:"Source bill not found"}},404);
  let target:Record<string,unknown>|null=null;
  let createdTarget=false;
  if(typeof targetId==="string"){
    target=await c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(targetId,tenantId).first<Record<string,unknown>>();
    if(!target) return c.json({success:false,error:{code:"NOT_FOUND",message:"Target bill not found"}},404);
  } else {
    targetId=crypto.randomUUID();
    const counter=await c.env.DB.prepare("INSERT INTO tenant_counters (tenant_id,name,value) VALUES (?,'order_token',1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=value+1 RETURNING value")
      .bind(tenantId).first<{value:number}>();
    if(!counter) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not allocate a bill number"}},503);
    const code=`BS-${Date.now().toString(36).toUpperCase()}-${String(targetId).slice(0,6).toUpperCase()}`;
    const now=new Date().toISOString();
    const created=await c.env.DB.prepare(`INSERT INTO orders (id,tenant_id,location_id,table_id,brand_id,code,token_no,type,channel,status,payment_status,created_by,waiter_id,bill_type,supply_type,bill_label,created_at,updated_at,total_amount)
      VALUES (?,?,?,?,?,?,?,?,?,'open','unpaid',?,?,?,?,?,?,?,0)`)
      .bind(targetId,tenantId,source.location_id,source.table_id??null,source.brand_id??null,code,counter.value,source.type,source.channel,source.created_by??null,source.waiter_id??null,source.bill_type??"tax_invoice",source.supply_type??"intra",(typeof newLabel==="string"?newLabel.trim(): "")||null,now,now).run();
    if(!created.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not create split bill"}},503);
    target=await c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(targetId,tenantId).first<Record<string,unknown>>();
    if(!target) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load new split bill"}},503);
    createdTarget=true;
  }
  if(!target) return c.json({success:false,error:{code:"NOT_FOUND",message:"Target bill could not be loaded"}},404);
  const reject = async (status:number, code:string, message:string) => {
    if(createdTarget) await c.env.DB.prepare("DELETE FROM orders WHERE id=? AND tenant_id=? AND NOT EXISTS(SELECT 1 FROM order_items WHERE order_id=?)")
      .bind(targetId,tenantId,targetId).run();
    return c.json({success:false,error:{code,message}},status as 400 | 404 | 409 | 503);
  };
  const open=["pending","open","preparing","ready"];
  if(!open.includes(String(source.status))||!open.includes(String(target.status))) return reject(409,"ORDER_CLOSED","Both bills must be open");
  const payments=await c.env.DB.prepare("SELECT order_id FROM payments WHERE order_id IN (?,?)").bind(sourceId,targetId).all<{order_id:string}>();
  if(!payments.success) return reject(503,"DATABASE_ERROR","Could not check bill payments");
  if(payments.results.length) return reject(409,"PAYMENT_EXISTS","Bills with payments cannot move items");
  if(source.offer_id||target.offer_id||Number(source.discount_amount||0)>0||Number(target.discount_amount||0)>0)
    return reject(409,"REPRICE_REQUIRED","Bills with offers or manual discounts must be split through the pricing service");
  const statements:D1PreparedStatement[]=[];
  let movedSubtotal=0,movedTax=0;
  for(const raw of lines as Record<string,unknown>[]){
    const item=await c.env.DB.prepare("SELECT * FROM order_items WHERE id=? AND order_id=?").bind(raw.item_id,sourceId).first<Record<string,unknown>>();
    if(!item) return reject(404,"NOT_FOUND","An item does not belong to the source bill");
    if(["void","removed"].includes(String(item.kitchen_status))||String(item.notes||"").startsWith("Free — ")||item.comp_reason)
      return reject(409,"ITEM_NOT_MOVABLE","Voided, comped or free-offer items cannot be moved");
    const quantity=raw.quantity===undefined?Number(item.quantity):Number(raw.quantity);
    if(quantity<1||quantity>Number(item.quantity)) return reject(400,"INVALID_QUANTITY","Move quantity exceeds the source line");
    const fraction=quantity/Number(item.quantity), sub=money(Number(item.subtotal||0)*fraction), tax=money(Number(item.tax_amount||0)*fraction);
    movedSubtotal+=sub;movedTax+=tax;
    if(quantity===Number(item.quantity)){
      statements.push(c.env.DB.prepare("UPDATE order_items SET order_id=? WHERE id=? AND order_id=?").bind(targetId,item.id,sourceId));
    }else{
      const newId=crypto.randomUUID();
      statements.push(c.env.DB.prepare("UPDATE order_items SET quantity=quantity-?,subtotal=ROUND(subtotal-?,2),tax_amount=ROUND(tax_amount-?,2) WHERE id=? AND order_id=?").bind(quantity,sub,tax,item.id,sourceId));
      statements.push(c.env.DB.prepare("INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,tax_components,hsn_sac,subtotal,notes,kitchen_status,status_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(newId,targetId,item.product_id,item.variant_id,item.kot_id,item.name,item.variant_name,quantity,item.unit_price,item.tax_rate,tax,item.tax_components,item.hsn_sac,sub,item.notes,item.kitchen_status,item.status_at,item.created_at));
    }
  }
  const results=await c.env.DB.batch(statements);
  if(results.some(x=>!x.success)){if(createdTarget) await c.env.DB.prepare("DELETE FROM orders WHERE id=? AND tenant_id=?").bind(targetId,tenantId).run();return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not move bill items"}},503);}
  const sourceTotals=await c.env.DB.prepare("SELECT COALESCE(SUM(subtotal),0) subtotal,COALESCE(SUM(tax_amount),0) tax FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed')").bind(sourceId).first<{subtotal:number;tax:number}>();
  const targetTotals=await c.env.DB.prepare("SELECT COALESCE(SUM(subtotal),0) subtotal,COALESCE(SUM(tax_amount),0) tax FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed')").bind(targetId).first<{subtotal:number;tax:number}>();
  const srcSub=Number(sourceTotals?.subtotal||0),srcTax=Number(sourceTotals?.tax||0),tgtSub=Number(targetTotals?.subtotal||0),tgtTax=Number(targetTotals?.tax||0);
  const updates=await c.env.DB.batch([
    c.env.DB.prepare("UPDATE orders SET subtotal=?,tax_amount=?,total_amount=MAX(0,?-?+?),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(srcSub,srcTax,srcSub,Number(source.discount_amount||0),srcTax,sourceId,tenantId),
    c.env.DB.prepare("UPDATE orders SET subtotal=?,tax_amount=?,total_amount=MAX(0,?-?+?),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(tgtSub,tgtTax,tgtSub,Number(target.discount_amount||0),tgtTax,targetId,tenantId)
  ]);
  if(updates.some(x=>!x.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Items moved but bill totals could not be recalculated"}},503);
  const remaining=await c.env.DB.prepare("SELECT COUNT(*) count FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed') AND NOT (unit_price=0 AND COALESCE(notes,'') LIKE 'Free — %')").bind(sourceId).first<{count:number}>();
  if(Number(remaining?.count||0)===0){
    await c.env.DB.prepare("UPDATE orders SET status='merged',cancel_reason=?,subtotal=0,tax_amount=0,total_amount=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind("All items moved to bill "+String(target.bill_label||target.code||targetId),sourceId,tenantId).run();
    if(source.table_id) await c.env.DB.prepare("UPDATE tables SET status='free',current_order_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND NOT EXISTS(SELECT 1 FROM orders WHERE tenant_id=? AND table_id=? AND id<>? AND status IN ('pending','open','preparing','ready'))")
      .bind(source.table_id,tenantId,tenantId,source.table_id,sourceId).run();
  }
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.split','order',?,?,CURRENT_TIMESTAMP)")
    .bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,sourceId,"Moved "+lines.length+" item line(s) to bill "+String(target.bill_label||target.code||targetId)).run();
  const [freshSource,freshTarget]=await Promise.all([
    c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(sourceId,tenantId).first(),
    c.env.DB.prepare("SELECT * FROM orders WHERE id=? AND tenant_id=?").bind(targetId,tenantId).first()
  ]);
  return c.json({success:true,source:freshSource,target:freshTarget,moved_lines:lines.length,moved_subtotal:movedSubtotal,moved_tax:movedTax});
});


// Review incoming online orders and customer payment claims. These routes intentionally
// keep all reads/writes tenant-scoped and fail closed when a bill is not in the expected state.
orders.post("/orders/:id/accept", requireBusinessPermission("orders.accept_online"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  if(!UUID_RE.test(id)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"}},400);
  const order=await c.env.DB.prepare("SELECT id,status,payment_status FROM orders WHERE id=? AND tenant_id=?")
    .bind(id,tenantId).first<{id:string;status:string;payment_status:string}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(order.status!=="placed") return c.json({success:false,error:{code:"ORDER_NOT_PENDING",message:"Only new online orders can be accepted"}},409);
  if(order.payment_status==="paid") return c.json({success:false,error:{code:"PAID_ORDER_REQUIRES_FINALIZATION",message:"A prepaid online order must be finalized through the billing service"}},409);

  const pending=await c.env.DB.prepare(`SELECT oi.id,oi.product_id,p.print_to_kitchen
    FROM order_items oi INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=?
    WHERE oi.order_id=? AND oi.kot_id IS NULL AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed')`)
    .bind(tenantId,id).all<{id:string;product_id:string;print_to_kitchen:number}>();
  if(!pending.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load online order items"}},503);
  const kitchen=pending.results.filter(x=>x.print_to_kitchen===1);
  const now=new Date().toISOString();
  let kotId:string|null=null;
  if(kitchen.length){
    const kotDate=new Intl.DateTimeFormat("en-CA", {timeZone:c.env.TIMEZONE || "Asia/Colombo"}).format(new Date());
    const counter=await c.env.DB.prepare("INSERT INTO tenant_counters (tenant_id,name,value) VALUES (?,?,1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=value+1 RETURNING value")
      .bind(tenantId,`kot:${kotDate}`).first<{value:number}>();
    if(!counter) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not allocate kitchen ticket number"}},503);
    kotId=crypto.randomUUID();
    const created=await c.env.DB.prepare("INSERT INTO kots (id,tenant_id,order_id,kot_no,status,created_at,updated_at) VALUES (?,?,?,?,'pending',?,?)")
      .bind(kotId,tenantId,id,counter.value,now,now).run();
    if(!created.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not create kitchen ticket"}},503);
    const ids=kitchen.map(x=>x.id);
    const updated=await c.env.DB.prepare(`UPDATE order_items SET kot_id=?,kitchen_status='pending',status_at=?
      WHERE order_id=? AND id IN (${ids.map(()=>"?").join(",")})`)
      .bind(kotId,now,id,...ids).run();
    if(!updated.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not send accepted items to kitchen"}},503);
  }
  const saved=await c.env.DB.prepare("UPDATE orders SET status='open',updated_at=? WHERE id=? AND tenant_id=? AND status='placed'")
    .bind(now,id,tenantId).run();
  if(!saved.success || (saved.meta?.changes??0)!==1) return c.json({success:false,error:{code:"ORDER_STATE_CHANGED",message:"Order changed while it was being accepted"}},409);
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.accept_online','order',?,?,?)")
    .bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,id,"Accepted online order",now).run();
  await sendOrderEmail({ DB:c.env.DB, RESEND_API_KEY:c.env.RESEND_API_KEY, EMAIL_FROM:c.env.EMAIL_FROM, tenantId, orderId:id, event:"accepted" });
  return c.json({success:true,order_id:id,status:"open",kot_id:kotId});
});

orders.post("/orders/:id/reject", requireBusinessPermission("orders.accept_online"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!UUID_RE.test(id)||!body||typeof body!=="object"||Array.isArray(body))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id or rejection payload"}},400);
  const reason=(body as Record<string,unknown>).reason;
  if(typeof reason!=="string"||!reason.trim()||reason.length>200)
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A rejection reason of at most 200 characters is required"}},400);
  const order=await c.env.DB.prepare("SELECT id,location_id,table_id,status,stock_deducted,customer_id,loyalty_points_redeemed,loyalty_points_earned,total_amount FROM orders WHERE id=? AND tenant_id=? LIMIT 1")
    .bind(id,tenantId).first<{id:string;location_id:string;table_id:string|null;status:string;stock_deducted:number;customer_id:string|null;loyalty_points_redeemed:number;loyalty_points_earned:number;total_amount:number}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(order.status!=="placed") return c.json({success:false,error:{code:"ORDER_NOT_PENDING",message:"Only new online orders can be rejected"}},409);
  const redemption=await c.env.DB.prepare("SELECT offer_id FROM offer_redemptions WHERE order_id=? AND tenant_id=?").bind(id,tenantId).first<{offer_id:string}>();
  const cancelled=await c.env.DB.prepare("UPDATE orders SET status='cancelled',cancel_reason=?,stock_deducted=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND status='placed'")
    .bind("Rejected: "+reason.trim(),id,tenantId).run();
  if(!cancelled.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not reject online order"}},503);
  if((cancelled.meta?.changes??0)!==1) return c.json({success:false,error:{code:"ORDER_STATE_CHANGED",message:"Order changed while it was being rejected"}},409);
  const statements:D1PreparedStatement[]=[
    c.env.DB.prepare("UPDATE tables SET status='free',current_order_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND current_order_id=?")
      .bind(order.table_id,tenantId,id),
    c.env.DB.prepare("UPDATE kots SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND tenant_id=? AND status!='served'")
      .bind(id,tenantId),
  ];
  if(order.stock_deducted){
    statements.push(c.env.DB.prepare(`INSERT INTO inventory_logs (id,tenant_id,product_id,location_id,quantity_change,reason,note,order_id,created_at)
      SELECT lower(hex(randomblob(16))),?,oi.product_id,?,SUM(oi.quantity),'return','Rejected online order',?,CURRENT_TIMESTAMP
      FROM order_items oi INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=?
      WHERE oi.order_id=? AND p.track_stock=1 AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed')
      GROUP BY oi.product_id`).bind(tenantId,order.location_id,id,tenantId,id));
  }
  if(redemption){
    statements.push(c.env.DB.prepare("UPDATE offers SET uses_count=MAX(0,uses_count-1),updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(redemption.offer_id,tenantId));
    statements.push(c.env.DB.prepare("DELETE FROM offer_redemptions WHERE order_id=? AND tenant_id=?").bind(id,tenantId));
  }
  const results=await c.env.DB.batch(statements);
  if(results.some(result=>!result.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not reject online order"}},503);
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.reject_online','order',?,?,CURRENT_TIMESTAMP)")
    .bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,id,"Rejected online order: "+reason.trim()).run();
  await sendOrderEmail({ DB:c.env.DB, RESEND_API_KEY:c.env.RESEND_API_KEY, EMAIL_FROM:c.env.EMAIL_FROM, tenantId, orderId:id, event:"rejected", reason:reason.trim() });
  return c.json({success:true,order_id:id,status:"cancelled",cancel_reason:"Rejected: "+reason.trim()});
});

orders.post("/orders/:id/payment-claim/reject", requireBusinessPermission("orders.pay"), async (c) => {
  const tenantId=c.get("businessPrincipal").tenantId;
  const id=c.req.param("id");
  const body=await c.req.json<unknown>().catch(()=>({}));
  if(!UUID_RE.test(id)||!body||typeof body!=="object"||Array.isArray(body))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order or review payload"}},400);
  const reason=(body as Record<string,unknown>).reason;
  if(reason!==undefined&&reason!==null&&(typeof reason!=="string"||reason.length>200))
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Reason must be at most 200 characters"}},400);
  const order=await c.env.DB.prepare("SELECT id,payment_claim,notes FROM orders WHERE id=? AND tenant_id=?")
    .bind(id,tenantId).first<{id:string;payment_claim:string|null;notes:string|null}>();
  if(!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(!order.payment_claim) return c.json({success:false,error:{code:"NO_PAYMENT_CLAIM",message:"No payment claim to reject"}},409);
  const note="UPI payment not received"+(typeof reason==="string"&&reason.trim()?": "+reason.trim():"");
  const saved=await c.env.DB.prepare("UPDATE orders SET payment_claim=NULL,notes=CASE WHEN COALESCE(notes,'')='' THEN ? ELSE notes || char(10) || ? END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND payment_claim IS NOT NULL")
    .bind(note,note,id,tenantId).run();
  if(!saved.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not reject payment claim"}},503);
  if((saved.meta?.changes??0)!==1) return c.json({success:false,error:{code:"CLAIM_STATE_CHANGED",message:"Payment claim changed; reload the order"}},409);
  await c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,'order.claim_rejected','order',?,?,CURRENT_TIMESTAMP)")
    .bind(crypto.randomUUID(),tenantId,c.get("businessPrincipal").staffId,id,"Rejected UPI payment claim").run();
  return c.json({success:true,order_id:id,payment_claim:null,notes:order.notes?order.notes+"\n"+note:note});
});

export default orders;
