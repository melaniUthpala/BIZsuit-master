import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";
import offersRoutes from "./offers";
import orderRoutes from "./orders";

const router = new Hono<BusinessAuthEnv>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const money = (n:number) => Math.round((n+Number.EPSILON)*100)/100;
router.use("*",requireBusinessAuth);
const headers = (c:any) => new Headers(c.req.raw.headers);

async function evaluate(c:any, input:unknown) {
  return offersRoutes.request("/offers/evaluate",{method:"POST",headers:headers(c),body:JSON.stringify(input)},c.env);
}
async function orderResponse(c:any,id:string) {
  const response=await orderRoutes.request(`/orders/${id}`,{headers:headers(c)},c.env);
  const body=await response.json().catch(()=>null) as any;
  if(!response.ok||!body?.order)return {response,body:null};
  return {response,body:{...body.order,items:body.items||[],payments:body.payments||[],kots:body.kots||[],tax_breakup:body.order.tax_breakup||[]}};
}
async function cartForOrder(c:any,id:string) {
  const tenant=c.get("businessPrincipal").tenantId;
  const order=await c.env.DB.prepare("SELECT id,customer_id,channel,type,offer_id FROM orders WHERE id=? AND tenant_id=?").bind(id,tenant).first();
  if(!order)return {ok:false as const,error:c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404)};
  const rows=await c.env.DB.prepare("SELECT product_id,variant_id,quantity FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed') AND COALESCE(notes,'') NOT LIKE 'Free — %'").bind(id).all();
  if(!rows.success)return {ok:false as const,error:c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load order items"}},503)};
  const orderTypes:Record<string,string>={dine_in:"DINE_IN",takeaway:"TAKEAWAY",delivery:"DELIVERY",pickup:"RETAIL_WALKIN"};
  return {ok:true as const,order,body:{items:rows.results.map((x:any)=>({product_id:x.product_id,variant_id:x.variant_id,quantity:Number(x.quantity)})),channel:order.channel||"POS",order_type:orderTypes[order.type]||"TAKEAWAY",customer_id:order.customer_id||null}};
}

