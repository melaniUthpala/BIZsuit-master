import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const offers = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TYPES = ["percent", "flat", "free_item"] as const;
const KINDS = ["bill", "items", "loyalty"] as const;
const FIELDS = "id,name,description,code,kind,benefit_type,benefit_value,max_discount,free_product_id,free_quantity,min_order_amount,product_ids,category_ids,min_visits,visits_window_days,channels,order_types,days_of_week,start_time,end_time,starts_at,ends_at,auto_apply,is_active,priority,max_uses_total,max_uses_per_customer,uses_count,notify_email,created_by,created_at,updated_at";
offers.use("*", requireBusinessAuth);

function decode(value: unknown) { if (typeof value !== "string") return []; try { const parsed=JSON.parse(value); return Array.isArray(parsed)?parsed:[]; } catch { return []; } }
function describe(row: Record<string, unknown>) {
  if(row.benefit_type==="percent") return `${row.benefit_value}% off`;
  if(row.benefit_type==="flat") return `Discount ${row.benefit_value}`;
  return "Free item";
}
function serialize(row: Record<string, unknown>, redemptions=0) {
  const now=Date.now(), starts=row.starts_at?Date.parse(String(row.starts_at)):NaN, ends=row.ends_at?Date.parse(String(row.ends_at)):NaN;
  const state=!row.is_active?"off":Number.isFinite(starts)&&starts>now?"scheduled":Number.isFinite(ends)&&ends<=now?"expired":
    row.max_uses_total && Number(row.uses_count)>=Number(row.max_uses_total)?"used_up":"live";
  return {...row, product_ids:decode(row.product_ids),category_ids:decode(row.category_ids),channels:decode(row.channels),
    order_types:decode(row.order_types),days_of_week:decode(row.days_of_week),auto_apply:Boolean(row.auto_apply),
    is_active:Boolean(row.is_active),notify_email:Boolean(row.notify_email),summary:describe(row),state,redemptions};
}
async function validate(body: Record<string, unknown>, tenantId: string) {
  const name=body.name, kind=body.kind, benefit=body.benefit_type, value=body.benefit_value;
  if(typeof name!=="string"||name.trim().length<2||name.trim().length>80||
    !KINDS.includes(kind as typeof KINDS[number])||!TYPES.includes(benefit as typeof TYPES[number])||
    typeof value!=="number"||!Number.isFinite(value)||value<0||value>1000000)
    return "Invalid offer name, kind, benefit type or value";
  if(benefit==="percent"&&(value<=0||value>100)) return "Percent must be greater than 0 and at most 100";
  if(benefit==="flat"&&value<=0) return "Enter a positive discount amount";
  if(benefit==="free_item"&&(!UUID_RE.test(String(body.free_product_id||"")))) return "Choose a valid free item";
  if(kind==="items"&&(!Array.isArray(body.product_ids)||body.product_ids.length===0)&&(!Array.isArray(body.category_ids)||body.category_ids.length===0)) return "Choose products or categories";
  if(kind==="loyalty"&&(!Number.isInteger(body.min_visits)||Number(body.min_visits)<1)) return "Loyalty rewards need a minimum visit count";
  if(body.code!==undefined&&body.code!==null&&body.code!==""&&(typeof body.code!=="string"||!/^[A-Za-z0-9_-]{3,20}$/.test(body.code))) return "Offer code must be 3–20 letters, numbers, underscores or hyphens";
  for(const key of ["product_ids","category_ids"]) if(body[key]!==undefined&&(!Array.isArray(body[key])||body[key].length>500||!body[key].every((v)=>typeof v==="string"&&UUID_RE.test(v)))) return `Invalid ${key}`;
  for(const key of ["max_discount","min_order_amount"]) if(body[key]!==undefined&&body[key]!==null&&(typeof body[key]!=="number"||!Number.isFinite(body[key])||body[key]<0)) return `Invalid ${key}`;
  if(body.starts_at!==undefined&&body.starts_at!==null&&Number.isNaN(Date.parse(String(body.starts_at)))) return "Invalid offer start date";
  if(body.ends_at!==undefined&&body.ends_at!==null&&Number.isNaN(Date.parse(String(body.ends_at)))) return "Invalid offer end date";
  if(body.starts_at&&body.ends_at&&Date.parse(String(body.ends_at))<=Date.parse(String(body.starts_at))) return "End date must be after start date";
  if((body.start_time&&!body.end_time)||(!body.start_time&&body.end_time)) return "Set both start and end times";
  for(const key of ["free_quantity","priority","max_uses_total","max_uses_per_customer","min_visits","visits_window_days"]) {
    const v=body[key]; if(v!==undefined&&v!==null&&(!Number.isInteger(v)||Number(v)<(key==="free_quantity"||key==="min_visits"||key==="visits_window_days"||key.startsWith("max_uses")?1:0))) return `Invalid ${key}`;
  }
  if(body.channels!==undefined&&body.channels!==null&&(!Array.isArray(body.channels)||body.channels.length>10||!body.channels.every(v=>typeof v==="string"&&v.length<=40))) return "Invalid sales channels";
  if(body.order_types!==undefined&&body.order_types!==null&&(!Array.isArray(body.order_types)||!body.order_types.every(v=>["DINE_IN","TAKEAWAY","DELIVERY","RETAIL_WALKIN"].includes(String(v))))) return "Invalid order types";
  if(body.start_time!==undefined&&body.start_time!==null&&!/^([01]\\d|2[0-3]):[0-5]\\d$/.test(String(body.start_time))) return "Invalid start time";
  if(body.end_time!==undefined&&body.end_time!==null&&!/^([01]\\d|2[0-3]):[0-5]\\d$/.test(String(body.end_time))) return "Invalid end time";
  if(body.days_of_week!==undefined&&(!Array.isArray(body.days_of_week)||body.days_of_week.some(v=>!Number.isInteger(v)||v<0||v>6))) return "Days must be between 0 and 6";
  const productIds=[...(Array.isArray(body.product_ids)?body.product_ids:[]),...(body.free_product_id?[body.free_product_id]:[])];
  if(productIds.length){const ids=[...new Set(productIds as string[])];const found=await tenantId; void found;}
  return null;
}
const columns=["name","description","code","kind","benefit_type","benefit_value","max_discount","free_product_id","free_quantity","min_order_amount","product_ids","category_ids","min_visits","visits_window_days","channels","order_types","days_of_week","start_time","end_time","starts_at","ends_at","auto_apply","is_active","priority","max_uses_total","max_uses_per_customer","notify_email"];
function valuesFor(body:Record<string,unknown>,tenantId:string,userId:string,create:boolean) {
  const vals:Record<string,unknown>={...body,name:String(body.name).trim(),code:typeof body.code==="string"?body.code.trim().toUpperCase()||null:null,
    created_by:userId,tenant_id:tenantId};
  for(const key of ["product_ids","category_ids","channels","order_types","days_of_week"]) vals[key]=Array.isArray(body[key])?JSON.stringify(body[key]):null;
  for(const key of ["description","max_discount","free_product_id","start_time","end_time","starts_at","ends_at","min_visits","visits_window_days","max_uses_total","max_uses_per_customer"]) if(vals[key]===undefined) vals[key]=null;
  vals.free_quantity=body.free_quantity??1; vals.min_order_amount=body.min_order_amount??0; vals.auto_apply=body.auto_apply===true?1:0;
  vals.is_active=body.is_active===false?0:1; vals.priority=body.priority??0; vals.notify_email=body.notify_email===true?1:0;
  if(!create) delete vals.created_by;
  return vals;
}
async function list(c:Context<BusinessAuthEnv>) {
  const tenantId=c.get("businessPrincipal").tenantId;
  const canManage=c.get("businessPrincipal").role==="owner"||c.get("businessPrincipal").role==="manager";
  const include=c.req.query("include_inactive")!=="false"&&canManage;
  const rows=await c.env.DB.prepare(`SELECT ${FIELDS} FROM offers WHERE tenant_id=? ${include?"":"AND is_active=1"} ORDER BY is_active DESC,priority DESC,created_at DESC`).bind(tenantId).all<Record<string,unknown>>();
  if(!rows.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not load offers"}},503);
  const ids=rows.results.map(r=>String(r.id));
  const counts=new Map<string,number>();
  if(ids.length){const marks=ids.map(()=>"?").join(",");const result=await c.env.DB.prepare(`SELECT offer_id,COUNT(*) AS total FROM offer_redemptions WHERE tenant_id=? AND offer_id IN (${marks}) GROUP BY offer_id`).bind(tenantId,...ids).all<{offer_id:string;total:number}>();for(const r of result.results)counts.set(r.offer_id,Number(r.total));}
  return c.json(rows.results.map(r=>serialize(r,counts.get(String(r.id))||0)));
}
async function save(c:Context<BusinessAuthEnv>, id?:string) {
  const principal=c.get("businessPrincipal"),tenantId=principal.tenantId;
  const body=await c.req.json<unknown>().catch(()=>null);
  if(!body||typeof body!=="object"||Array.isArray(body))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"A JSON object is required"}},400);
  const input=body as Record<string,unknown>, problem=await validate(input,tenantId);
  if(problem)return c.json({success:false,error:{code:"VALIDATION_ERROR",message:problem}},400);
  for(const key of ["product_ids","category_ids"]){const ids=input[key] as string[]|undefined;if(ids?.length){const table=key==="product_ids"?"products":"product_categories";const found=await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE tenant_id=? AND id IN (${ids.map(()=>"?").join(",")})`).bind(tenantId,...ids).first<{total:number}>();if(Number(found?.total)!==new Set(ids).size)return c.json({success:false,error:{code:"INVALID_REFERENCE",message:`One or more selected ${key} do not belong to this business`}},400);}}
  if(input.free_product_id){const product=await c.env.DB.prepare("SELECT id FROM products WHERE id=? AND tenant_id=?").bind(input.free_product_id,tenantId).first();if(!product)return c.json({success:false,error:{code:"INVALID_REFERENCE",message:"Free item does not belong to this business"}},400);}
  const isCreate=!id;
  const vals=valuesFor(input,tenantId,principal.userId, isCreate);
  if(vals.code){
    const duplicate=await c.env.DB.prepare(`SELECT id FROM offers WHERE tenant_id=? AND code=? ${id?"AND id<>?":""} LIMIT 1`)
      .bind(...(id?[tenantId,vals.code,id]:[tenantId,vals.code])).first();
    if(duplicate)return c.json({success:false,error:{code:"OFFER_CODE_EXISTS",message:"Another offer already uses this code"}},409);
  }
  if(id){
    if(!UUID_RE.test(id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer id"}},400);
    const existing=await c.env.DB.prepare("SELECT id FROM offers WHERE id=? AND tenant_id=?").bind(id,tenantId).first();if(!existing)return c.json({success:false,error:{code:"NOT_FOUND",message:"Offer not found"}},404);
    const set=columns.map(k=>`${k}=?`).join(",");
    const result=await c.env.DB.prepare(`UPDATE offers SET ${set},updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?`).bind(...columns.map(k=>vals[k]??null),id,tenantId).run();
    if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update offer"}},503);
  }else{
    const idNew=crypto.randomUUID(),keys=["id","tenant_id",...columns];
    const result=await c.env.DB.prepare(`INSERT INTO offers (${keys.join(",")}) VALUES (${keys.map(()=>"?").join(",")})`).bind(idNew,tenantId,...columns.map(k=>vals[k]??null)).run();
    if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not create offer"}},503);
    id=idNew;
  }
  const row=await c.env.DB.prepare(`SELECT ${FIELDS} FROM offers WHERE id=? AND tenant_id=?`).bind(id,tenantId).first<Record<string,unknown>>();
  return c.json(row?serialize(row):null,isCreate?201:200);
}
offers.get("/offers",requireBusinessPermission("offers.apply"),list);
offers.post("/offers",requireBusinessPermission("offers.manage"),(c)=>save(c));
offers.put("/offers/:id",requireBusinessPermission("offers.manage"),(c)=>save(c,c.req.param("id")));
offers.put("/offers/:id/active",requireBusinessPermission("offers.manage"),async(c)=>{
 const tenantId=c.get("businessPrincipal").tenantId,id=c.req.param("id")||"",body=await c.req.json<unknown>().catch(()=>null);
 if(!UUID_RE.test(id))return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"Invalid offer id"}},400);
 if(!body||typeof body!=="object"||typeof (body as Record<string,unknown>).is_active!=="boolean")return c.json({success:false,error:{code:"VALIDATION_ERROR",message:"is_active must be a boolean"}},400);
 const result=await c.env.DB.prepare("UPDATE offers SET is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind((body as {is_active:boolean}).is_active?1:0,id,tenantId).run();
 if(!result.success)return c.json({success:false,error:{code:"DATABASE_ERROR",message:"Could not update offer"}},503);
 if(!result.meta.changes)return c.json({success:false,error:{code:"NOT_FOUND",message:"Offer not found"}},404);
 const row=await c.env.DB.prepare(`SELECT ${FIELDS} FROM offers WHERE id=? AND tenant_id=?`).bind(id,tenantId).first<Record<string,unknown>>();
 return c.json(row?serialize(row):null);
});
export default offers;
