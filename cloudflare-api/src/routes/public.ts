import { Hono } from "hono";

type PublicEnv = { Bindings: { DB: D1Database; CACHE?: KVNamespace } };
const routes = new Hono<PublicEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (value: unknown) => Number(Number(value || 0).toFixed(2));

/**
 * Public customer menu and QR table lookup.
 * These routes deliberately expose only active, channel-eligible catalogue fields.
 * Public order submission creates a pending order only. It never records a payment;
 * UPI claims remain unverified until staff confirms receipt through the authenticated API.
 */
routes.get("/public/:tenantId/menu", async (c) => {
  const tenantId = c.req.param("tenantId");
  const channel = c.req.query("channel") || "ONLINE";
  if (!UUID_RE.test(tenantId) || !["ONLINE", "QR"].includes(channel)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid business or sales channel" } }, 400);
  }

  const settings = await c.env.DB.prepare(`
    SELECT business_name,address,phone,currency_symbol,prices_include_tax,fssai,
      store_enabled,qr_ordering_enabled,qr_payment_mode,upi_id
    FROM business_settings WHERE tenant_id=? LIMIT 1
  `).bind(tenantId).first<Record<string, unknown>>();
  if (!settings) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Business not found" } }, 404);
  if (channel === "ONLINE" && Number(settings.store_enabled) !== 1) {
    return c.json({ success: false, error: { code: "CHANNEL_DISABLED", message: "Online ordering is not available right now" } }, 403);
  }
  if (channel === "QR" && Number(settings.qr_ordering_enabled) !== 1) {
    return c.json({ success: false, error: { code: "CHANNEL_DISABLED", message: "Table ordering is not available right now" } }, 403);
  }

  const channelRow = await c.env.DB.prepare(
    "SELECT enabled,price_adjust_pct FROM sales_channels WHERE tenant_id=? AND code=? LIMIT 1",
  ).bind(tenantId, channel).first<{ enabled: number; price_adjust_pct: number }>();
  if (channelRow && Number(channelRow.enabled) !== 1) {
    return c.json({ success: false, error: { code: "CHANNEL_DISABLED", message: "This ordering channel is currently disabled" } }, 403);
  }
  const adjustment = Number(channelRow?.price_adjust_pct || 0);
  const [categories, products] = await Promise.all([
    c.env.DB.prepare(`SELECT id,name FROM product_categories WHERE tenant_id=? AND is_active=1 ORDER BY sort_order,name COLLATE NOCASE`)
      .bind(tenantId).all<{ id: string; name: string }>(),
    c.env.DB.prepare(`SELECT id,name,description,base_price,category_id,is_veg,channel_prices
      FROM products WHERE tenant_id=? AND is_active=1 ORDER BY sort_order,name COLLATE NOCASE`)
      .bind(tenantId).all<Record<string, unknown>>(),
  ]);
  if (!categories.success || !products.success) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load the public menu" } }, 503);
  }

  const productIds = products.results.map((p) => String(p.id));
  const variantsByProduct = new Map<string, Array<{ id: string; name: string; price: number }>>();
  if (productIds.length) {
    const placeholders = productIds.map(() => "?").join(",");
    const variants = await c.env.DB.prepare(`SELECT v.id,v.product_id,v.variant_name,v.price_modifier
      FROM product_variants v INNER JOIN products p ON p.id=v.product_id
      WHERE p.tenant_id=? AND p.is_active=1 AND v.is_active=1 AND v.product_id IN (${placeholders})
      ORDER BY v.sort_order,v.variant_name`).bind(tenantId, ...productIds)
      .all<{ id: string; product_id: string; variant_name: string; price_modifier: number }>();
    if (!variants.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load menu options" } }, 503);
    for (const variant of variants.results) {
      const list = variantsByProduct.get(variant.product_id) || [];
      list.push({ id: variant.id, name: variant.variant_name, price: money(Number(variant.price_modifier)) });
      variantsByProduct.set(variant.product_id, list);
    }
  }

  const visibleProducts = products.results.flatMap((product) => {
    let channelPrices: Record<string, { price?: number; available?: boolean }> = {};
    try { channelPrices = product.channel_prices ? JSON.parse(String(product.channel_prices)) : {}; } catch { channelPrices = {}; }
    const override = channelPrices[channel] || {};
    if (override.available === false) return [];
    const base = override.price !== undefined ? Number(override.price) : Number(product.base_price) * (1 + adjustment / 100);
    const options = (variantsByProduct.get(String(product.id)) || []).map((variant) => ({
      ...variant, price: money(base + variant.price),
    }));
    return [{
      id: String(product.id), name: String(product.name), description: product.description ?? null,
      price: money(base), category_id: product.category_id ?? null,
      is_veg: product.is_veg == null ? null : Number(product.is_veg) === 1,
      variants: options,
    }];
  });

  const mode = String(settings.qr_payment_mode || "counter");
  const upiEnabled = ["upi", "both"].includes(mode) && Boolean(settings.upi_id);
  return c.json({
    business: {
      name: settings.business_name, address: settings.address, phone: settings.phone,
      currency_symbol: settings.currency_symbol || "Rs.", prices_include_tax: Number(settings.prices_include_tax) === 1,
      fssai: settings.fssai,
    },
    ordering: {
      store: Number(settings.store_enabled) === 1,
      qr: Number(settings.qr_ordering_enabled) === 1,
      qr_payment: {
        counter: ["counter", "both"].includes(mode), upi: upiEnabled,
        upi_id: upiEnabled ? settings.upi_id : null, payee_name: settings.business_name,
      },
    },
    categories: categories.results,
    products: visibleProducts,
  });
});

