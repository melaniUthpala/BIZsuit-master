import { Hono } from "hono";
import { requireBusinessAuth, type BusinessAuthEnv } from "../lib/business-auth";
import { evaluateOfflineOffer } from "../lib/offline-offers";
import { validateDeliveryInput } from "../lib/order-validation";

const sync = new Hono<BusinessAuthEnv>();
sync.use("/sync", requireBusinessAuth);
sync.use("/sync/*", requireBusinessAuth);

type Row = Record<string, unknown>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const MAX_CUSTOMERS = 2000;

/**
 * Authenticated offline snapshot/delta pull.
 * The client sends the server_time returned by its previous pull. A five-second
 * overlap avoids losing updates when client and Worker clocks differ.
 */
sync.post("/sync/pull", async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => ({}));
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  }
  const rawSince = (body as Record<string, unknown>).since;
  let since: string | null = null;
  if (rawSince !== undefined && rawSince !== null) {
    if (typeof rawSince !== "string" || !Number.isFinite(Date.parse(rawSince))) {
      return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "since must be a valid ISO timestamp" } }, 400);
    }
    since = new Date(Date.parse(rawSince) - 5000).toISOString();
  }
  const serverTime = new Date().toISOString();
  const delta = since ? " AND updated_at > ?" : "";
  const bindTenant = (sql: string) => c.env.DB.prepare(sql).bind(...(since ? [tenantId, since] : [tenantId]));

  const [settings, channels, categories, products, tables, brands, customers, taxClasses] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM business_settings WHERE tenant_id=? LIMIT 1").bind(tenantId).first<Row>(),
    c.env.DB.prepare("SELECT code,name,enabled,commission_pct,price_adjust_pct,auto_accept,updated_at FROM sales_channels WHERE tenant_id=? ORDER BY code").bind(tenantId).all<Row>(),
    bindTenant(`SELECT id,name,sort_order,is_active,updated_at FROM product_categories WHERE tenant_id=?${delta} ORDER BY sort_order,name`).all<Row>(),
    bindTenant(`SELECT * FROM products WHERE tenant_id=?${delta} ORDER BY sort_order,name`).all<Row>(),
    bindTenant(`SELECT id,location_id,table_number,section,capacity,status,current_order_id,assigned_staff_id,is_active,updated_at FROM tables WHERE tenant_id=?${delta} ORDER BY table_number`).all<Row>(),
    bindTenant(`SELECT id,name,is_active,updated_at FROM brands WHERE tenant_id=?${delta} ORDER BY name`).all<Row>(),
    c.env.DB.prepare(`SELECT id,name,phone,email,notes,marketing_opt_in,points,total_spent,visits,last_visit_at,created_at,updated_at
      FROM customers WHERE tenant_id=?${delta} ORDER BY updated_at DESC LIMIT ${MAX_CUSTOMERS}`)
      .bind(...(since ? [tenantId, since] : [tenantId])).all<Row>(),
    c.env.DB.prepare(`SELECT id,name,code,hsn_sac,is_active,updated_at FROM tax_classes WHERE tenant_id=? ORDER BY name`).bind(tenantId).all<Row>(),
  ]);
  const required = [channels,categories,products,tables,brands,customers,taxClasses];
  if (required.some((result) => !result.success)) {
    return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not build offline snapshot" } }, 503);
  }
  if (!settings) return c.json({ success: false, error: { code: "SETTINGS_NOT_FOUND", message: "Business settings are unavailable" } }, 503);

  // Select variants through the same tenant-scoped product query instead of building
  // an IN (?, ?, ...) list. Large catalogues can exceed SQLite/D1 bind-variable limits.
  const variantResult = await c.env.DB.prepare(`SELECT v.id,v.product_id,v.variant_name,v.price_modifier,v.sort_order
    FROM product_variants v INNER JOIN products p ON p.id=v.product_id
    WHERE p.tenant_id=? AND v.is_active=1${since ? " AND p.updated_at > ?" : ""} ORDER BY v.sort_order,v.variant_name`)
    .bind(...(since ? [tenantId, since] : [tenantId])).all<Row>();
  if (!variantResult.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load product variants" } }, 503);
  const variantsByProduct = new Map<string, Array<{id:string;name:string;price:number}>>();
  const productPrices = new Map(products.results.map((product) => [String(product.id), Number(product.base_price)]));
  for (const variant of variantResult.results) {
    const key = String(variant.product_id);
    const basePrice = productPrices.get(key) ?? 0;
    const list = variantsByProduct.get(key) || [];
    list.push({
      id: String(variant.id),
      name: String(variant.variant_name ?? ""),
      price: money(basePrice + Number(variant.price_modifier || 0)),
    });
    variantsByProduct.set(key, list);
  }

  // Tax classes are tenant-scoped; join rates to their parent classes so this query
  // also remains safe when a business has many tax classes.
  const rateResult = await c.env.DB.prepare(`SELECT r.id,r.tax_class_id,r.effective_from,r.components,r.total_rate,r.note,r.source
    FROM tax_class_rates r INNER JOIN tax_classes tc ON tc.id=r.tax_class_id
    WHERE tc.tenant_id=? ORDER BY r.effective_from`)
    .bind(tenantId).all<Row>();
  if (!rateResult.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load tax rates" } }, 503);
  const rates = rateResult.results;
  const ratesByClass = new Map<string, Row[]>();
  for (const rate of rates) {
    const key = String(rate.tax_class_id);
    ratesByClass.set(key, [...(ratesByClass.get(key) || []), rate]);
  }

  return c.json({
    server_time: serverTime,
    full: since === null,
    settings,
    // Keep the sync payload byte-for-byte compatible with the regular catalog APIs.
    // D1 stores booleans as 0/1 and JSON columns as strings; neither may leak into
    // the app's typed cache as raw database values.
    channels: channels.results.map((row) => ({
      ...row,
      enabled: row.enabled === 1,
      auto_accept: row.auto_accept === 1,
      commission_pct: Number(row.commission_pct || 0),
      price_adjust_pct: Number(row.price_adjust_pct || 0),
    })),
    categories: categories.results.map((row) => ({
      ...row, sort_order: Number(row.sort_order || 0), is_active: row.is_active === 1,
    })),
    products: products.results.map((product) => {
      let channelPrices: Record<string, unknown> = {};
      try {
        const raw = product.channel_prices;
        channelPrices = raw && typeof raw === "string" ? JSON.parse(raw) as Record<string, unknown>
          : raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
      } catch { channelPrices = {}; }
      return {
        ...product,
        base_price: Number(product.base_price || 0),
        cost_price: product.cost_price == null ? null : Number(product.cost_price),
        tax_rate: product.tax_rate == null ? null : Number(product.tax_rate),
        channel_prices: channelPrices,
        is_veg: product.is_veg == null ? null : product.is_veg === 1,
        is_active: product.is_active === 1,
        print_to_kitchen: product.print_to_kitchen === 1,
        track_stock: product.track_stock === 1,
        variants: variantsByProduct.get(String(product.id)) || [],
      };
    }),
    tables: tables.results.map((row) => ({
      ...row,
      capacity: Number(row.capacity || 0),
      is_active: row.is_active === 1,
    })),
    brands: brands.results.map((row) => ({ ...row, is_active: row.is_active === 1 })),
    customers: customers.results.map((row) => ({
      ...row,
      marketing_opt_in: row.marketing_opt_in === 1,
      points: Number(row.points || 0),
      total_spent: Number(row.total_spent || 0),
      visits: Number(row.visits || 0),
    })),
    tax: {
      registration: settings.gst_registration,
      default_tax_class_id: settings.default_tax_class_id,
      classes: taxClasses.results.map((taxClass) => ({
        ...taxClass,
        is_active: taxClass.is_active === 1,
        rates: (ratesByClass.get(String(taxClass.id)) || []).map((rate) => ({
          ...rate, total_rate: Number(rate.total_rate || 0),
        })),
      })),
    },
  });
});