router.get("/orders/:id/offers",requireBusinessAuth, requireBusinessPermission("offers.apply"),async c=>{
  const id=c.req.param("id");if(!UUID.test(id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"}},400);
  const cart=await cartForOrder(c,id);if(!cart.ok)return cart.error;
  const response=await evaluate(c,cart.body);const body=await response.json().catch(()=>null) as any;
  if(!response.ok)return new Response(JSON.stringify(body),{status:response.status,headers:{"Content-Type":"application/json"}});
  return c.json((body?.offers||[]).map((item:any)=>({...item,applied:item.offer_id===cart.order.offer_id})));
});

router.post("/orders/:id/offer",requireBusinessAuth, requireBusinessPermission("offers.apply"),async c=>{
  const id=c.req.param("id"),tenant=c.get("businessPrincipal").tenantId;
  if(!UUID.test(id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid order id"}},400);
  const input=await c.req.json<any>().catch(()=>null);
  if(!input||typeof input!=="object"||Array.isArray(input))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer request"}},400);
  if(input.offer_id!=null&&!UUID.test(input.offer_id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer id"}},400);
  if(input.offer_code!=null&&(typeof input.offer_code!=="string"||input.offer_code.length>32))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer code"}},400);
  const order=await c.env.DB.prepare("SELECT id,status,customer_id,channel,type,subtotal,tax_amount,discount_amount,offer_discount,offer_id,loyalty_points_redeemed FROM orders WHERE id=? AND tenant_id=?").bind(id,tenant).first();
  if(!order)return c.json({success:false,error:{code:"NOT_FOUND",message:"Order not found"}},404);
  if(!["pending","open"].includes(String(order.status)))return c.json({success:false,error:{code:"ORDER_CLOSED",message:"Offers can only be changed on open bills"}},409);
  const paid=await c.env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE order_id=?").bind(id).first();
  if(Number(paid?.total||0)>0)return c.json({success:false,error:{code:"OFFER_AFTER_PAYMENT",message:"Offers must be applied before the first payment"}},409);
  const cart=await cartForOrder(c,id);if(!cart.ok)return cart.error;
  const settings=await c.env.DB.prepare("SELECT loyalty_point_value FROM business_settings WHERE tenant_id=?").bind(tenant).first();
  const pointsValue=Number(order.loyalty_points_redeemed||0)*Number(settings?.loyalty_point_value||0);
  const manualDiscount=Math.max(0,Number(order.discount_amount||0)-Number(order.offer_discount||0)-pointsValue);
  let offerId:string|null=null,offerName:string|null=null,offerDiscount=0,freeProductId:string|null=null,freeQuantity=0;
  if(input.remove!==true){
    const evaluated=await evaluate(c,{...cart.body,code:input.offer_code||null});
    const result=await evaluated.json().catch(()=>null) as any;
    if(!evaluated.ok)return new Response(JSON.stringify(result),{status:evaluated.status,headers:{"Content-Type":"application/json"}});
    const selected=(result?.offers||[]).find((x:any)=>input.offer_id?x.offer_id===input.offer_id:x.eligible);
    if(!selected||!selected.eligible)return c.json({success:false,error:{code:"OFFER_NOT_ELIGIBLE",message:selected?.reason||"No eligible offer was found"}},400);
    offerId=selected.offer_id;offerName=selected.name;offerDiscount=Number(selected.discount||0);freeProductId=selected.free_product_id||null;
    const offer=await c.env.DB.prepare("SELECT free_quantity FROM offers WHERE id=? AND tenant_id=?").bind(offerId,tenant).first();
    freeQuantity=freeProductId?Math.max(1,Number(offer?.free_quantity||1)):0;
  }
  await c.env.DB.prepare("UPDATE order_items SET kitchen_status='removed',void_reason=COALESCE(void_reason,'Offer changed'),subtotal=0,tax_amount=0 WHERE order_id=? AND COALESCE(notes,'') LIKE 'Free — %' AND COALESCE(kitchen_status,'') NOT IN ('void','removed')").bind(id).run();
  if(freeProductId){
    const product=await c.env.DB.prepare("SELECT id,name FROM products WHERE id=? AND tenant_id=? AND is_active=1").bind(freeProductId,tenant).first();
    if(!product)return c.json({success:false,error:{code:"INVALID_FREE_ITEM",message:"The offer's free item is no longer available"}},400);
    await c.env.DB.prepare("INSERT INTO order_items (id,order_id,product_id,variant_id,kot_id,name,variant_name,quantity,unit_price,tax_rate,tax_amount,subtotal,notes,kitchen_status) VALUES (?,?,?,NULL,NULL,?,NULL,?,0,0,0,0,?,NULL)")
      .bind(crypto.randomUUID(),id,freeProductId,product.name,freeQuantity,`Free — ${offerName||"Offer"}`).run();
  }
  const totals=await c.env.DB.prepare("SELECT COALESCE(SUM(subtotal),0) AS subtotal,COALESCE(SUM(tax_amount),0) AS tax FROM order_items WHERE order_id=? AND COALESCE(kitchen_status,'') NOT IN ('void','removed')").bind(id).first();
  const totalDiscount=manualDiscount+pointsValue+offerDiscount;
  if(totalDiscount>Number(totals?.subtotal||0))return c.json({success:false,error:{code:"INVALID_DISCOUNT",message:"Offer and discounts exceed the bill subtotal"}},400);
  const total=money(Number(totals?.subtotal||0)-totalDiscount+Number(totals?.tax||0));
  await c.env.DB.prepare("UPDATE orders SET offer_id=?,offer_name=?,offer_discount=?,discount_amount=?,subtotal=?,tax_amount=?,total_amount=?,updated_at=? WHERE id=? AND tenant_id=?")
    .bind(offerId,offerName,offerDiscount,totalDiscount,Number(totals?.subtotal||0),Number(totals?.tax||0),total,new Date().toISOString(),id,tenant).run();
  const result=await orderResponse(c,id);
  if(!result.response.ok)return new Response(JSON.stringify({success:false,error:{code:"ORDER_RELOAD_FAILED",message:"Offer updated but order could not be reloaded"}}),{status:503,headers:{"Content-Type":"application/json"}});
  return c.json(result.body);
});

const esc=(s:string)=>s.replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]!));
router.post("/offers/:id/announce",requireBusinessAuth,requireBusinessPermission("offers.manage"),requireBusinessPermission("email.manage"),async c=>{
  const tenant=c.get("businessPrincipal").tenantId,id=c.req.param("id");
  if(!UUID.test(id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer id"}},400);
  if(!c.env.RESEND_API_KEY||!c.env.EMAIL_FROM)return c.json({success:false,error:{code:"EMAIL_NOT_CONFIGURED",message:"Set RESEND_API_KEY and EMAIL_FROM before sending"}},503);
  const [offer,settings,template,customers]=await Promise.all([
    c.env.DB.prepare("SELECT id,name,description,code,ends_at,notify_email,is_active FROM offers WHERE id=? AND tenant_id=?").bind(id,tenant).first(),
    c.env.DB.prepare("SELECT business_name,phone,address FROM business_settings WHERE tenant_id=?").bind(tenant).first(),
    c.env.DB.prepare("SELECT * FROM email_templates WHERE tenant_id=? AND key='offer_announcement'").bind(tenant).first(),
    c.env.DB.prepare("SELECT id,email,name FROM customers WHERE tenant_id=? AND marketing_opt_in=1 AND email IS NOT NULL AND email<>'' ORDER BY id LIMIT 500").bind(tenant).all(),
  ]);
  if(!offer)return c.json({success:false,error:{code:"NOT_FOUND",message:"Offer not found"}},404);
  if(!offer.is_active)return c.json({success:false,error:{code:"OFFER_INACTIVE",message:"Only active offers can be announced"}},409);
  if(!customers.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load opted-in customers"}},503);
  const opted=customers.results||[];
  if(!opted.length)return c.json({queued:0,opted_in_customers:0});
  const tpl=template||{subject:"{offer_name} at {business_name}",heading:"{offer_name}",body:"{offer_details}",button_text:"",button_url:"",enabled:1};
  if(tpl.enabled===0)return c.json({success:false,error:{code:"EMAIL_DISABLED",message:"Offer announcement email is disabled"}},409);
  const details=String(offer.description||"Special offer")+(offer.code?" Code: "+offer.code:"");
  const values=(customer:any)=>({customer_name:String(customer.name||"Customer"),business_name:String(settings?.business_name||"BIZsuit"),business_phone:String(settings?.phone||""),business_address:String(settings?.address||""),offer_name:String(offer.name),offer_details:details,offer_code:String(offer.code||""),offer_valid_until:String(offer.ends_at||""),visits:"",points:"",bill_no:"",bill_total:"",bill_date:"",store_url:""});
  const fill=(source:string,v:Record<string,string>)=>source.replace(/\{([a-z_]+)\}/g,(_m,k)=>v[k]??"");
  let queued=0,failed=0;
  for(let i=0;i<opted.length;i+=10){
    const batch=await Promise.all(opted.slice(i,i+10).map(async(customer:any)=>{
      const v=values(customer),subject=fill(String(tpl.subject),v),heading=fill(String(tpl.heading),v),body=fill(String(tpl.body),v);
      const html="<!doctype html><html><body><main style='font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px'><h1>"+esc(heading)+"</h1><p>"+esc(body).replace(/\n/g,"<br>")+"</p><small>"+esc(v.business_name)+"</small></main></body></html>";
      const resp=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+c.env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:c.env.EMAIL_FROM,to:[customer.email],subject,html,text:body})});
      const data:any=await resp.json().catch(()=>({}));
      await c.env.DB.prepare("INSERT INTO email_logs(id,tenant_id,to_email,template_key,subject,status,error,context,sent_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(),tenant,customer.email,"offer_announcement",subject,resp.ok?"sent":"failed",resp.ok?null:String(data.message||"Provider rejected email").slice(0,500),JSON.stringify({offer_id:id,customer_id:customer.id}),resp.ok?new Date().toISOString():null).run();
      return resp.ok;
    }));
    queued+=batch.filter(Boolean).length;failed+=batch.filter(value=>!value).length;
  }
  return c.json({queued,opted_in_customers:opted.length,failed});
});

export default router;