routes.get("/public/:tenantId/tables/:tableId", async (c) => {
  const tenantId = c.req.param("tenantId");
  const tableId = c.req.param("tableId");
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(tableId)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid business or table id" } }, 400);
  }
  const table = await c.env.DB.prepare(`SELECT id,table_number FROM tables
    WHERE id=? AND tenant_id=? AND is_active=1 LIMIT 1`).bind(tableId, tenantId)
    .first<{ id: string; table_number: string }>();
  if (!table) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Table not found" } }, 404);
  return c.json(table);
});


const PHONE_RE = /^\\+?[0-9][0-9\\s().-]{5,30}$/;
const PAYMENT_NOTES = ["Will pay at the counter", "Will pay by UPI"];

async function rateLimit(c: Parameters<Parameters<typeof routes.post>[1]>[0], key: string, max: number) {
  const cache = c.env.CACHE;
  if (!cache) return true;
  const current = Number(await cache.get(key) || 0);
  if (current >= max) return false;
  await cache.put(key, String(current + 1), { expirationTtl: 300 });
  return true;
}

function publicOrderPayload(order: Record<string, unknown>, items: Record<string, unknown>[], settings: Record<string, unknown>, tableLabel: string | null = null) {
  const mode = String(settings.qr_payment_mode || "counter");
  const upi = ["upi", "both"].includes(mode) && Boolean(settings.upi_id);
  const due = Number(order.total_amount || 0);
  return {
    id: order.id, code: order.code, status: order.status, payment_status: order.payment_status,
    total_amount: due, balance_due: due, token_no: order.token_no ?? null, bill_label: order.bill_label ?? null,
    payment_claim: order.payment_claim ? (typeof order.payment_claim === "string" ? JSON.parse(String(order.payment_claim)) : order.payment_claim) : null,
    payment_options: { counter: ["counter", "both"].includes(mode), upi, upi_id: upi ? settings.upi_id : null, payee_name: settings.business_name },
    upi_link: null,
    items: items.map((item) => ({ name: item.name, variant_name: item.variant_name ?? null, quantity: item.quantity, price: item.unit_price, line_total: item.subtotal, status: item.kitchen_status ?? null })),
    subtotal: order.subtotal, tax_amount: order.tax_amount, discount_amount: order.discount_amount,
    table_label: tableLabel,
  };
}