// Replays up to 200 client-ID'd offline POS orders. Repeated pushes are idempotent.
sync.post("/sync/push", async (c) => {
  const principal = c.get("businessPrincipal");
  const tenantId = principal.tenantId;
  const roleRow = await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=? LIMIT 1")
    .bind(tenantId, principal.role).first<{permissions:string}>();
  // Owners always have full access. A persisted legacy/custom roles row must never
  // narrow the owner's permissions or block a paid offline bill from syncing.
  let permissions: string[] = principal.role === "owner" ? ["*"] : [];
  if (principal.role !== "owner" && roleRow) {
    try {
      const parsed: unknown = JSON.parse(roleRow.permissions);
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
        return c.json({success:false,error:{code:"AUTH_UNAVAILABLE",message:"Permission data is invalid"}},503);
      }
      permissions = parsed as string[];
    } catch {
      return c.json({success:false,error:{code:"AUTH_UNAVAILABLE",message:"Permission data is invalid"}},503);
    }
  } else {
    permissions = principal.role === "owner" ? ["*"]
      : principal.role === "manager" || principal.role === "cashier"
        ? ["orders.create","payments.manage"] : principal.role === "waiter" ? ["orders.create"] : [];
  }
  const can = (permission:string) => permissions.includes("*") || permissions.includes(permission);
  if (!can("orders.create")) return c.json({success:false,error:{code:"FORBIDDEN",message:"You cannot create orders"}},403);

  const body = await c.req.json<unknown>().catch(() => null);
  const ordersInput = body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string,unknown>).orders : null;
  if (!Array.isArray(ordersInput) || ordersInput.length > 200) {
    return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Provide at most 200 offline orders"}},400);
  }

  const results: Array<Record<string,unknown>> = [];
  for (const raw of ordersInput) {
    const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string,unknown> : null;
    const id = input?.id;
    if (!input || typeof id !== "string" || !UUID_RE.test(id)) {
      results.push({id:null,status:"error",code:400,error:"Offline orders need a client-generated UUID"});
      continue;
    }
    try {
      const existing = await c.env.DB.prepare("SELECT id,code,status,payment_status,total_amount,invoice_no FROM orders WHERE id=? AND tenant_id=?")
        .bind(id,tenantId).first<Record<string,unknown>>();
      if (existing) { results.push({id,status:"ok",created:false,order:existing}); continue; }

      const typeMap: Record<string,string> = {DINE_IN:"dine_in",TAKEAWAY:"takeaway",DELIVERY:"delivery",RETAIL_WALKIN:"pickup"};
      const orderType = typeof input.order_type === "string" ? typeMap[input.order_type] : undefined;
      const channel = typeof input.channel === "string" ? input.channel.trim().toUpperCase() : "POS";
      const deliveryError = validateDeliveryInput({ ...input, order_type: input.order_type, channel });
      if (deliveryError) { results.push({id,status:"error",code:400,error:deliveryError}); continue; }
      const items = input.items;
      const payments = input.payments === undefined ? [] : input.payments;
      const redeemPointsValue: unknown = input.redeem_points === undefined ? 0 : input.redeem_points;
      const requestedOfferId = input.offer_id ?? null;
      const requestedOfferCode = input.offer_code ?? null;
      if (!orderType || !Array.isArray(items) || !items.length || items.length > 200 ||
          !Array.isArray(payments) || payments.length > 10 ||
          typeof redeemPointsValue !== "number" || !Number.isSafeInteger(redeemPointsValue) ||
          redeemPointsValue < 0 ||
          (requestedOfferId !== null && (typeof requestedOfferId !== "string" || !UUID_RE.test(requestedOfferId))) ||
          (requestedOfferCode !== null && (typeof requestedOfferCode !== "string" || requestedOfferCode.trim().length < 3 || requestedOfferCode.trim().length > 32)) ||
          (requestedOfferId !== null && requestedOfferCode !== null) ||
          (input.auto_offers !== undefined && typeof input.auto_offers !== "boolean")) {
        results.push({id,status:"error",code:400,error:"Invalid offline order, offer selection or loyalty point amount"});
        continue;
      }
      if ((requestedOfferId !== null || requestedOfferCode !== null) && !can("offers.apply")) {
        results.push({id,status:"error",code:403,error:"You do not have permission to apply offers"}); continue;
      }
      if ((redeemPointsValue > 0 || (input.discount !== undefined && input.discount !== null)) && !can("orders.discount")) {
        results.push({id,status:403,error:"You do not have permission to give discounts or redeem loyalty points"}); continue;
      }
      const redeemPoints: number = redeemPointsValue;
      if (payments.length && !can("payments.manage")) {
        results.push({id,status:"error",code:403,error:"You do not have permission to take payments"});
        continue;
      }
      const channelRow = await c.env.DB.prepare("SELECT code,enabled,price_adjust_pct,commission_pct FROM sales_channels WHERE tenant_id=? AND code=?")
        .bind(tenantId,channel).first<{code:string;enabled:number;price_adjust_pct:number;commission_pct:number}>();
      if (!channelRow || channelRow.enabled !== 1) {
        results.push({id,status:"error",code:400,error:"Sales channel is unavailable"}); continue;
      }
      const location = await c.env.DB.prepare("SELECT id FROM locations WHERE tenant_id=? ORDER BY created_at,id LIMIT 1").bind(tenantId).first<{id:string}>();
      if (!location) { results.push({id,status:"error",code:503,error:"Business location unavailable"}); continue; }

      const tableId = input.table_id ?? null;
      if (tableId !== null && (typeof tableId !== "string" || !UUID_RE.test(tableId))) {
        results.push({id,status:"error",code:400,error:"Invalid table_id"}); continue;
      }
      if (tableId) {
        const table = await c.env.DB.prepare("SELECT id,status FROM tables WHERE id=? AND tenant_id=? AND location_id=? AND is_active=1")
          .bind(tableId,tenantId,location.id).first<{id:string;status:string}>();
        if (!table || (table.status !== "free" && input.new_bill !== true)) {
          results.push({id,status:"error",code:409,error:"Table unavailable; use new_bill for a separate bill"}); continue;
        }
      }
      const customerId = input.customer_id ?? null;
      if (customerId !== null && (typeof customerId !== "string" || !UUID_RE.test(customerId) ||
          !await c.env.DB.prepare("SELECT id FROM customers WHERE id=? AND tenant_id=?").bind(customerId,tenantId).first())) {
        results.push({id,status:"error",code:404,error:"Customer not found in this business"}); continue;
      }
      const brandId = input.brand_id ?? null;
      if (brandId !== null && (typeof brandId !== "string" || !UUID_RE.test(brandId) ||
          !await c.env.DB.prepare("SELECT id FROM brands WHERE id=? AND tenant_id=?").bind(brandId,tenantId).first())) {
        results.push({id,status:"error",code:404,error:"Brand not found in this business"}); continue;
      }

      const lines: Array<{productId:string;categoryId:string|null;variantId:string|null;name:string;variantName:string|null;qty:number;price:number;rate:number;tax:number;subtotal:number;notes:string|null;kitchen:boolean}> = [];
      let subtotal = 0, taxAmount = 0, hasKitchen = false, badItem = false;
      for (const rawItem of items) {
        if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) { badItem=true; break; }
        const item = rawItem as Record<string,unknown>;
        if (typeof item.product_id !== "string" || !UUID_RE.test(item.product_id) ||
            !Number.isSafeInteger(item.quantity) || Number(item.quantity)<1 || Number(item.quantity)>9999 ||
            (item.variant_id !== undefined && item.variant_id !== null && (typeof item.variant_id!=="string" || !UUID_RE.test(item.variant_id)))) {
          badItem=true; break;
        }
        const product = await c.env.DB.prepare("SELECT id,name,base_price,tax_rate,category_id,print_to_kitchen,is_active FROM products WHERE id=? AND tenant_id=?")
          .bind(item.product_id,tenantId).first<{id:string;name:string;base_price:number;tax_rate:number|null;category_id:string|null;print_to_kitchen:number;is_active:number}>();
        if (!product || product.is_active!==1) { badItem=true; break; }
        let price = Number(product.base_price), variantId:string|null=null, variantName:string|null=null;
        if (item.variant_id) {
          const variant = await c.env.DB.prepare("SELECT id,variant_name,price_modifier FROM product_variants WHERE id=? AND product_id=? AND is_active=1")
            .bind(item.variant_id,product.id).first<{id:string;variant_name:string;price_modifier:number}>();
          if (!variant) { badItem=true; break; }
          variantId=variant.id; variantName=variant.variant_name; price+=Number(variant.price_modifier);
        }
        price=money(price*(1+Number(channelRow.price_adjust_pct||0)/100));
        // Match backend TaxResolver.for_product(): new bills are tax-free; keep legacy tax metadata out of new charges.
        const qty=Number(item.quantity), lineSubtotal=money(price*qty), rate=0, lineTax=0;
        subtotal=money(subtotal+lineSubtotal); taxAmount=money(taxAmount+lineTax);
        const kitchen=product.print_to_kitchen===1; hasKitchen ||= kitchen;
        lines.push({productId:product.id,categoryId:product.category_id,variantId,name:product.name,variantName,qty,price,rate,tax:lineTax,subtotal:lineSubtotal,notes:typeof item.notes==="string"?item.notes.slice(0,200):null,kitchen});
      }
      if (badItem) { results.push({id,status:"error",code:404,error:"One or more products or variants are unavailable"}); continue; }

      let chosenOffer: Record<string,unknown> | null = null;
      let offerDiscount = 0;
      let freeOfferLine: {productId:string;categoryId:string|null;variantId:string|null;name:string;variantName:string|null;qty:number;price:number;rate:number;tax:number;subtotal:number;notes:string|null;kitchen:boolean} | null = null;
      const autoOffers = input.auto_offers === true && can("offers.apply") && requestedOfferId === null && requestedOfferCode === null;
      if (requestedOfferId !== null || requestedOfferCode !== null || autoOffers) {
        const offerRows = await c.env.DB.prepare("SELECT * FROM offers WHERE tenant_id=? AND is_active=1 ORDER BY priority DESC,created_at")
          .bind(tenantId).all<Record<string,unknown>>();
        if (!offerRows.success) { results.push({id,status:503,error:"Could not load offers for offline billing"}); continue; }
        const candidates = offerRows.results;
        let selected: Record<string,unknown> | null = null;
        if (requestedOfferId !== null) selected = candidates.find(o => String(o.id) === requestedOfferId) || null;
        if (requestedOfferCode !== null) selected = candidates.find(o => typeof o.code === "string" && o.code.toUpperCase() === String(requestedOfferCode).trim().toUpperCase()) || null;
        if (!autoOffers && (requestedOfferId !== null || requestedOfferCode !== null) && !selected) {
          results.push({id,status:404,error:"The selected offer is not active or does not exist"}); continue;
        }
        const evaluateCandidate = async (offer: Record<string,unknown>) => {
          const needsVisits = offer.kind === "loyalty" && Number(offer.min_visits || 0) > 0;
          let visits = 0, redemptions = 0;
          if (customerId && needsVisits) {
            const windowDays = Number(offer.visits_window_days || 0);
            const visitQuery = windowDays > 0
              ? "SELECT COUNT(*) AS total FROM orders WHERE tenant_id=? AND customer_id=? AND status='completed' AND completed_at>=?"
              : "SELECT COUNT(*) AS total FROM orders WHERE tenant_id=? AND customer_id=? AND status='completed'";
            const visitValues = windowDays > 0
              ? [tenantId,customerId,new Date(Date.now()-windowDays*86400000).toISOString()]
              : [tenantId,customerId];
            const visitRow = await c.env.DB.prepare(visitQuery).bind(...visitValues).first<{total:number}>();
            visits = Number(visitRow?.total || 0);
          }
          if (customerId && offer.max_uses_per_customer !== null && offer.max_uses_per_customer !== undefined) {
            const redemptionRow = await c.env.DB.prepare("SELECT COUNT(*) AS total FROM offer_redemptions WHERE tenant_id=? AND offer_id=? AND customer_id=?")
              .bind(tenantId,String(offer.id),customerId).first<{total:number}>();
            redemptions = Number(redemptionRow?.total || 0);
          }
          return evaluateOfflineOffer(offer,{
            lines:lines.map(line=>({productId:line.productId,categoryId:line.categoryId,quantity:line.qty,amount:line.subtotal})),
            channel,orderType:input.order_type as string,customerId,visits,redemptions,
            code:requestedOfferCode===null?null:String(requestedOfferCode),requireCode:autoOffers,
            now:new Date(),timezone:c.env.TIMEZONE||"Asia/Colombo",
          });
        };
        if (selected) {
          const evaluation = await evaluateCandidate(selected);
          if (!evaluation.eligible) { results.push({id,status:400,error:"Offer can't be applied: "+(evaluation.reason||"Not eligible")}); continue; }
          chosenOffer = selected; offerDiscount = evaluation.discount;
          if (evaluation.freeProductId) {
            const free = await c.env.DB.prepare("SELECT id,name,category_id,print_to_kitchen,is_active FROM products WHERE id=? AND tenant_id=?")
              .bind(evaluation.freeProductId,tenantId).first<{id:string;name:string;category_id:string|null;print_to_kitchen:number;is_active:number}>();
            if (!free || free.is_active !== 1) { results.push({id,status:400,error:"The free item for this offer is no longer available"}); continue; }
            freeOfferLine={productId:free.id,categoryId:free.category_id,variantId:null,name:free.name,variantName:null,qty:evaluation.freeQuantity,price:0,rate:0,tax:0,subtotal:0,notes:"Free — "+String(selected.name),kitchen:free.print_to_kitchen===1};
          }
        } else if (autoOffers) {
          const evaluated = [];
          for (const offer of candidates) if (Number(offer.auto_apply)===1) {
            const evaluation = await evaluateCandidate(offer);
            if (evaluation.eligible) evaluated.push({offer,evaluation});
          }
          evaluated.sort((a,b)=>b.evaluation.discount-a.evaluation.discount);
          if (evaluated.length) {
            chosenOffer=evaluated[0].offer; offerDiscount=evaluated[0].evaluation.discount;
            if (evaluated[0].evaluation.freeProductId) {
              const free=await c.env.DB.prepare("SELECT id,name,category_id,print_to_kitchen,is_active FROM products WHERE id=? AND tenant_id=?")
                .bind(evaluated[0].evaluation.freeProductId,tenantId).first<{id:string;name:string;category_id:string|null;print_to_kitchen:number;is_active:number}>();
              if (!free || free.is_active!==1) { chosenOffer=null; offerDiscount=0; }
              else freeOfferLine={productId:free.id,categoryId:free.category_id,variantId:null,name:free.name,variantName:null,qty:evaluated[0].evaluation.freeQuantity,price:0,rate:0,tax:0,subtotal:0,notes:"Free — "+String(chosenOffer.name),kitchen:free.print_to_kitchen===1};
            }
          }
        }
      }
      if (freeOfferLine) { lines.push(freeOfferLine); hasKitchen ||= freeOfferLine.kitchen; }

      const discount = input.discount && typeof input.discount==="object" && !Array.isArray(input.discount) ? input.discount as Record<string,unknown> : null;
      let manualDiscount=0;
      if (discount) {
        if ((discount.type!=="flat" && discount.type!=="percent") || typeof discount.value!=="number" ||
            !Number.isFinite(discount.value) || discount.value<0 || (discount.type==="percent" && discount.value>100)) {
          results.push({id,status:"error",code:400,error:"Invalid manual discount"}); continue;
        }
        manualDiscount=discount.type==="flat"?money(discount.value):money(subtotal*discount.value/100);
      }
      let redemptionValue=0;
      if (redeemPoints > 0) {
        if (!customerId) { results.push({id,status:"error",code:400,error:"Add a customer to redeem loyalty points"}); continue; }
        const loyalty=await c.env.DB.prepare("SELECT loyalty_enabled,loyalty_point_value FROM business_settings WHERE tenant_id=?")
          .bind(tenantId).first<{loyalty_enabled:number;loyalty_point_value:number}>();
        const customer=await c.env.DB.prepare("SELECT points FROM customers WHERE id=? AND tenant_id=?")
          .bind(customerId,tenantId).first<{points:number}>();
        if (!loyalty || loyalty.loyalty_enabled!==1) { results.push({id,status:"error",code:400,error:"Loyalty points are turned off in settings"}); continue; }
        if (!customer || Number(customer.points)<redeemPoints) { results.push({id,status:"error",code:400,error:"Customer does not have enough points"}); continue; }
        redemptionValue=money(redeemPoints*Number(loyalty.loyalty_point_value||0));
      }
      const discountAmount=Math.min(subtotal,money(manualDiscount+redemptionValue+offerDiscount));
      const total=money(subtotal-discountAmount+taxAmount);
      let incoming=0,cashIncoming=0,badPayment=false;
      const paymentRows:Array<{method:string;amount:number;reference:string|null}>=[];
      const paymentMap:Record<string,string>={CASH:"cash",CARD:"card",UPI:"mobile",WALLET:"mobile",AGGREGATOR:"other",CREDIT:"other",OTHER:"other"};
      for (const rawPayment of payments) {
        if (!rawPayment || typeof rawPayment!=="object" || Array.isArray(rawPayment)) {badPayment=true;break;}
        const payment=rawPayment as Record<string,unknown>;
        const method=typeof payment.method==="string"?paymentMap[payment.method.toUpperCase()]:undefined;
        if (!method || typeof payment.amount!=="number" || !Number.isFinite(payment.amount) || payment.amount<=0 ||
            (payment.reference!==undefined && payment.reference!==null && typeof payment.reference!=="string")) {badPayment=true;break;}
        const amount=money(payment.amount); incoming=money(incoming+amount);
        if(method==="cash") cashIncoming=money(cashIncoming+amount);
        paymentRows.push({method,amount,reference:typeof payment.reference==="string"?payment.reference.slice(0,100):null});
      }
      const change=Math.max(0,incoming-total);
      if (badPayment || (change>0 && change>cashIncoming)) {
        results.push({id,status:"error",code:400,error:"Invalid payments or non-cash overpayment"}); continue;
      }
      let changeLeft=change;
      const storedPayments=paymentRows.map(p=>{
        let amount=p.amount;
        if(p.method==="cash" && changeLeft>0){const deduction=Math.min(amount,changeLeft);amount=money(amount-deduction);changeLeft=money(changeLeft-deduction);}
        return {...p,amount};
      }).filter(p=>p.amount>0);
      const paid=money(incoming-change), fullyPaid=total===0 || paid>=total, now=new Date().toISOString();
      const createdRaw=typeof input.created_at==="string" && Number.isFinite(Date.parse(input.created_at))?Date.parse(input.created_at):Date.now();
      const createdAt=createdRaw>Date.now() || Date.now()-createdRaw>30*86400000 ? now : new Date(createdRaw).toISOString();
      const code="OFF-"+id.replace(/-/g,"").slice(0,10).toUpperCase();
      const kotId=hasKitchen && input.send_to_kitchen!==false ? crypto.randomUUID():null;
      let invoiceNo:string|null=null;
      if(fullyPaid){
        const settings=await c.env.DB.prepare("SELECT invoice_prefix FROM business_settings WHERE tenant_id=?").bind(tenantId).first<{invoice_prefix:string|null}>();
        const year=new Intl.DateTimeFormat("en",{timeZone:c.env.TIMEZONE||"Asia/Colombo",year:"numeric"}).format(new Date());
        const counter=await c.env.DB.prepare("INSERT INTO tenant_counters (tenant_id,name,value) VALUES (?,?,1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=value+1 RETURNING value")
          .bind(tenantId,"invoice:"+year).first<{value:number}>();
        if(!counter){results.push({id,status:"error",code:503,error:"Could not allocate invoice number"});continue;}
        invoiceNo=(settings?.invoice_prefix||"INV")+"/"+year+"/"+String(counter.value).padStart(5,"0");
      }

      const statements:D1PreparedStatement[]=[
        c.env.DB.prepare("INSERT INTO orders (id,tenant_id,location_id,table_id,customer_id,brand_id,code,type,channel,status,payment_status,customer_name,customer_phone,delivery_address,notes,subtotal,discount_amount,tax_amount,total_amount,commission_amount,loyalty_points_redeemed,offer_id,offer_name,offer_discount,created_by,waiter_id,settled_by,invoice_no,stock_deducted,created_at,completed_at,updated_at,bill_label,guests) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id,tenantId,location.id,tableId,customerId,brandId,code,orderType,channel,fullyPaid?"completed":"open",fullyPaid?"paid":paid>0?"partial":"unpaid",
            typeof input.customer_name==="string"?input.customer_name.slice(0,100):null,typeof input.customer_phone==="string"?input.customer_phone.slice(0,20):null,
            typeof input.delivery_address==="string"?input.delivery_address.slice(0,500):null,typeof input.notes==="string"?input.notes.slice(0,500):null,
            subtotal,discountAmount,taxAmount,total,money(total*Number(channelRow.commission_pct||0)/100),redeemPoints,chosenOffer?.id??null,chosenOffer?.name??null,offerDiscount,principal.staffId,principal.staffId,
            fullyPaid?principal.staffId:null,invoiceNo,fullyPaid?1:0,createdAt,fullyPaid?now:null,now,
            typeof input.bill_label==="string"?input.bill_label.slice(0,40):null,
            Number.isInteger(input.guests)&&Number(input.guests)>0&&Number(input.guests)<=500?Number(input.guests):null),
      ];
      if(kotId) statements.push(c.env.DB.prepare("INSERT INTO kots (id,tenant_id,order_id,status,created_at) VALUES (?,?,?,'pending',?)").bind(kotId,tenantId,id,now));
      for(const line of lines) statements.push(c.env.DB.prepare("INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(),id,line.productId,line.variantId,line.kitchen?kotId:null,line.name,line.variantName,line.qty,line.price,line.rate,line.tax,line.subtotal,line.notes,line.kitchen&&kotId?"pending":null));
      for(const p of storedPayments) statements.push(c.env.DB.prepare("INSERT INTO payments (id,order_id,method,amount,reference,created_at) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(),id,p.method,p.amount,p.reference,now));
      let tableClaimIndex = -1;
      if(tableId && !fullyPaid && !(input.new_bill===true && (await c.env.DB.prepare("SELECT status FROM tables WHERE id=? AND tenant_id=?").bind(tableId,tenantId).first<{status:string}>())?.status!=="free")) {
        tableClaimIndex = statements.length;
        statements.push(c.env.DB.prepare("UPDATE tables SET status='occupied',current_order_id=?,updated_at=? WHERE id=? AND tenant_id=? AND status='free'")
          .bind(id,now,tableId,tenantId));
      }
      if (fullyPaid && chosenOffer) {
        statements.push(c.env.DB.prepare("INSERT OR IGNORE INTO offer_redemptions (id,tenant_id,offer_id,order_id,customer_id,discount_amount,created_at) VALUES (?,?,?,?,?,?,?)")
          .bind(crypto.randomUUID(),tenantId,String(chosenOffer.id),id,customerId,discountAmount,now));
        statements.push(c.env.DB.prepare("UPDATE offers SET uses_count=uses_count+1,updated_at=? WHERE id=? AND tenant_id=?")
          .bind(now,String(chosenOffer.id),tenantId));
      }
      if(fullyPaid){
        statements.push(c.env.DB.prepare("INSERT INTO inventory_logs (id,tenant_id,product_id,location_id,quantity_change,reason,note,order_id,created_at) SELECT lower(hex(randomblob(16))),?,oi.product_id,?,-SUM(oi.quantity),'sale',?,?,? FROM order_items oi INNER JOIN products p ON p.id=oi.product_id AND p.tenant_id=? AND p.track_stock=1 WHERE oi.order_id=? AND COALESCE(oi.kitchen_status,'') NOT IN ('void','removed') GROUP BY oi.product_id")
          .bind(tenantId,location.id,"Offline bill "+code,id,now,tenantId,id));
        if(tableId) statements.push(c.env.DB.prepare("UPDATE tables SET status=CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready')) THEN 'occupied' ELSE 'free' END,current_order_id=(SELECT o.id FROM orders o WHERE o.tenant_id=? AND o.table_id=? AND o.id<>? AND o.status IN ('pending','open','preparing','ready') ORDER BY o.created_at,o.id LIMIT 1),updated_at=? WHERE id=? AND tenant_id=?")
          .bind(tenantId,tableId,id,tenantId,tableId,id,now,tableId,tenantId));
        if(customerId){
          const settings=await c.env.DB.prepare("SELECT loyalty_enabled,loyalty_points_per_100 FROM business_settings WHERE tenant_id=?").bind(tenantId).first<{loyalty_enabled:number;loyalty_points_per_100:number}>();
          const earned=settings?.loyalty_enabled?Math.floor(total/100)*Number(settings.loyalty_points_per_100||0):0;
          statements.push(c.env.DB.prepare("UPDATE customers SET points=MAX(0,points-?+?),total_spent=total_spent+?,visits=visits+1,last_visit_at=?,updated_at=? WHERE id=? AND tenant_id=?").bind(redeemPoints,earned,total,now,now,customerId,tenantId));
          statements.push(c.env.DB.prepare("UPDATE orders SET loyalty_points_earned=? WHERE id=? AND tenant_id=?").bind(earned,id,tenantId));
        }
      }
      statements.push(c.env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_staff_id,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,?,'order',?,?,?)")
        .bind(crypto.randomUUID(),tenantId,principal.staffId,fullyPaid?"order.complete":"order.create",id,fullyPaid?"Offline bill settled: "+invoiceNo:"Offline bill synchronized",now));
      const saved=await c.env.DB.batch(statements);
      if(saved.some(s=>!s.success)){results.push({id,status:"error",code:503,error:"Could not save offline order; retry is safe"});continue;}
      if(tableClaimIndex>=0 && (saved[tableClaimIndex]?.meta?.changes ?? 0)!==1) {
        await c.env.DB.batch([
          c.env.DB.prepare("DELETE FROM payments WHERE order_id=?").bind(id),
          c.env.DB.prepare("DELETE FROM order_items WHERE order_id=?").bind(id),
          c.env.DB.prepare("DELETE FROM kots WHERE order_id=? AND tenant_id=?").bind(id,tenantId),
          c.env.DB.prepare("DELETE FROM orders WHERE id=? AND tenant_id=?").bind(id,tenantId),
        ]);
        results.push({id,status:"error",code:409,error:"Table became unavailable while saving offline order"});continue;
      }
      const order=await c.env.DB.prepare("SELECT id,code,status,payment_status,total_amount,invoice_no FROM orders WHERE id=? AND tenant_id=?").bind(id,tenantId).first<Record<string,unknown>>();
      results.push({id,status:"ok",created:true,order});
    } catch {
      results.push({id,status:"error",code:500,error:"Server error while saving offline order; retry is safe"});
    }
  }
  return c.json({results,synced:results.filter(r=>r.status==="ok").length,total:results.length});
});

export default sync;
