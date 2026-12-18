import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";
type Env=BusinessAuthEnv & {Bindings:BusinessAuthEnv["Bindings"] & {RESEND_API_KEY?:string;EMAIL_FROM?:string}};
const r=new Hono<Env>();
const keys=["loyalty_reward","offer_announcement","order_receipt","welcome"];
const placeholders=["customer_name","business_name","business_phone","business_address","offer_name","offer_details","offer_code","offer_valid_until","visits","points","bill_no","bill_total","bill_date","store_url"];
const defaults:Record<string,any>={
 loyalty_reward:{label:"Loyalty reward unlocked",description:"Reward notification",subject:"A reward from {business_name}",heading:"Thank you for coming back!",body:"Hi {customer_name}, you have {points} points.",button_text:"See our menu",button_url:"{store_url}",accent_color:"#0F766E",enabled:true},
 offer_announcement:{label:"New offer announcement",description:"Offer announcement",subject:"{offer_name} at {business_name}",heading:"{offer_name}",body:"{offer_details}",button_text:"Order now",button_url:"{store_url}",accent_color:"#0F766E",enabled:true},
 order_receipt:{label:"E-receipt",description:"Paid order receipt",subject:"Your bill {bill_no} from {business_name}",heading:"Thanks for visiting, {customer_name}!",body:"Total paid: {bill_total}",button_text:"",button_url:"",accent_color:"#0F766E",enabled:true},
 welcome:{label:"Welcome (first visit)",description:"Welcome email",subject:"Welcome to {business_name}",heading:"Welcome, {customer_name}!",body:"Thank you for choosing {business_name}.",button_text:"Order online",button_url:"{store_url}",accent_color:"#0F766E",enabled:true}
};
const obj=(v:unknown)=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const parse=(v:any,d:any)=>{try{return typeof v==="string"?JSON.parse(v):v??d}catch{return d}};
const fail=(c:any,s:number,code:string,message:string)=>c.json({success:false,error:{code,message}},s);
const email=(v:unknown)=>typeof v==="string"&&v.length<255&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const esc=(s:string)=>s.replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]!));
const fill=(s:string,v:Record<string,string>)=>s.replace(/\{([a-z_]+)\}/g,(_m,k)=>v[k]??"{"+k+"}");
r.use("/email",requireBusinessAuth);r.use("/email/*",requireBusinessAuth);
r.get("/email/status",requireBusinessPermission("email.manage"),async c=>c.json({configured:!!(c.env.RESEND_API_KEY&&c.env.EMAIL_FROM),placeholders:placeholders.map(key=>({key,description:key.replaceAll("_"," ")}))}));
r.get("/email/templates",requireBusinessPermission("email.manage"),async c=>{
 const tenant=c.get("businessPrincipal").tenantId,rows=await c.env.DB.prepare("SELECT * FROM email_templates WHERE tenant_id=?").bind(tenant).all<any>(),map=new Map(rows.results.map((x:any)=>[x.key,x]));
 return c.json(keys.map(key=>{const row:any=map.get(key);return {key,...defaults[key],...(row||{}),customised:!!row,enabled:row?!!row.enabled:true};}));
});
r.put("/email/templates/:key",requireBusinessPermission("email.manage"),async c=>{
 const tenant=c.get("businessPrincipal").tenantId,key=c.req.param("key"),b=obj(await c.req.json().catch(()=>null));if(!keys.includes(key)||!b)return fail(c,422,"VALIDATION_ERROR","Unknown template or invalid body");
 const t={...defaults[key],...b},subject=String(t.subject||""),heading=String(t.heading||""),body=String(t.body||"");
 const unknown=[...new Set([subject,heading,body,String(t.button_text||""),String(t.button_url||"")].flatMap(x=>[...x.matchAll(/\{([a-z_]+)\}/g)].map(m=>m[1])).filter(x=>!placeholders.includes(x)))];
 if(subject.length<3||subject.length>150||heading.length<1||heading.length>120||body.length<1||body.length>3000||unknown.length||t.accent_color&&!/^#[0-9a-f]{6}$/i.test(t.accent_color))return fail(c,422,"INVALID_TEMPLATE",unknown.length?"Unknown placeholders: "+unknown.join(", "):"Invalid template text or color");
 await c.env.DB.prepare("INSERT INTO email_templates(id,tenant_id,key,subject,heading,body,button_text,button_url,accent_color,enabled) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,key) DO UPDATE SET subject=excluded.subject,heading=excluded.heading,body=excluded.body,button_text=excluded.button_text,button_url=excluded.button_url,accent_color=excluded.accent_color,enabled=excluded.enabled,updated_at=CURRENT_TIMESTAMP")
 .bind(crypto.randomUUID(),tenant,key,subject,heading,body,t.button_text||null,t.button_url||null,t.accent_color||null,t.enabled===false?0:1).run();
 return c.json({key,customised:true,subject,heading,body,button_text:t.button_text||null,button_url:t.button_url||null,accent_color:t.accent_color||null,enabled:t.enabled!==false});
});
r.delete("/email/templates/:key",requireBusinessPermission("email.manage"),async c=>{
 const key=c.req.param("key");if(!keys.includes(key))return fail(c,404,"NOT_FOUND","Template not found");
 await c.env.DB.prepare("DELETE FROM email_templates WHERE tenant_id=? AND key=?").bind(c.get("businessPrincipal").tenantId,key).run();return c.json({key,customised:false,...defaults[key]});
});
r.post("/email/templates/:key/preview",requireBusinessPermission("email.manage"),async c=>{
 const key=c.req.param("key"),b=obj(await c.req.json().catch(()=>null))||{};if(!keys.includes(key))return fail(c,404,"NOT_FOUND","Template not found");
 const tenant=c.get("businessPrincipal").tenantId,row=await c.env.DB.prepare("SELECT * FROM email_templates WHERE tenant_id=? AND key=?").bind(tenant,key).first<any>(),s=await c.env.DB.prepare("SELECT business_name,address,phone FROM business_settings WHERE tenant_id=?").bind(tenant).first<any>();
 const t={...defaults[key],...(row||{}),...b},v:Record<string,string>={customer_name:"Customer",business_name:s?.business_name||"BIZsuit",business_phone:s?.phone||"",business_address:s?.address||"",offer_name:"Special offer",offer_details:"Offer details",offer_code:"TEST",offer_valid_until:"",visits:"5",points:"120",bill_no:"INV-0001",bill_total:"Rs.1,000.00",bill_date:new Date().toLocaleDateString("en-GB"),store_url:""};
 const subject=fill(t.subject,v),heading=fill(t.heading,v),body=fill(t.body,v);
 return c.json({subject,text:heading+"\n\n"+body,html:"<!doctype html><html><body><main style=\"font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px\"><h1>"+esc(heading)+"</h1><p>"+esc(body).replace(/\n/g,"<br>")+"</p><small>"+esc(v.business_name)+"</small></main></body></html>"});
});
r.post("/email/templates/:key/test",requireBusinessPermission("email.manage"),async c=>{
 const tenant=c.get("businessPrincipal").tenantId,key=c.req.param("key"),b=obj(await c.req.json().catch(()=>null)),to=typeof b?.to==="string"?b.to:"";if(!keys.includes(key)||!email(to))return fail(c,422,"VALIDATION_ERROR","Enter a valid destination email");
 if(!c.env.RESEND_API_KEY||!c.env.EMAIL_FROM)return fail(c,503,"EMAIL_NOT_CONFIGURED","Set RESEND_API_KEY and EMAIL_FROM before sending");
 const row=await c.env.DB.prepare("SELECT * FROM email_templates WHERE tenant_id=? AND key=?").bind(tenant,key).first<any>(),s=await c.env.DB.prepare("SELECT business_name FROM business_settings WHERE tenant_id=?").bind(tenant).first<any>(),t={...defaults[key],...(row||{})};
 if(!t.enabled)return fail(c,409,"EMAIL_DISABLED","This template is disabled");
 const v:Record<string,string>={customer_name:"Customer",business_name:s?.business_name||"BIZsuit",business_phone:"",business_address:"",offer_name:"Test offer",offer_details:"Test offer details",offer_code:"TEST",offer_valid_until:"",visits:"5",points:"120",bill_no:"TEST-1",bill_total:"Rs.1,000",bill_date:new Date().toLocaleDateString("en-GB"),store_url:""};
 const subject=fill(t.subject,v),body=fill(t.body,v),html="<!doctype html><html><body><h1>"+esc(fill(t.heading,v))+"</h1><p>"+esc(body).replace(/\n/g,"<br>")+"</p></body></html>";
 const resp=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+c.env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:c.env.EMAIL_FROM,to:[to],subject,html,text:body})});
 const result:any=await resp.json().catch(()=>({})),status=resp.ok?"sent":"failed",error=resp.ok?null:String(result.message||"Provider rejected email").slice(0,500);
 await c.env.DB.prepare("INSERT INTO email_logs(id,tenant_id,to_email,template_key,subject,status,error,context,sent_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenant,to,key,subject,status,error,JSON.stringify({test:true}),resp.ok?new Date().toISOString():null).run();
 return c.json({status,error},resp.ok?200:502);
});
r.get("/email/logs",requireBusinessPermission("email.manage"),async c=>{
 const tenant=c.get("businessPrincipal").tenantId,status=c.req.query("status"),limit=Math.min(500,Math.max(1,Number(c.req.query("limit")||100))),w=["tenant_id=?"],args:unknown[]=[tenant];
 if(status){if(!["queued","sent","failed","skipped"].includes(status))return fail(c,400,"INVALID_STATUS","Invalid email status");w.push("status=?");args.push(status);}
 const rows=await c.env.DB.prepare("SELECT id,to_email AS 'to',template_key AS template,subject,status,error,created_at,sent_at FROM email_logs WHERE "+w.join(" AND ")+" ORDER BY created_at DESC LIMIT ?").bind(...args,limit).all<any>(),counts=await c.env.DB.prepare("SELECT status,COUNT(*) n FROM email_logs WHERE tenant_id=? GROUP BY status").bind(tenant).all<any>();
 return c.json({counts:Object.fromEntries(counts.results.map((x:any)=>[x.status,Number(x.n)])),items:rows.results});
});
export default r;