routes.post("/public/:tenantId/orders", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!UUID_RE.test(tenantId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid business id"}},400);
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A JSON object is required"}},400);
  const input = body as Record<string,unknown>;
  const id = input.id, source = input.source, orderType = input.order_type;
  const name = input.customer_name, phone = input.customer_phone, items = input.items;
  const tableId = input.table_id ?? null, payment = input.payment ?? "counter";
  if (typeof id !== "string" || !UUID_RE.test(id) || !["QR","ONLINE"].includes(String(source)) ||
      !["DINE_IN","TAKEAWAY","DELIVERY"].includes(String(orderType)) ||
      typeof name !== "string" || !name.trim() || name.trim().length > 80 ||
      typeof phone !== "string" || !PHONE_RE.test(phone.trim()) ||
      !Array.isArray(items) || items.length < 1 || items.length > 50 ||
      (input.delivery_address !== undefined && input.delivery_address !== null && (typeof input.delivery_address !== "string" || input.delivery_address.length > 500)) ||
      (input.notes !== undefined && input.notes !== null && (typeof input.notes !== "string" || input.notes.length > 300)) ||
      (tableId !== null && (typeof tableId !== "string" || !UUID_RE.test(tableId))) ||
      !["counter","upi"].includes(String(payment))) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid public order details"}},400);
  }
  const channel = String(source);
  if (channel === "QR" && (!tableId || orderType !== "DINE_IN")) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"QR orders must be linked to a table"}},400);
  if (channel === "ONLINE" && tableId !== null) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Online orders cannot specify a table"}},400);
  if (orderType === "DELIVERY" && (typeof input.delivery_address !== "string" || !input.delivery_address.trim())) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Delivery address is required"}},400);

  const phoneKey = encodeURIComponent(phone.replace(/[\\s().-]/g,""));
  const ipKey = encodeURIComponent(c.req.header("cf-connecting-ip") || "unknown");
  if (!(await rateLimit(c, "public-order:phone:"+tenantId+":"+phoneKey, 10)) ||
      !(await rateLimit(c, "public-order:ip:"+tenantId+":"+ipKey, 100))) {
    return c.json({success:false,error:{code:"RATE_LIMITED",message:"Too many order attempts. Please try again later."}},429);
  }

  const settings = await c.env.DB.prepare("SELECT business_name,store_enabled,qr_ordering_enabled,qr_payment_mode,upi_id FROM business_settings WHERE tenant_id=? LIMIT 1")
    .bind(tenantId).first<Record<string,unknown>>();
  if (!settings) return c.json({success:false,error:{code:"NOT_FOUND",message:"Business not found"}},404);
  if (channel === "ONLINE" && Number(settings.store_enabled)!==1) return c.json({success:false,error:{code:"CHANNEL_DISABLED",message:"Online ordering is unavailable"}},403);
  if (channel === "QR" && Number(settings.qr_ordering_enabled)!==1) return c.json({success:false,error:{code:"CHANNEL_DISABLED",message:"QR ordering is unavailable"}},403);
  const mode=String(settings.qr_payment_mode||"counter"), upiEnabled=["upi","both"].includes(mode)&&Boolean(settings.upi_id);
  if (channel==="QR" && (payment==="upi"?!upiEnabled:!["counter","both"].includes(mode))) return c.json({success:false,error:{code:"PAYMENT_METHOD_UNAVAILABLE",message:"This payment method is not enabled"}},400);

  const existing=await c.env.DB.prepare("SELECT id,code,status,payment_status,total_amount,token_no,bill_label,payment_claim,subtotal,tax_amount,discount_amount FROM orders WHERE id=? AND tenant_id=?")
    .bind(id,tenantId).first<Record<string,unknown>>();
  if(existing){
    const savedItems=await c.env.DB.prepare("SELECT name,variant_name,quantity,unit_price,subtotal,kitchen_status FROM order_items WHERE order_id=? ORDER BY created_at,id").bind(id).all<Record<string,unknown>>();
    return c.json(publicOrderPayload(existing,savedItems.results,settings),200);
  }

  const channelRow=await c.env.DB.prepare("SELECT enabled,price_adjust_pct FROM sales_channels WHERE tenant_id=? AND code=? LIMIT 1").bind(tenantId,channel).first<{enabled:number;price_adjust_pct:number}>();
  if(!channelRow || channelRow.enabled!==1) return c.json({success:false,error:{code:"CHANNEL_DISABLED",message:"This sales channel is unavailable"}},403);
  let locationId:string, tableLabel:string|null=null;
  if(tableId){
    const table=await c.env.DB.prepare("SELECT id,location_id,table_number FROM tables WHERE id=? AND tenant_id=? AND is_active=1 LIMIT 1").bind(tableId,tenantId).first<{id:string;location_id:string;table_number:string}>();
    if(!table) return c.json({success:false,error:{code:"NOT_FOUND",message:"Table not found"}},404);
    locationId=table.location_id; tableLabel=table.table_number;
  } else {
    const location=await c.env.DB.prepare("SELECT id FROM locations WHERE tenant_id=? ORDER BY created_at,id LIMIT 1").bind(tenantId).first<{id:string}>();
    if(!location) return c.json({success:false,error:{code:"LOCATION_NOT_FOUND",message:"Business location is unavailable"}},503);
    locationId=location.id;
  }

  const lines:Array<{id:string;product_id:string;variant_id:string|null;name:string;variant_name:string|null;quantity:number;unit_price:number;subtotal:number;notes:string|null}>=[];
  let subtotal=0;
  for(const raw of items){
    if(!raw || typeof raw!=="object" || Array.isArray(raw)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order item"}},400);
    const item=raw as Record<string,unknown>;
    if(typeof item.product_id!=="string" || !UUID_RE.test(item.product_id) || !Number.isSafeInteger(item.quantity) || Number(item.quantity)<1 || Number(item.quantity)>9999 ||
      (item.variant_id!==undefined && item.variant_id!==null && (typeof item.variant_id!=="string" || !UUID_RE.test(item.variant_id))) ||
      (item.notes!==undefined && item.notes!==null && (typeof item.notes!=="string" || item.notes.length>300))) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid product, variant or quantity"}},400);
    const product=await c.env.DB.prepare("SELECT id,name,base_price,channel_prices,is_active FROM products WHERE id=? AND tenant_id=?").bind(item.product_id,tenantId).first<{id:string;name:string;base_price:number;channel_prices:string|null;is_active:number}>();
    if(!product || product.is_active!==1) return c.json({success:false,error:{code:"PRODUCT_UNAVAILABLE",message:"A selected product is no longer available"}},409);
    let overrides:Record<string,{price?:number;available?:boolean}>={};
    try{overrides=product.channel_prices?JSON.parse(product.channel_prices):{};}catch{return c.json({success:false,error:{code:"MENU_UNAVAILABLE",message:"Product channel pricing is invalid"}},503);}
    const override=overrides[channel]||{};
    if(override.available===false) return c.json({success:false,error:{code:"PRODUCT_UNAVAILABLE",message:"A selected product is unavailable on this channel"}},409);
    let unit=override.price!==undefined?Number(override.price):Number(product.base_price)*(1+Number(channelRow.price_adjust_pct||0)/100);
    let variantId:string|null=null,variantName:string|null=null;
    if(item.variant_id){
      const variant=await c.env.DB.prepare("SELECT id,variant_name,price_modifier FROM product_variants WHERE id=? AND product_id=? AND is_active=1").bind(item.variant_id,product.id).first<{id:string;variant_name:string;price_modifier:number}>();
      if(!variant) return c.json({success:false,error:{code:"VARIANT_UNAVAILABLE",message:"A selected option is unavailable"}},409);
      variantId=variant.id;variantName=variant.variant_name;unit+=Number(variant.price_modifier);
    }
    unit=money(unit);
    const quantity=Number(item.quantity), lineTotal=money(unit*quantity);
    subtotal=money(subtotal+lineTotal);
    lines.push({id:crypto.randomUUID(),product_id:product.id,variant_id:variantId,name:product.name,variant_name:variantName,quantity,unit_price:unit,subtotal:lineTotal,notes:(item.notes as string|null)??null});
  }
  const now=new Date().toISOString(), code="PUB-"+id.replace(/-/g,"").slice(0,12).toUpperCase();
  const paymentNote=payment==="upi"?"Will pay by UPI":"Will pay at the counter";
  const notes=[typeof input.notes==="string"?input.notes.trim():"",paymentNote].filter(Boolean).join("\\n");
  const orderStatement=c.env.DB.prepare("INSERT INTO orders (id,tenant_id,location_id,table_id,code,type,channel,status,payment_status,customer_name,customer_phone,delivery_address,notes,subtotal,discount_amount,tax_amount,total_amount,created_at,updated_at,bill_label) VALUES (?,?,?,?,?,?,?,'placed','unpaid',?,?,?,?,?,0,0,?,?,?,?)")
    .bind(id,tenantId,locationId,tableId,code,channel==="QR"?"dine_in":String(orderType).toLowerCase(),channel,name.trim(),phone.trim(),input.delivery_address??null,notes,subtotal,subtotal,now,now,channel==="QR"?name.trim().split(/\\s+/)[0].slice(0,20):null);
  const statements=[orderStatement,...lines.map(line=>c.env.DB.prepare("INSERT INTO order_items (id,order_id,product_id,variant_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status,created_at) VALUES (?,?,?,?,?,?,?,?,0,0,?,?,NULL,?)")
    .bind(line.id,id,line.product_id,line.variant_id,line.name,line.variant_name,line.quantity,line.unit_price,line.subtotal,line.notes,now))];
  const saved=await c.env.DB.batch(statements);
  if(saved.some(x=>!x.success)) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not place order. Retry using the same order id."}},503);
  const order={id,code,status:"placed",payment_status:"unpaid",total_amount:subtotal,token_no:null,bill_label:channel==="QR"?name.trim().split(/\\s+/)[0].slice(0,20):null,payment_claim:null,subtotal,tax_amount:0,discount_amount:0};
  return c.json(publicOrderPayload(order,lines.map(line=>({...line,kitchen_status:null})),settings,tableLabel),201);
});

routes.get("/public/:tenantId/orders/:orderId", async (c) => {
  const {tenantId,orderId}=c.req.param();
  if(!UUID_RE.test(tenantId)||!UUID_RE.test(orderId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid business or order id"}},400);
  const [settings,order,items]=await Promise.all([
    c.env.DB.prepare("SELECT business_name,qr_payment_mode,upi_id FROM business_settings WHERE tenant_id=?").bind(tenantId).first<Record<string,unknown>>(),
    c.env.DB.prepare("SELECT id,code,status,payment_status,total_amount,token_no,bill_label,payment_claim,subtotal,tax_amount,discount_amount FROM orders WHERE id=? AND tenant_id=?").bind(orderId,tenantId).first<Record<string,unknown>>(),
    c.env.DB.prepare("SELECT name,variant_name,quantity,unit_price,subtotal,kitchen_status FROM order_items WHERE order_id=? ORDER BY created_at,id").bind(orderId).all<Record<string,unknown>>(),
  ]);
  if(!settings||!order) return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(!items.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load order"}},503);
  return c.json(publicOrderPayload(order,items.results,settings));
});

routes.post("/public/:tenantId/orders/:orderId/payment-claim", async (c) => {
  const {tenantId,orderId}=c.req.param();
  if(!UUID_RE.test(tenantId)||!UUID_RE.test(orderId)) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid business or order id"}},400);
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!body||typeof body!=="object"||Array.isArray(body)||((body as Record<string,unknown>).reference!==undefined && (typeof (body as Record<string,unknown>).reference!=="string" || String((body as Record<string,unknown>).reference).length>40))) return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid payment reference"}},400);
  const settings=await c.env.DB.prepare("SELECT qr_payment_mode,upi_id FROM business_settings WHERE tenant_id=?").bind(tenantId).first<{qr_payment_mode:string;upi_id:string|null}>();
  if(!settings||!["upi","both"].includes(settings.qr_payment_mode||"counter")||!settings.upi_id) return c.json({success:false,error:{code:"PAYMENT_METHOD_UNAVAILABLE",message:"UPI claims are not enabled"}},403);
  const order=await c.env.DB.prepare("SELECT id,channel,table_id,status,payment_status,total_amount,payment_claim FROM orders WHERE id=? AND tenant_id=?").bind(orderId,tenantId).first<{id:string;channel:string;table_id:string|null;status:string;payment_status:string;total_amount:number;payment_claim:string|null}>();
  if(!order||order.channel!=="QR"||!order.table_id) return c.json({success:false,error:{code:"NOT_FOUND",message:"QR order not found"}},404);
  if(!["placed","open"].includes(order.status)||order.payment_status==="paid") return c.json({success:false,error:{code:"ORDER_CLOSED",message:"This bill is no longer awaiting payment"}},409);
  if(order.payment_claim) return c.json({success:false,error:{code:"CLAIM_EXISTS",message:"A payment claim is already awaiting staff confirmation"}},409);
  const claim={method:"UPI",amount:Number(order.total_amount),reference:typeof (body as Record<string,unknown>).reference==="string"?String((body as Record<string,unknown>).reference).trim()||null:null,at:new Date().toISOString()};
  const result=await c.env.DB.prepare("UPDATE orders SET payment_claim=?,updated_at=? WHERE id=? AND tenant_id=? AND payment_claim IS NULL AND status IN ('placed','open')")
    .bind(JSON.stringify(claim),claim.at,orderId,tenantId).run();
  if(!result.success) return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not submit payment claim"}},503);
  if((result.meta?.changes??0)!==1) return c.json({success:false,error:{code:"CLAIM_EXISTS",message:"A payment claim is already awaiting confirmation"}},409);
  return c.json({success:true,payment_claim:claim});
});

export default routes;
