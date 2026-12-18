import { Hono } from "hono";
import { verifyBizSuitToken } from "../lib/jwt";
import { hashPassword } from "../lib/password-hash";
import { runSubscriptionCheck } from "../lib/subscription-jobs";

type Env = {
  Bindings: { DB: D1Database; JWT_SECRET: string };
  Variables: { platform: { id: string; email: string; role: "super_admin" | "support" } };
};
const r = new Hono<Env>();
const fail = (c:any,status:number,code:string,message:string)=>c.json({success:false,error:{code,message}},status);
const parse = <T>(v:unknown,fallback:T):T=>{try{return (typeof v==="string"?JSON.parse(v):v) as T ?? fallback;}catch{return fallback;}};
const uuid=(v:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const businessAccess=(paidUntil:string|null,graceDays:number,kind:string|null)=>{
 if(!paidUntil)return {state:"lapsed",kind,paid_until:null,days_left:0,locked:true};
 const paid=Date.parse(paidUntil),now=Date.now(),lockAt=paid+graceDays*86400000,days=(paid-now)/86400000;
 const state=now>=lockAt?"lapsed":now>=paid?"grace":kind==="trial"||kind==="development"?kind:"active";
 return {state,kind,label:kind==="trial"?"Free demo":kind==="development"?"Development access":null,
  paid_until:new Date(paid).toISOString(),lock_at:new Date(lockAt).toISOString(),
  days_left:kind==="development"?null:days>0?Math.max(0,Math.ceil(days)):0,locked:now>=lockAt};
};
const splitPresetRate=(rate:number)=>rate? [{name:"CGST",rate:Math.round(rate*500)/1000},{name:"SGST",rate:Math.round(rate*500)/1000}]:[];

const adminOnly=(c:any)=>c.get("platform").role==="super_admin";
const ensurePlatformPlans=async(db:D1Database)=>{
 const allFeatures=["advanced_reports","audit_log","brands","custom_roles","customers","email","integrations","inventory","loyalty","menu_ocr","offers","online_orders","online_store","qr_ordering","reports","staff","tables","kitchen"];
 const defaults=[
  {key:"basic",name:"Basic",description:"Single counter shops: billing, menu, customers and daily reports.",price:0,sort:1,features:["customers","reports","inventory","menu_ocr","offers","loyalty"],limits:{max_staff:2,max_products:500,max_locations:1}},
  {key:"standard",name:"Standard",description:"Restaurants and cafés: tables, kitchen display, QR ordering and staff.",price:0,sort:2,features:["tables","kitchen","qr_ordering","online_store","inventory","customers","loyalty","offers","email","staff","reports","menu_ocr"],limits:{max_staff:15,max_products:3000,max_locations:1}},
  {key:"pro",name:"Pro",description:"Large businesses, chains and cloud kitchens: everything.",price:0,sort:3,features:allFeatures,limits:{max_staff:null,max_products:null,max_locations:null}}
 ];
 await db.batch(defaults.map(plan=>db.prepare("INSERT OR IGNORE INTO plans(key,name,description,price_monthly,features,limits,is_active,sort_order) VALUES(?,?,?,?,?,?,1,?)").bind(plan.key,plan.name,plan.description,plan.price,JSON.stringify(plan.features),JSON.stringify(plan.limits),plan.sort)));
};

r.use("/platform/*",async(c,next)=>{
 const token=/^Bearer ([A-Za-z0-9._-]+)$/.exec(c.req.header("Authorization")||"")?.[1];
 if(!token)return fail(c,401,"UNAUTHENTICATED","Authentication required");
 try{
  const claims=await verifyBizSuitToken(token,c.env.JWT_SECRET,"access");
  if(claims.tenant_id!==null||claims.staff_id!==null)return fail(c,403,"PLATFORM_ONLY","Platform account required");
  const row=await c.env.DB.prepare(`SELECT gu.id,gu.email,gu.platform_role,gu.is_active,s.kind,s.revoked_at
   FROM user_sessions s JOIN global_users gu ON gu.id=s.user_id
   WHERE s.id=? AND s.user_id=? LIMIT 1`).bind(claims.sid,claims.sub).first<any>();
  if(!row||row.is_active!==1||row.kind!=="platform"||row.revoked_at||!["super_admin","support"].includes(row.platform_role))
   return fail(c,401,"SESSION_INVALID","Platform session is no longer active");
  c.set("platform",{id:row.id,email:row.email,role:row.platform_role});
  await next();
 }catch{return fail(c,401,"INVALID_TOKEN","Invalid or expired access token");}
});
const writeOnly=(c:any)=>adminOnly(c)?null:fail(c,403,"FORBIDDEN","Only super admins can change platform data");
const audit=async(c:any,action:string,target:string|null,details:unknown)=>{
 const p=c.get("platform");
 await c.env.DB.prepare("INSERT INTO platform_audit_logs(id,actor_user_id,actor_email,action,target_tenant_id,details) VALUES(?,?,?,?,?,?)")
 .bind(crypto.randomUUID(),p.id,p.email,action,target,details===undefined?null:JSON.stringify(details)).run();
};

r.get("/platform/me",c=>c.json({user_id:c.get("platform").id,email:c.get("platform").email,platform_role:c.get("platform").role,can_edit:adminOnly(c)}));

r.get("/platform/overview",async c=>{
 await ensurePlatformPlans(c.env.DB);
 const now=new Date(),monthStart=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)).toISOString(),nowIso=now.toISOString();
 const [statuses,plans,types,newBusinesses,subscriptions,expiring,locked,pending,settings]=await Promise.all([
  c.env.DB.prepare("SELECT status,COUNT(*) AS n FROM tenant_configs GROUP BY status").all<any>(),
  c.env.DB.prepare("SELECT COALESCE(plan_key,'pro') AS plan_key,COUNT(*) AS n FROM tenant_configs WHERE status='active' GROUP BY COALESCE(plan_key,'pro')").all<any>(),
  c.env.DB.prepare("SELECT COALESCE(gv.business_type,'restaurant') AS business_type,COUNT(*) AS n FROM global_vendors gv LEFT JOIN tenant_configs tc ON tc.vendor_id=gv.id WHERE COALESCE(tc.status,'active')<>'deleted' GROUP BY gv.business_type").all<any>(),
  c.env.DB.prepare("SELECT COUNT(*) AS n FROM global_vendors WHERE created_at>=?").bind(monthStart).first<any>(),
  c.env.DB.prepare("SELECT snap_entitlements,start_date FROM subscriptions").all<any>(),
  c.env.DB.prepare("SELECT COUNT(*) AS n FROM tenant_configs WHERE paid_until>? AND paid_until<=? AND status='active'").bind(nowIso,new Date(now.getTime()+7*86400000).toISOString()).first<any>(),
  c.env.DB.prepare("SELECT COUNT(*) AS n FROM tenant_configs WHERE status='active' AND (lapsed_at IS NOT NULL OR paid_until IS NULL OR datetime(paid_until,'+'||(SELECT COALESCE(value,'0') FROM platform_settings WHERE key='grace_days')||' days')<=datetime('now'))").first<any>(),
  c.env.DB.prepare("SELECT COUNT(*) AS n FROM subscription_requests WHERE status='pending'").first<any>(),
  c.env.DB.prepare("SELECT value FROM platform_settings WHERE key='jobs.subscription_check'").first<any>()
 ]);
 const byPlan=Object.fromEntries(plans.results.map((x:any)=>[x.plan_key,Number(x.n)]));
 const byType=Object.fromEntries(types.results.map((x:any)=>[x.business_type,Number(x.n)]));
 const revenue=subscriptions.results.reduce((sum:number,row:any)=>{
  const snapshot=parse<any>(row.snap_entitlements,{});
  const paidAt=Date.parse(snapshot.paid_at||row.start_date||"");
  return paidAt>=Date.parse(monthStart)?sum+Number(snapshot.amount_paid||0):sum;
 },0);
 const check=parse<any>(settings?.value,null);
 return c.json({
  businesses:Object.fromEntries(statuses.results.map((x:any)=>[x.status,Number(x.n)])),
  by_plan:byPlan,by_type:byType,new_this_month:Number(newBusinesses?.n||0),revenue_this_month:revenue,
  renewals_due_7_days:Number(expiring?.n||0),locked:Number(locked?.n||0),
  pending_payment_requests:Number(pending?.n||0),last_subscription_check:check
 });
});
r.get("/platform/businesses",async c=>{
 const q=(c.req.query("q")||"").trim().slice(0,80),status=c.req.query("status")||"",plan=c.req.query("plan")||"";
 const access=c.req.query("access")||"",limit=Math.min(200,Math.max(1,Number(c.req.query("limit")||50))),offset=Math.max(0,Number(c.req.query("offset")||0));
 const withCounts=c.req.query("with_counts")==="true";
 if(status&&!["active","suspended","deleted"].includes(status))return fail(c,422,"INVALID_STATUS","Invalid business status");
 if(access&&!["locked","trial","development","active","expiring"].includes(access))return fail(c,422,"INVALID_ACCESS","Invalid access filter");
 const setting=await c.env.DB.prepare("SELECT value FROM platform_settings WHERE key='grace_days'").first<any>();
 const graceDays=Math.max(0,Math.min(60,Number(parse(setting?.value,0)||0)));
 const rows=await c.env.DB.prepare(`SELECT gv.id,gv.name,COALESCE(gv.business_type,'restaurant') AS business_type,gv.created_at,
  COALESCE(tc.status,'active') AS status,tc.status_reason,tc.plan_key,tc.paid_until,tc.lapsed_at,tc.admin_notes,
  (SELECT u.id FROM users u WHERE u.tenant_id=gv.id AND u.role='owner' ORDER BY u.created_at LIMIT 1) AS owner_id,
  (SELECT u.username FROM users u WHERE u.tenant_id=gv.id AND u.role='owner' ORDER BY u.created_at LIMIT 1) AS owner_email,
  (SELECT u.full_name FROM users u WHERE u.tenant_id=gv.id AND u.role='owner' ORDER BY u.created_at LIMIT 1) AS owner_name,
  (SELECT gu.phone FROM users u JOIN global_users gu ON lower(gu.email)=lower(u.username) WHERE u.tenant_id=gv.id AND u.role='owner' ORDER BY u.created_at LIMIT 1) AS owner_phone,
  (SELECT COUNT(*) FROM users u WHERE u.tenant_id=gv.id AND u.is_active=1) AS staff_count,
  (SELECT MAX(o.created_at) FROM orders o WHERE o.tenant_id=gv.id) AS last_activity_at,
  COALESCE(tc.paid_until,(SELECT MAX(s.end_date) FROM subscriptions s WHERE s.vendor_id=gv.id)) AS effective_paid_until,
  (SELECT s.snap_entitlements FROM subscriptions s WHERE s.vendor_id=gv.id AND s.start_date<=? AND s.end_date>? ORDER BY s.start_date DESC LIMIT 1) AS current_snapshot,
  (SELECT s.snap_entitlements FROM subscriptions s WHERE s.vendor_id=gv.id ORDER BY s.start_date DESC LIMIT 1) AS latest_snapshot
 FROM global_vendors gv LEFT JOIN tenant_configs tc ON tc.vendor_id=gv.id
 WHERE (?='' OR gv.name LIKE '%'||?||'%' OR gv.id LIKE '%'||?||'%' OR EXISTS(SELECT 1 FROM users u WHERE u.tenant_id=gv.id AND u.role='owner' AND u.username LIKE '%'||?||'%'))
 AND (?='' OR COALESCE(tc.status,'active')=?)
 AND (?='' OR COALESCE(tc.plan_key,'pro')=?) ORDER BY gv.created_at DESC LIMIT 10000`)
 .bind(new Date().toISOString(),new Date().toISOString(),q,q,q,q,status,status,plan,plan).all<any>();
 const all=(rows.results||[]).map((row:any)=>{
  const current=parse<any>(row.current_snapshot,null),latest=parse<any>(row.latest_snapshot,{});
  const kind=current?.kind||latest?.kind||null,paidUntil=row.effective_paid_until||null;
  const accessInfo=businessAccess(paidUntil,graceDays,kind);
  return {id:row.id,name:row.name,business_type:row.business_type,status:row.status,status_reason:row.status_reason,
   plan_key:row.plan_key||"pro",owner:{name:row.owner_name||null,email:row.owner_email||null,phone:row.owner_phone||null},
   staff_count:Number(row.staff_count||0),created_at:row.created_at,paid_until:paidUntil,
   subscription_status:!paidUntil?"none":["lapsed","grace"].includes(accessInfo.state)?"expired":"active",
   last_activity_at:row.last_activity_at||null,access:accessInfo,locked:accessInfo.locked,lapsed_at:row.lapsed_at||null};
 });
 const counts:Record<string,number>={all:all.length,locked:0,trial:0,development:0,active:0,expiring:0};
 const now=Date.now();
 for(const item of all){
  if(item.locked)counts.locked++;
  if(item.access.state==="trial")counts.trial++;
  if(item.access.state==="development")counts.development++;
  if(item.paid_until&&Date.parse(item.paid_until)>now)counts.active++;
  if(item.paid_until&&Date.parse(item.paid_until)>now&&Date.parse(item.paid_until)<=now+7*86400000)counts.expiring++;
 }
 const filtered=access==="locked"?all.filter(x=>x.locked):
  access==="trial"?all.filter(x=>x.access.state==="trial"):
  access==="development"?all.filter(x=>x.access.state==="development"):
  access==="active"?all.filter(x=>x.paid_until&&Date.parse(x.paid_until)>now):
  access==="expiring"?all.filter(x=>x.paid_until&&Date.parse(x.paid_until)>now&&Date.parse(x.paid_until)<=now+7*86400000):all;
 return c.json({total:filtered.length,items:filtered.slice(offset,offset+limit),counts:withCounts?counts:null});
});

r.get("/platform/businesses/:id",async c=>{
 const id=c.req.param("id");if(!uuid(id))return fail(c,422,"INVALID_ID","Invalid business id");
 const business=await c.env.DB.prepare(`SELECT gv.*,tc.status,tc.status_reason,tc.plan_key,tc.feature_overrides,tc.limit_overrides,tc.admin_notes,tc.paid_until,tc.lapsed_at
  FROM global_vendors gv LEFT JOIN tenant_configs tc ON tc.vendor_id=gv.id WHERE gv.id=?`).bind(id).first<any>();
 if(!business)return fail(c,404,"NOT_FOUND","Business not found");
 const [staff,subs,settings,plan,products,lastOrder,graceRow]=await Promise.all([
  c.env.DB.prepare("SELECT id,username,full_name,role,is_active,created_at FROM users WHERE tenant_id=? ORDER BY created_at").bind(id).all<any>(),
  c.env.DB.prepare("SELECT id,start_date,end_date,snap_entitlements FROM subscriptions WHERE vendor_id=? ORDER BY start_date DESC LIMIT 100").bind(id).all<any>(),
  c.env.DB.prepare("SELECT address,phone,email,gstin,gst_registration,disabled_modules FROM business_settings WHERE tenant_id=?").bind(id).first<any>(),
  c.env.DB.prepare("SELECT key,name,price_monthly,features,limits FROM plans WHERE key=?").bind(business.plan_key||"pro").first<any>(),
  c.env.DB.prepare("SELECT COUNT(*) AS total FROM products WHERE tenant_id=? AND is_active=1").bind(id).first<any>(),
  c.env.DB.prepare("SELECT MAX(created_at) AS last_activity_at FROM orders WHERE tenant_id=?").bind(id).first<any>(),
  c.env.DB.prepare("SELECT value FROM platform_settings WHERE key='grace_days'").first<any>()
 ]);
 const owners=(staff.results||[]).filter((x:any)=>x.role==="owner");
 const owner=owners[0]||null;
 const account=owner?await c.env.DB.prepare("SELECT phone,full_name FROM global_users WHERE lower(email)=lower(?)").bind(owner.username).first<any>():null;
 const history=subs.results||[],now=Date.now();
 const running=history.find((x:any)=>Date.parse(x.start_date)<=now&&Date.parse(x.end_date)>now);
 const currentSnapshot=parse<any>(running?.snap_entitlements,{});
 const latestSnapshot=parse<any>(history[0]?.snap_entitlements,{});
 const kind=currentSnapshot.kind||latestSnapshot.kind||null;
 const paidUntil=business.paid_until||history[0]?.end_date||null;
 const graceDays=Math.max(0,Math.min(60,Number(parse(graceRow?.value,0)||0)));
 const access=businessAccess(paidUntil,graceDays,kind);
 const planFeatures=parse<string[]>(plan?.features,[]);
 const overrides=parse<Record<string,boolean>>(business.feature_overrides,{});
 const hidden=parse<string[]>(settings?.disabled_modules,[]);
 const planFeatureSet=new Set(planFeatures);
 for(const [key,value] of Object.entries(overrides)){if(value)planFeatureSet.add(key);else planFeatureSet.delete(key);}
 const effective=[...planFeatureSet].filter(key=>!hidden.includes(key)).sort();
 const limits={...parse<Record<string,number|null>>(plan?.limits,{}),...parse<Record<string,number|null>>(business.limit_overrides,{})};
 const snapshotRows=history.map((x:any)=>({...parse<any>(x.snap_entitlements,{}),id:x.id,start_date:x.start_date,end_date:x.end_date}));
 return c.json({
  id:business.id,name:business.name,business_type:business.business_type||"restaurant",status:business.status||"active",
  status_reason:business.status_reason||null,plan_key:business.plan_key||"pro",
  owner:{name:account?.full_name||owner?.full_name||null,email:owner?.username||null,phone:account?.phone||null},
  staff_count:(staff.results||[]).filter((x:any)=>x.is_active===1).length,created_at:business.created_at,
  paid_until:paidUntil,subscription_status:!paidUntil?"none":["lapsed","grace"].includes(access.state)?"expired":"active",
  last_activity_at:lastOrder?.last_activity_at||null,access,locked:access.locked,lapsed_at:business.lapsed_at||null,
  admin_notes:business.admin_notes||null,feature_overrides:overrides,limit_overrides:parse(business.limit_overrides,{}),
  effective_features:effective,plan_features:[...planFeatureSet].sort(),hidden_by_owner:hidden,limits,
  products:Number(products?.total||0),
  settings:settings?{address:settings.address,phone:settings.phone,email:settings.email,gstin:settings.gstin,gst_registration:settings.gst_registration}:null,
  staff:(staff.results||[]).map((x:any)=>({id:x.id,name:x.full_name,email:x.username,role:x.role,is_active:!!x.is_active})),
  subscriptions:snapshotRows,features_catalog:FEATURE_CATALOG.map(([key,name])=>({key,name})),
  development:kind==="development",plan_default_features:planFeatures
 });
});
r.put("/platform/businesses/:id",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id");if(!uuid(id))return fail(c,422,"INVALID_ID","Invalid business id");
 const body=await c.req.json().catch(()=>null);if(!body||typeof body!=="object"||Array.isArray(body))return fail(c,422,"VALIDATION_ERROR","Invalid business update");
 const current=await c.env.DB.prepare("SELECT status FROM tenant_configs WHERE vendor_id=?").bind(id).first<any>();
 if(!current)return fail(c,404,"NOT_FOUND","Business not found");
 const status=body.status??current.status;
 if(!["active","suspended","deleted"].includes(status))return fail(c,422,"VALIDATION_ERROR","Invalid status");
 if(body.plan_key!==undefined&&body.plan_key!==null&&!await c.env.DB.prepare("SELECT key FROM plans WHERE key=?").bind(body.plan_key).first())return fail(c,404,"PLAN_NOT_FOUND","Plan not found");
 const feature=body.feature_overrides===undefined?undefined:JSON.stringify(body.feature_overrides);
 const limits=body.limit_overrides===undefined?undefined:JSON.stringify(body.limit_overrides);
 await c.env.DB.prepare(`UPDATE tenant_configs SET status=?,status_reason=?,plan_key=COALESCE(?,plan_key),
 feature_overrides=COALESCE(?,feature_overrides),limit_overrides=COALESCE(?,limit_overrides),admin_notes=COALESCE(?,admin_notes)
 WHERE vendor_id=?`).bind(status,body.status_reason??null,body.plan_key??null,feature??null,limits??null,body.admin_notes??null,id).run();
 await audit(c,"business.update",id,{status,plan_key:body.plan_key??null});
 return r.request(`/platform/businesses/${id}`,{headers:{Authorization:c.req.header("Authorization")||""}},c.env);
});

const FEATURE_CATALOG=[
 ["tables","Tables & dine-in"],["kitchen","Kitchen display & KOTs"],["online_orders","Online channel integrations"],
 ["qr_ordering","QR table ordering"],["online_store","Online store"],["inventory","Stock & inventory"],
 ["customers","Customers & CRM"],["loyalty","Loyalty points & rewards"],["offers","Offers & discounts"],
 ["email","Customer emails"],["brands","Multiple brands"],["staff","Staff accounts"],
 ["custom_roles","Custom roles & permissions"],["reports","Sales reports"],["advanced_reports","Advanced reports"],
 ["menu_ocr","Menu photo scanning"],["integrations","Webhooks & integrations"],["audit_log","Audit log"]
] as const;
const platformPlanList=async(db:D1Database)=>{
 await ensurePlatformPlans(db);
 const [rows,counts]=await Promise.all([
  db.prepare("SELECT * FROM plans ORDER BY sort_order,name").all<any>(),
  db.prepare("SELECT plan_key,COUNT(*) AS total FROM tenant_configs WHERE status<>'deleted' GROUP BY plan_key").all<any>()
 ]);
 const countMap=new Map((counts.results||[]).map((x:any)=>[x.plan_key,Number(x.total)]));
 const plans=(rows.results||[]).map((x:any)=>{
  const features=parse<string[]>(x.features,[]),limits=parse(x.limits,{}),billing=parse<Array<{months:number;price?:number|null;label?:string|null}>|null>(x.billing_options,null);
  const options=billing?.length?billing:[1,3,6,12].map(months=>({months}));
  const monthly=Math.round(Number(x.price_monthly||0)*100);
  const price_options=options.map((option:any)=>{
   const full=monthly*option.months,price=option.price==null?full:Math.round(Number(option.price)*100);
   return {months:option.months,price:price/100,label:option.label||({1:"Monthly",3:"Quarterly",6:"Half-yearly",12:"Yearly"} as any)[option.months]||`${option.months} months`,
    per_month:Math.round(price/option.months)/100,saving:Math.max(0,full-price)/100};
  });
  return {key:x.key,name:x.name,description:x.description,price_monthly:Number(x.price_monthly||0),features,limits,
   is_active:!!x.is_active,sort_order:Number(x.sort_order||0),businesses:countMap.get(x.key)||0,billing_options:billing||[],price_options};
 });
 return {plans,features:FEATURE_CATALOG.map(([key,name])=>({key,name}))};
};
r.get("/platform/plans",async c=>c.json(await platformPlanList(c.env.DB)));
const savePlan=async(c:any,key:string,b:any)=>{
 const denied=writeOnly(c);if(denied)return denied;
 if(!/^[a-z0-9_]{2,40}$/.test(key)||!b||typeof b.name!=="string"||b.name.trim().length<2||b.name.length>60||
  typeof b.price_monthly!=="number"||!Number.isFinite(b.price_monthly)||b.price_monthly<0||!Array.isArray(b.features)||
  !b.features.every((x:any)=>typeof x==="string"&&FEATURE_CATALOG.some(f=>f[0]===x))||
  !b.limits||typeof b.limits!=="object"||Array.isArray(b.limits)||
  (b.billing_options!=null&&(!Array.isArray(b.billing_options)||!b.billing_options.every((x:any)=>Number.isInteger(x.months)&&x.months>=1&&x.months<=60&&(x.price==null||(typeof x.price==="number"&&Number.isFinite(x.price)&&x.price>=0))))))
  return fail(c,422,"VALIDATION_ERROR","Invalid plan details");
 await c.env.DB.prepare(`INSERT INTO plans(key,name,description,price_monthly,features,limits,is_active,sort_order,billing_options)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name,description=excluded.description,price_monthly=excluded.price_monthly,features=excluded.features,limits=excluded.limits,is_active=excluded.is_active,sort_order=excluded.sort_order,billing_options=excluded.billing_options,updated_at=CURRENT_TIMESTAMP`)
 .bind(key,b.name.trim(),b.description??null,b.price_monthly,JSON.stringify([...new Set(b.features)]),JSON.stringify(b.limits),b.is_active===false?0:1,Number(b.sort_order)||0,b.billing_options?.length?JSON.stringify(b.billing_options):null).run();
 await audit(c,"plan.save",null,{key});
 return c.json(await platformPlanList(c.env.DB));
};
r.post("/platform/plans",async c=>{
 const b=await c.req.json<any>().catch(()=>null);
 return savePlan(c,b?.key,b);
});
r.put("/platform/plans/:key",async c=>{
 const b=await c.req.json<any>().catch(()=>null);
 return savePlan(c,c.req.param("key"),b);
});


r.get("/platform/subscription-requests",async c=>{
 const status=c.req.query("status")||"pending",q=(c.req.query("q")||"").trim().slice(0,80);
 const limit=Math.min(500,Math.max(1,Number(c.req.query("limit")||100))),offset=Math.max(0,Number(c.req.query("offset")||0));
 if(!["pending","approved","rejected","all"].includes(status))return fail(c,422,"INVALID_STATUS","Invalid status filter");
 const where="(?='all' OR sr.status=?) AND (?='' OR gv.name LIKE '%'||?||'%' OR COALESCE(sr.reference,'') LIKE '%'||?||'%' OR COALESCE(sr.requested_by,'') LIKE '%'||?||'%')";
 const [count,counts,rows]=await Promise.all([
  c.env.DB.prepare(`SELECT COUNT(*) AS total FROM subscription_requests sr JOIN global_vendors gv ON gv.id=sr.vendor_id WHERE ${where}`).bind(status,status,q,q,q,q).first<any>(),
  c.env.DB.prepare("SELECT status,COUNT(*) AS n FROM subscription_requests GROUP BY status").all<any>(),
  c.env.DB.prepare(`SELECT sr.*,gv.name AS business_name FROM subscription_requests sr JOIN global_vendors gv ON gv.id=sr.vendor_id
   WHERE ${where} ORDER BY sr.created_at DESC LIMIT ? OFFSET ?`).bind(status,status,q,q,q,q,limit,offset).all<any>()
 ]);
 c.header("X-Total-Count",String(count?.total||0));
 const byStatus=Object.fromEntries((counts.results||[]).map((x:any)=>[x.status,Number(x.n)]));
 c.header("X-Counts",JSON.stringify({...byStatus,all:Object.values(byStatus).reduce((a:any,b:any)=>a+Number(b),0)}));
 const items=[];
 for(const row of rows.results||[]){
  let expected:any={};
  if(row.status==="pending"){
   const plan=await c.env.DB.prepare("SELECT price_monthly,billing_options FROM plans WHERE key=?").bind(row.plan_key).first<any>();
   if(plan){
    const opts=parse<Array<{months:number;price?:number|null}>>(plan.billing_options,[]);
    const opt=opts.find((x)=>x.months===Number(row.months));
    expected.expected_amount=opt?.price!=null?Number(opt.price):Number(plan.price_monthly||0)*Number(row.months);
   }
  }
  items.push({id:row.id,business_id:row.vendor_id,business_name:row.business_name,plan_key:row.plan_key,months:Number(row.months),
   offer_code:row.offer_code,amount:Number(row.amount),method:row.method,reference:row.reference,note:row.note,status:row.status,
   requested_by:row.requested_by,reviewed_by:row.reviewed_by,review_note:row.review_note,created_at:row.created_at,reviewed_at:row.reviewed_at,...expected});
 }
 return c.json(items);
});
r.post("/platform/subscription-requests/:id/review",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||!["approve","reject"].includes(b.action))return fail(c,422,"VALIDATION_ERROR","Invalid payment review");
 const req=await c.env.DB.prepare("SELECT * FROM subscription_requests WHERE id=?").bind(id).first<any>();
 if(!req)return fail(c,404,"NOT_FOUND","Payment request not found");
 if(req.status!=="pending")return fail(c,409,"ALREADY_REVIEWED","Payment request was already reviewed");
 if(b.action==="reject"&&(typeof b.note!=="string"||b.note.trim().length<2))return fail(c,422,"NOTE_REQUIRED","A rejection reason is required");
 const now=new Date().toISOString(),p=c.get("platform");
 let approvalRecord:any=null;
 if(b.action==="approve"){
  const plan=await c.env.DB.prepare("SELECT key,name,price_monthly,features,limits,billing_options FROM plans WHERE key=? AND is_active=1").bind(req.plan_key).first<any>();
  if(!plan)return fail(c,404,"PLAN_NOT_FOUND","Plan not found or inactive");
  const config=await c.env.DB.prepare("SELECT paid_until FROM tenant_configs WHERE vendor_id=?").bind(req.vendor_id).first<any>();
  if(!config)return fail(c,404,"NOT_FOUND","Business not found");
  let offer:any=null,extraDays=0,discount=0;
  if(req.offer_code&&!b.ignore_offer){
   offer=await c.env.DB.prepare("SELECT * FROM subscription_offers WHERE upper(code)=?").bind(String(req.offer_code).toUpperCase()).first<any>();
   if(!offer)return fail(c,404,"OFFER_NOT_FOUND","Subscription offer not found");
   const paid=await c.env.DB.prepare("SELECT snap_entitlements FROM subscriptions WHERE vendor_id=?").bind(req.vendor_id).all<any>();
   const hasPaid=(paid.results||[]).some((x:any)=>parse<any>(x.snap_entitlements,{}).kind==="paid");
   const keys=parse<string[]|null>(offer.plan_keys,null);
   if(!offer.is_active||(offer.starts_at&&Date.parse(offer.starts_at)>Date.now())||(offer.ends_at&&Date.parse(offer.ends_at)<=Date.now())||
    (offer.max_redemptions&&Number(offer.redemptions)>=Number(offer.max_redemptions))||(keys?.length&&!keys.includes(plan.key))||
    Number(req.months)<Number(offer.min_months||1)||(offer.new_businesses_only&&hasPaid))return fail(c,409,"OFFER_NOT_ELIGIBLE","The claimed offer is no longer valid; retry while ignoring the offer");
   extraDays=Number(offer.extra_days||0);
   const list=planPrice(plan,Number(req.months));
   discount=offer.discount_type==="percent"?Math.round(list*Math.min(100,Number(offer.discount_value))/100):offer.discount_type==="flat"?Math.min(list,Math.round(Number(offer.discount_value)*100)):0;
  }
  const start=Math.max(Date.now(),Date.parse(config.paid_until||"")||0),startIso=new Date(start).toISOString(),end=new Date(start+(Number(req.months)*30+extraDays)*86400000).toISOString();
  const subscriptionId=crypto.randomUUID(),listPrice=planPrice(plan,Number(req.months));
  const snapshot={kind:"paid",plan_key:plan.key,plan_name:plan.name,features:parse(plan.features,[]),limits:parse(plan.limits,{}),
   price_monthly:Number(plan.price_monthly||0),months:req.months,amount_paid:Number(b.amount_paid??req.amount),payment_method:req.method,
   payment_reference:req.reference,note:b.note??req.note,recorded_by:p.email,offer:offer?{id:offer.id,code:offer.code,name:offer.name}:null,
   paid_at:now,list_price:listPrice/100,discount:discount/100,extra_days:extraDays,amount_due:(listPrice-discount)/100};
  approvalRecord={id:subscriptionId,start_date:startIso,end_date:end,paid_until:end,plan_key:plan.key,plan_name:plan.name,
   features:snapshot.features,limits:snapshot.limits,price_monthly:snapshot.price_monthly,months:req.months,
   amount_paid:snapshot.amount_paid,payment_method:req.method,payment_reference:req.reference,note:snapshot.note,
   recorded_by:p.email,kind:"paid",list_price:listPrice/100,discount:discount/100,extra_days:extraDays,
   amount_due:(listPrice-discount)/100,offer:snapshot.offer,paid_at:now};
  const statements=[
   c.env.DB.prepare("INSERT INTO subscriptions(id,vendor_id,snap_entitlements,start_date,end_date) VALUES(?,?,?,?,?)").bind(subscriptionId,req.vendor_id,JSON.stringify(snapshot),startIso,end),
   c.env.DB.prepare("UPDATE tenant_configs SET paid_until=?,status='active',lapsed_at=NULL,plan_key=? WHERE vendor_id=?").bind(end,plan.key,req.vendor_id),
   c.env.DB.prepare("UPDATE subscription_requests SET status='approved',reviewed_by=?,review_note=?,reviewed_at=? WHERE id=? AND status='pending'").bind(p.email,b.note??null,now,id)
  ];
  if(offer)statements.push(c.env.DB.prepare("UPDATE subscription_offers SET redemptions=redemptions+1 WHERE id=? AND (max_redemptions IS NULL OR redemptions<max_redemptions)").bind(offer.id));
  const saved=await c.env.DB.batch(statements);
  if(saved.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not approve payment request");
 }else{
  await c.env.DB.prepare("UPDATE subscription_requests SET status='rejected',reviewed_by=?,review_note=?,reviewed_at=? WHERE id=? AND status='pending'").bind(p.email,b.note.trim(),now,id).run();
 }
 await audit(c,"subscription_request."+b.action,req.vendor_id,{request_id:id,reference:req.reference});
 return c.json(b.action==="approve"?{status:"approved",...approvalRecord}:{status:"rejected"});
});

r.post("/platform/subscription-requests/:id/approve",async c=>{
 const body=await c.req.json<any>().catch(()=>null);
 if(!body|| (body.note!=null&&(typeof body.note!=="string"||body.note.length>300)) ||
  (body.amount_paid!=null&&(typeof body.amount_paid!=="number"||!Number.isFinite(body.amount_paid)||body.amount_paid<0||body.amount_paid>10000000)) ||
  (body.ignore_offer!==undefined&&typeof body.ignore_offer!=="boolean"))return fail(c,422,"VALIDATION_ERROR","Invalid approval details");
 return r.request(`/platform/subscription-requests/${c.req.param("id")}/review`,{
  method:"POST",headers:{Authorization:c.req.header("Authorization")||"","Content-Type":"application/json"},
  body:JSON.stringify({action:"approve",note:body.note,amount_paid:body.amount_paid,ignore_offer:body.ignore_offer})
 },c.env);
});
r.post("/platform/subscription-requests/:id/reject",async c=>{
 const body=await c.req.json<any>().catch(()=>null);
 if(!body||typeof body.note!=="string"||body.note.trim().length<2||body.note.length>300)return fail(c,422,"NOTE_REQUIRED","A rejection reason is required");
 return r.request(`/platform/subscription-requests/${c.req.param("id")}/review`,{
  method:"POST",headers:{Authorization:c.req.header("Authorization")||"","Content-Type":"application/json"},
  body:JSON.stringify({action:"reject",note:body.note})
 },c.env);
});

r.get("/platform/owner-requests",async c=>{
 const status=c.req.query("status")||"pending",q=(c.req.query("q")||"").trim().slice(0,80);
 const limit=Math.min(500,Math.max(1,Number(c.req.query("limit")||100))),offset=Math.max(0,Number(c.req.query("offset")||0));
 if(!["pending","done","rejected","all"].includes(status))return fail(c,422,"INVALID_STATUS","Invalid owner request status");
 const where="(?='all' OR o.status=?) AND (?='' OR g.name LIKE '%'||?||'%' OR o.message LIKE '%'||?||'%' OR COALESCE(o.requested_by,'') LIKE '%'||?||'%')";
 const [count,counts,rows]=await Promise.all([
  c.env.DB.prepare(`SELECT COUNT(*) AS total FROM owner_requests o JOIN global_vendors g ON g.id=o.vendor_id WHERE ${where}`).bind(status,status,q,q,q,q).first<any>(),
  c.env.DB.prepare("SELECT status,COUNT(*) AS n FROM owner_requests GROUP BY status").all<any>(),
  c.env.DB.prepare(`SELECT o.*,g.name AS business_name FROM owner_requests o JOIN global_vendors g ON g.id=o.vendor_id
   WHERE ${where} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`).bind(status,status,q,q,q,q,limit,offset).all<any>()
 ]);
 c.header("X-Total-Count",String(count?.total||0));
 const byStatus=Object.fromEntries((counts.results||[]).map((x:any)=>[x.status,Number(x.n)]));
 c.header("X-Counts",JSON.stringify({...byStatus,all:Object.values(byStatus).reduce((a:any,b:any)=>a+Number(b),0)}));
 return c.json((rows.results||[]).map((x:any)=>({id:x.id,business_id:x.vendor_id,business_name:x.business_name,kind:x.kind,
  order_ids:parse(x.order_ids,[]),message:x.message,status:x.status,requested_by:x.requested_by,handled_by:x.handled_by,
  action_taken:x.action_taken,response:x.response,created_at:x.created_at,handled_at:x.handled_at})));
});
r.post("/platform/owner-requests/:id/resolve",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||!["none","archive","delete"].includes(b.action)||typeof b.response!=="string"||b.response.trim().length<2)return fail(c,422,"VALIDATION_ERROR","Invalid resolution");
 const row=await c.env.DB.prepare("SELECT * FROM owner_requests WHERE id=? AND status='pending'").bind(id).first<any>();
 if(!row)return fail(c,404,"NOT_FOUND","Pending owner request not found");
 const ids=parse<string[]>(row.order_ids,[]);
 if(b.action==="archive"&&ids.length){
  const validIds=ids.filter((value)=>uuid(value));
  const placeholders=validIds.map(()=>"?").join(",");
  const orders=validIds.length?await c.env.DB.prepare("SELECT id,status FROM orders WHERE tenant_id=? AND id IN ("+placeholders+")").bind(row.vendor_id,...validIds).all<any>():{results:[]};
  if((orders.results||[]).some((x:any)=>!["completed","cancelled","merged"].includes(x.status)))
   return fail(c,409,"OPEN_BILLS","Open bills must be settled or cancelled before archiving");
  if(validIds.length)await c.env.DB.prepare("UPDATE orders SET archived_at=?,archived_reason=? WHERE tenant_id=? AND id IN ("+placeholders+")")
   .bind(new Date().toISOString(),"Owner request: "+b.response.trim().slice(0,170),row.vendor_id,...validIds).run();
 }
 if(b.action==="delete")return fail(c,409,"DELETE_REQUIRES_RECORDS_SERVICE","Permanent deletion must use the audited records service; this endpoint will not bypass stock/loyalty reversal.");
 const now=new Date().toISOString();
 await c.env.DB.prepare("UPDATE owner_requests SET status=?,action_taken=?,response=?,handled_by=?,handled_at=? WHERE id=? AND status='pending'")
 .bind(b.action==="none"?"rejected":"done",b.action==="archive"?"archived":"none",b.response.trim(),c.get("platform").email,now,id).run();
 await audit(c,"owner_request.resolve",row.vendor_id,{request_id:id,action:b.action,response:b.response.trim()});
 return c.json({success:true,status:b.action==="none"?"rejected":"done"});
});

const offerSummary=(o:any)=>{
 const parts:string[]=[];
 if(o.discount_type==="percent"&&Number(o.discount_value))parts.push(`${Number(o.discount_value)}% off`);
 else if(o.discount_type==="flat"&&Number(o.discount_value))parts.push(`Rs.${Number(o.discount_value).toFixed(0)} off`);
 if(Number(o.extra_days))parts.push(`${o.extra_days} extra days free`);
 if(Number(o.min_months||1)>1)parts.push(`on ${o.min_months}+ months`);
 const plans=parse<string[]|null>(o.plan_keys,null);if(plans?.length)parts.push("on "+plans.join(", "));
 return parts.join(" ")||o.name;
};
const serializeOffer=(o:any)=>({...o,discount_value:Number(o.discount_value||0),extra_days:Number(o.extra_days||0),
 plan_keys:parse<string[]|null>(o.plan_keys,null),min_months:Number(o.min_months||1),max_redemptions:o.max_redemptions===null?null:Number(o.max_redemptions),
 redemptions:Number(o.redemptions||0),new_businesses_only:Boolean(o.new_businesses_only),show_to_owners:Boolean(o.show_to_owners),
 is_active:Boolean(o.is_active),summary:offerSummary(o)});
r.get("/platform/subscription-offers",async c=>{
 const rows=await c.env.DB.prepare("SELECT * FROM subscription_offers ORDER BY is_active DESC,created_at DESC").all<any>();
 return c.json(rows.results.map(serializeOffer));
});
async function saveSubscriptionOffer(c:any,id:string,body:any,action:string){
 const denied=writeOnly(c);if(denied)return denied;
 if(body&&typeof body==="object"&&!Array.isArray(body))body={...body,discount_type:body.discount_type??"percent",discount_value:body.discount_value??0,extra_days:body.extra_days??0,min_months:body.min_months??1,new_businesses_only:body.new_businesses_only??false,show_to_owners:body.show_to_owners??true,is_active:body.is_active??true};
 if(!body||typeof body!=="object"||Array.isArray(body)||typeof body.name!=="string"||body.name.trim().length<2||body.name.trim().length>80||
 !["percent","flat","none"].includes(body.discount_type)||typeof body.discount_value!=="number"||!Number.isFinite(body.discount_value)||body.discount_value<0||body.discount_value>1000000||
 !Number.isInteger(body.extra_days)||body.extra_days<0||body.extra_days>730||!Number.isInteger(body.min_months)||body.min_months<1||body.min_months>60||
 (body.discount_type==="percent"&&body.discount_value>100)||(body.discount_type==="none"&&body.extra_days===0)||
 (body.code!==undefined&&body.code!==null&&body.code!==""&&(typeof body.code!=="string"||!/^[A-Za-z0-9_-]{3,30}$/.test(body.code)))||
 (body.description!==undefined&&body.description!==null&&(typeof body.description!=="string"||body.description.length>300))||
 (body.max_redemptions!==undefined&&body.max_redemptions!==null&&(!Number.isInteger(body.max_redemptions)||body.max_redemptions<1))||
 (body.plan_keys!==undefined&&body.plan_keys!==null&&(!Array.isArray(body.plan_keys)||body.plan_keys.length>100||!body.plan_keys.every((x:any)=>typeof x==="string"&&x.length<=40)))||
 (body.new_businesses_only!==undefined&&typeof body.new_businesses_only!=="boolean")||(body.show_to_owners!==undefined&&typeof body.show_to_owners!=="boolean")||(body.is_active!==undefined&&typeof body.is_active!=="boolean")||
 (body.starts_at&&Number.isNaN(Date.parse(body.starts_at)))||(body.ends_at&&Number.isNaN(Date.parse(body.ends_at)))||
 (body.starts_at&&body.ends_at&&Date.parse(body.ends_at)<=Date.parse(body.starts_at)))
 return fail(c,422,"VALIDATION_ERROR","Invalid subscription offer details");
 const planKeys=[...new Set((body.plan_keys||[]) as string[])];
 for(const key of planKeys)if(!await c.env.DB.prepare("SELECT key FROM plans WHERE key=?").bind(key).first())return fail(c,404,"PLAN_NOT_FOUND",`Unknown plan: ${key}`);
 const code=typeof body.code==="string"?body.code.trim().toUpperCase()||null:null;
 if(code&&await c.env.DB.prepare("SELECT id FROM subscription_offers WHERE code=? AND id<>?").bind(code,id).first())return fail(c,409,"DUPLICATE_CODE","Another offer uses this code");
 const current=await c.env.DB.prepare("SELECT id FROM subscription_offers WHERE id=?").bind(id).first();
 if(action==="subscription_offer.update"&&!current)return fail(c,404,"NOT_FOUND","Subscription offer not found");
 const fields=[body.name.trim(),body.description??null,code,body.discount_type,body.discount_value,body.extra_days,planKeys.length?JSON.stringify(planKeys):null,body.min_months,
 body.starts_at?new Date(body.starts_at).toISOString():null,body.ends_at?new Date(body.ends_at).toISOString():null,body.max_redemptions??null,
 body.new_businesses_only?1:0,body.show_to_owners===false?0:1,body.is_active===false?0:1];
 try{
  if(action==="subscription_offer.create")await c.env.DB.prepare(`INSERT INTO subscription_offers(id,name,description,code,discount_type,discount_value,extra_days,plan_keys,min_months,starts_at,ends_at,max_redemptions,new_businesses_only,show_to_owners,is_active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,...fields).run();
  else await c.env.DB.prepare(`UPDATE subscription_offers SET name=?,description=?,code=?,discount_type=?,discount_value=?,extra_days=?,plan_keys=?,min_months=?,starts_at=?,ends_at=?,max_redemptions=?,new_businesses_only=?,show_to_owners=?,is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(...fields,id).run();
 }catch{return fail(c,409,"OFFER_CONFLICT","Could not save the offer because its code or ID conflicts with another record");}
 const saved=await c.env.DB.prepare("SELECT * FROM subscription_offers WHERE id=?").bind(id).first() as any;
 await audit(c,action,null,{name:saved.name,code:saved.code,summary:offerSummary(saved)});
 return c.json(serializeOffer(saved),action==="subscription_offer.create"?201:200);
}
r.post("/platform/subscription-offers",async c=>{
 const body=await c.req.json<any>().catch(()=>null);
 return saveSubscriptionOffer(c,crypto.randomUUID(),body,"subscription_offer.create");
});
r.put("/platform/subscription-offers/:id",async c=>{
 const id=c.req.param("id");if(!uuid(id))return fail(c,422,"INVALID_ID","Invalid offer id");
 const body=await c.req.json<any>().catch(()=>null);
 return saveSubscriptionOffer(c,id,body,"subscription_offer.update");
});

r.get("/platform/audit",async c=>{
 const businessId=c.req.query("business_id")||"",limit=Math.min(500,Math.max(1,Number(c.req.query("limit")||100)));
 if(businessId&&!uuid(businessId))return fail(c,422,"INVALID_ID","Invalid business id");
 const rows=await c.env.DB.prepare("SELECT * FROM platform_audit_logs WHERE (?='' OR target_tenant_id=?) ORDER BY created_at DESC LIMIT ?")
  .bind(businessId,businessId,limit).all<any>();
 return c.json((rows.results||[]).map((x:any)=>({id:x.id,actor_email:x.actor_email,action:x.action,business_id:x.target_tenant_id||null,
  details:parse(x.details,null),created_at:x.created_at})));
});
r.get("/platform/settings",async c=>{
 const rows=await c.env.DB.prepare("SELECT key,value FROM platform_settings").all<any>();
 return c.json(Object.fromEntries(rows.results.map((x:any)=>[x.key,parse(x.value,x.value)])));
});
r.put("/platform/settings",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const b=await c.req.json<any>().catch(()=>null);
 const payment=b?.payment;
 if(payment!==undefined&&(!payment||typeof payment!=="object"||Array.isArray(payment)||Object.entries(payment).some(([key,value])=>!["upi_id","payee_name","bank_details","support_phone","support_email","instructions"].includes(key)||typeof value!=="string"||value.length>600)))return fail(c,422,"VALIDATION_ERROR","Invalid payment settings");
 if(!b||!Number.isInteger(b.trial_days)||b.trial_days<0||b.trial_days>365||!Number.isInteger(b.grace_days)||b.grace_days<0||b.grace_days>60||!Number.isInteger(b.reminder_days)||b.reminder_days<0||b.reminder_days>60)return fail(c,422,"VALIDATION_ERROR","Invalid platform settings");
 const entries:[string,unknown][]=[["trial_days",b.trial_days],["grace_days",b.grace_days],["reminder_days",b.reminder_days]];
 if(payment!==undefined)entries.push(["payment",payment]);
 await c.env.DB.batch(entries.map(([k,v])=>c.env.DB.prepare("INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").bind(k,typeof v==="string"?v:JSON.stringify(v))));
 await audit(c,"platform.settings",null,b);
 const rows=await c.env.DB.prepare("SELECT key,value FROM platform_settings").all<any>();
 return c.json(Object.fromEntries(rows.results.map((x:any)=>[x.key,parse(x.value,x.value)])));
});


// Platform device/session controls and tax preset publishing.

r.get("/platform/businesses/:id/orders",async c=>{
 const id=c.req.param("id"),q=(c.req.query("q")||"").trim().slice(0,60),status=c.req.query("status")||"";
 const includeArchived=c.req.query("include_archived")!=="false",limit=Math.min(500,Math.max(1,Number(c.req.query("limit")||100)));
 if(!uuid(id))return fail(c,422,"INVALID_ID","Invalid business id");
 if(status&&!["placed","open","completed","cancelled","merged"].includes(status))return fail(c,422,"INVALID_STATUS","Invalid bill status");
 const idsParam=c.req.query("ids"),ids=idsParam?idsParam.split(",").map((x)=>x.trim()).filter(Boolean):[];
 if(ids.length>500||ids.some((x)=>!uuid(x)))return fail(c,422,"INVALID_IDS","Invalid bill identifiers");
 const exists=await c.env.DB.prepare("SELECT id FROM global_vendors WHERE id=?").bind(id).first();
 if(!exists)return fail(c,404,"NOT_FOUND","Business not found");
 let sql="SELECT id,code,invoice_no,status,total_amount,customer_name,channel,created_at,archived_at,archived_reason FROM orders WHERE tenant_id=?";
 const values:any[]=[id];
 if(status){sql+=" AND status=?";values.push(status);}
 if(!includeArchived)sql+=" AND archived_at IS NULL";
 if(q){sql+=" AND (COALESCE(code,'') LIKE '%'||?||'%' OR COALESCE(invoice_no,'') LIKE '%'||?||'%' OR COALESCE(customer_name,'') LIKE '%'||?||'%')";values.push(q,q,q);}
 if(ids.length){sql+=" AND id IN ("+ids.map(()=>"?").join(",")+")";values.push(...ids);}
 sql+=" ORDER BY created_at DESC LIMIT ?";values.push(limit);
 const rows=await c.env.DB.prepare(sql).bind(...values).all();
 return c.json((rows.results||[]).map((x:any)=>({id:x.id,code:x.code,invoice_no:x.invoice_no,status:x.status,total:Number(x.total_amount||0),
  customer_name:x.customer_name,channel:x.channel,created_at:x.created_at,archived:!!x.archived_at,archived_reason:x.archived_reason||null})));
});
const updateBillArchive=async(c:any,action:"archive"|"unarchive")=>{
 const denied=writeOnly(c);if(denied)return denied;
 const businessId=c.req.param("id"),body=await c.req.json().catch(()=>null);
 if(!uuid(businessId)||!body||!Array.isArray(body.order_ids)||body.order_ids.length<1||body.order_ids.length>500||
  body.order_ids.some((x:any)=>typeof x!=="string"||!uuid(x))||typeof body.reason!=="string"||body.reason.trim().length<3||body.reason.length>200)
  return fail(c,422,"VALIDATION_ERROR","Invalid bill record action");
 const unique=[...new Set(body.order_ids)] as string[];
 const placeholders=unique.map(()=>"?").join(",");
 const rows=await c.env.DB.prepare("SELECT id,status,code,invoice_no,total_amount,customer_name,channel FROM orders WHERE tenant_id=? AND id IN ("+placeholders+")").bind(businessId,...unique).all();
 const found=rows.results||[],foundIds=new Set(found.map((x:any)=>x.id));
 const missing=unique.filter(x=>!foundIds.has(x));
 if(!found.length)return fail(c,404,"NOT_FOUND","None of these bills exist for this business");
 if(action==="archive"&&found.some((x:any)=>!["completed","cancelled","merged"].includes(x.status)))
  return fail(c,409,"OPEN_BILLS","Open bills must be settled or cancelled before archiving");
 const now=new Date().toISOString();
 const result=await c.env.DB.prepare(action==="archive"
  ?"UPDATE orders SET archived_at=?,archived_reason=? WHERE tenant_id=? AND id IN ("+placeholders+") AND archived_at IS NULL"
  :"UPDATE orders SET archived_at=NULL,archived_reason=NULL WHERE tenant_id=? AND id IN ("+placeholders+") AND archived_at IS NOT NULL")
  .bind(...(action==="archive"?[now,body.reason.trim(),businessId,...unique]:[businessId,...unique])).run();
 if(!result.success)return fail(c,503,"DATABASE_ERROR","Could not update bill archive state");
 const snapshots=found.map((x:any)=>({id:x.id,code:x.code,invoice_no:x.invoice_no,status:x.status,total:Number(x.total_amount||0),customer_name:x.customer_name,channel:x.channel}));
 await audit(c,"records."+action,businessId,{reason:body.reason.trim(),bills:snapshots});
 return c.json({[action]:result.meta?.changes??0,skipped_missing:missing,warning:null});
};
r.post("/platform/businesses/:id/orders/archive",async c=>updateBillArchive(c,"archive"));
r.post("/platform/businesses/:id/orders/unarchive",async c=>updateBillArchive(c,"unarchive"));
r.post("/platform/businesses/:id/orders/delete",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 return fail(c,501,"DELETE_NOT_PORTED","Permanent bill deletion is disabled until stock, loyalty and offer reversals are ported and verified");
});

r.get("/platform/businesses/:id/sessions", async c => {
 const id=c.req.param("id"); if(!uuid(id)) return fail(c,422,"INVALID_ID","Invalid business id");
 const includeEnded=c.req.query("include_ended")==="true";
 const business=await c.env.DB.prepare("SELECT id FROM global_vendors WHERE id=?").bind(id).first();
 if(!business) return fail(c,404,"NOT_FOUND","Business not found");
 const rows=await c.env.DB.prepare(`SELECT s.id,s.user_id,s.staff_id,s.kind,s.device,s.ip,s.created_at,s.last_seen_at,s.revoked_at,s.revoked_reason,
 u.username AS email,u.full_name AS name,u.role
 FROM user_sessions s LEFT JOIN users u ON u.id=s.staff_id AND u.tenant_id=s.tenant_id
 WHERE s.tenant_id=? AND (?=1 OR s.revoked_at IS NULL)
 ORDER BY COALESCE(s.last_seen_at,s.created_at) DESC LIMIT 200`).bind(id,includeEnded?1:0).all<any>();
 return c.json(rows.results);
});
r.post("/platform/businesses/:id/sign-out", async c => {
 const denied=writeOnly(c); if(denied)return denied;
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||typeof b.reason!=="string"||b.reason.trim().length<2||b.reason.length>120) return fail(c,422,"VALIDATION_ERROR","A sign-out reason is required");
 if(!await c.env.DB.prepare("SELECT vendor_id FROM tenant_configs WHERE vendor_id=?").bind(id).first()) return fail(c,404,"NOT_FOUND","Business not found");
 const now=new Date().toISOString();
 const result=await c.env.DB.batch([
  c.env.DB.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason=? WHERE tenant_id=? AND revoked_at IS NULL").bind(now,b.reason.trim(),id),
  c.env.DB.prepare("UPDATE tenant_configs SET session_version=session_version+1 WHERE vendor_id=?").bind(id)
 ]);
 if(result.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not sign out business sessions");
 const count=result[0]?.meta?.changes??0;
 await audit(c,"business.sign_out",id,{devices:count,reason:b.reason.trim()});
 return c.json({signed_out:count});
});
r.post("/platform/sessions/:session_id/revoke", async c => {
 const denied=writeOnly(c); if(denied)return denied;
 const id=c.req.param("session_id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||typeof b.reason!=="string"||b.reason.trim().length<2||b.reason.length>120) return fail(c,422,"VALIDATION_ERROR","A revocation reason is required");
 const row=await c.env.DB.prepare("SELECT tenant_id,device FROM user_sessions WHERE id=?").bind(id).first<any>();
 if(!row)return fail(c,404,"NOT_FOUND","Session not found");
 const now=new Date().toISOString();
 const result=await c.env.DB.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason=? WHERE id=? AND revoked_at IS NULL").bind(now,b.reason.trim(),id).run();
 if(!result.success)return fail(c,503,"DATABASE_ERROR","Could not revoke session");
 await audit(c,"session.revoke",row.tenant_id,{session_id:id,device:row.device,reason:b.reason.trim()});
 return c.json({signed_out:(result.meta?.changes??0)>0?1:0});
});

r.get("/platform/tax/presets", async c => {
 const [presets,rates]=await Promise.all([
  c.env.DB.prepare("SELECT * FROM tax_presets ORDER BY sort_order,name").all<any>(),
  c.env.DB.prepare("SELECT * FROM tax_preset_rates ORDER BY effective_from").all<any>()
 ]);
 const now=Date.now();
 return c.json(presets.results.map((preset:any)=>{
  const versions=rates.results.filter((rate:any)=>rate.preset_key===preset.key);
  const current=versions.filter((rate:any)=>Date.parse(rate.effective_from)<=now).sort((a:any,b:any)=>Date.parse(b.effective_from)-Date.parse(a.effective_from))[0];
  return {...preset,is_active:!!preset.is_active,current_rate:current?Number(current.total_rate):null,
   versions:versions.map((rate:any)=>({...rate,total_rate:Number(rate.total_rate),components:parse(rate.components,[]),upcoming:Date.parse(rate.effective_from)>now}))};
 }));
});
r.post("/platform/tax/presets", async c => {
 const denied=writeOnly(c); if(denied)return denied;
 const b=await c.req.json<any>().catch(()=>null);
 if(!b||typeof b.key!=="string"||!/^[A-Z0-9_]{2,40}$/.test(b.key)||typeof b.name!=="string"||b.name.trim().length<2||b.name.length>80||
  (b.hsn_sac!=null&&(typeof b.hsn_sac!=="string"||b.hsn_sac.length>12))||
  (b.description!=null&&(typeof b.description!=="string"||b.description.length>300))||
  typeof b.rate!=="number"||!Number.isFinite(b.rate)||b.rate<0||b.rate>100||typeof b.effective_from!=="string"||!Number.isFinite(Date.parse(b.effective_from)))
  return fail(c,422,"VALIDATION_ERROR","Invalid tax preset");
 if(await c.env.DB.prepare("SELECT key FROM tax_presets WHERE key=?").bind(b.key).first())return fail(c,409,"DUPLICATE_PRESET","A tax preset with this key already exists");
 const now=new Date().toISOString();
 const result=await c.env.DB.batch([
  c.env.DB.prepare("INSERT INTO tax_presets(key,name,hsn_sac,description,sort_order,is_active) VALUES(?,?,?,?,100,1)").bind(b.key,b.name.trim(),b.hsn_sac||null,b.description||null),
  c.env.DB.prepare("INSERT INTO tax_preset_rates(id,preset_key,effective_from,components,total_rate,note) VALUES(?,?,?,?,?,'Initial rate')").bind(crypto.randomUUID(),b.key,new Date(b.effective_from).toISOString(),JSON.stringify(splitPresetRate(b.rate)),b.rate)
 ]);
 if(result.some((x:any)=>!x.success))return fail(c,409,"PRESET_CONFLICT","Could not create tax preset");
 await audit(c,"tax.preset_create",null,{key:b.key,name:b.name.trim(),rate:b.rate});
 const [presets,rates]=await Promise.all([c.env.DB.prepare("SELECT * FROM tax_presets ORDER BY sort_order,name").all<any>(),c.env.DB.prepare("SELECT * FROM tax_preset_rates ORDER BY effective_from").all<any>()]);
 return c.json(presets.results.map((preset:any)=>{const versions=rates.results.filter((rate:any)=>rate.preset_key===preset.key);const current=versions.filter((rate:any)=>Date.parse(rate.effective_from)<=Date.now()).sort((a:any,b:any)=>Date.parse(b.effective_from)-Date.parse(a.effective_from))[0];return {...preset,is_active:!!preset.is_active,current_rate:current?Number(current.total_rate):null,versions:versions.map((rate:any)=>({...rate,total_rate:Number(rate.total_rate),components:parse(rate.components,[]),upcoming:Date.parse(rate.effective_from)>Date.now()}))};}),201);
});
r.post("/platform/tax/presets/:key/rates", async c => {
 const denied=writeOnly(c); if(denied)return denied;
 const key=c.req.param("key"),b=await c.req.json<any>().catch(()=>null);
 if(!/^[A-Z0-9_]{2,40}$/.test(key)||!b||typeof b.rate!=="number"||!Number.isFinite(b.rate)||b.rate<0||b.rate>100||
  typeof b.effective_from!=="string"||!Number.isFinite(Date.parse(b.effective_from))||
  (b.note!=null&&(typeof b.note!=="string"||b.note.length>300)))return fail(c,422,"VALIDATION_ERROR","Invalid tax rate");
 if(!await c.env.DB.prepare("SELECT key FROM tax_presets WHERE key=? AND is_active=1").bind(key).first())return fail(c,404,"PRESET_NOT_FOUND","Tax preset not found");
 const effective=new Date(b.effective_from).toISOString();
 if(Date.parse(effective)<Date.now()-5*60*1000)return fail(c,409,"RATE_IN_PAST","A new tax rate cannot start in the past");
 if(await c.env.DB.prepare("SELECT id FROM tax_preset_rates WHERE preset_key=? AND effective_from=?").bind(key,effective).first())return fail(c,409,"RATE_EXISTS","A rate already exists for this effective date");
 const id=crypto.randomUUID(),components=JSON.stringify(splitPresetRate(b.rate));
 const following=await c.env.DB.prepare("SELECT COUNT(DISTINCT tenant_id) AS total FROM tax_classes WHERE preset_key=? AND follow_preset=1 AND is_active=1").bind(key).first<any>();
 const result=await c.env.DB.batch([
  c.env.DB.prepare("INSERT INTO tax_preset_rates(id,preset_key,effective_from,components,total_rate,note) VALUES(?,?,?,?,?,?)").bind(id,key,effective,components,b.rate,b.note||null),
  c.env.DB.prepare("INSERT INTO tax_class_rates(id,tax_class_id,effective_from,components,total_rate,note,source) SELECT lower(hex(randomblob(16))),id,?,?,?,?,'preset' FROM tax_classes WHERE preset_key=? AND follow_preset=1 AND is_active=1").bind(effective,components,b.rate,b.note||null,key)
 ]);
 if(result.some((x:any)=>!x.success))return fail(c,409,"RATE_CONFLICT","Could not publish tax rate");
 await audit(c,"tax.publish_rate",null,{preset:key,rate:b.rate,effective_from:effective,classes_updated:result[1]?.meta?.changes??0});
 return c.json({preset:key,rate:b.rate,effective_from:effective,businesses_updated:Number(following?.total||0),classes_following:result[1]?.meta?.changes??0},201);
});

r.get("/platform/jobs", async c => {
 const rows=await c.env.DB.prepare("SELECT key,value FROM platform_settings WHERE key IN ('trial_days','grace_days','reminder_days','jobs.subscription_check')").all<any>();
 const values=Object.fromEntries(rows.results.map((x:any)=>[x.key,parse(x.value,x.value)]));
 const now=new Date(),next=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate(),19,30,0));
 if(next.getTime()<=now.getTime())next.setUTCDate(next.getUTCDate()+1);
 return c.json({subscription_check:{schedule:"Every day at 01:00 Asia/Colombo",next_run_at:next.toISOString(),enabled:true,last_run:values["jobs.subscription_check"]??null,
  settings:{trial_days:Number(values.trial_days??7),grace_days:Number(values.grace_days??0),reminder_days:Number(values.reminder_days??7)}}});
});



// Business subscription lifecycle parity (admin-controlled renewals, demos and development access).
const planPrice=(plan:any,months:number)=>{
 const monthly=Math.round(Number(plan.price_monthly||0)*100);
 const options=parse<Array<{months:number;price?:number}>>(plan.billing_options,[]);
 const option=options.find((x)=>x.months===months);
 return option?.price!==undefined?Math.round(Number(option.price)*100):monthly*months;
};
r.post("/platform/businesses/:id/quote",async c=>{
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||typeof b.plan_key!=="string"||!Number.isInteger(b.months)||b.months<1||b.months>60)return fail(c,422,"VALIDATION_ERROR","Invalid subscription quote");
 if(!await c.env.DB.prepare("SELECT vendor_id FROM tenant_configs WHERE vendor_id=?").bind(id).first())return fail(c,404,"NOT_FOUND","Business not found");
 const plan=await c.env.DB.prepare("SELECT * FROM plans WHERE key=? AND is_active=1").bind(b.plan_key).first<any>();
 if(!plan)return fail(c,404,"PLAN_NOT_FOUND","Plan not found");
 const list=planPrice(plan,b.months);
 let discount=0,extra=0,offer=null,offerError=null;
 if(b.offer_code){
  offer=await c.env.DB.prepare("SELECT * FROM subscription_offers WHERE upper(code)=?").bind(String(b.offer_code).trim().toUpperCase()).first<any>();
  if(!offer)offerError="No offer with this code";
  else {
   const paid=await c.env.DB.prepare("SELECT snap_entitlements FROM subscriptions WHERE vendor_id=?").bind(id).all<any>();
   const hasPaid=(paid.results||[]).some((x:any)=>parse<any>(x.snap_entitlements,{}).kind==="paid");
   const planKeys=parse<string[]|null>(offer.plan_keys,null);
   if(!offer.is_active||(offer.starts_at&&Date.parse(offer.starts_at)>Date.now())||(offer.ends_at&&Date.parse(offer.ends_at)<=Date.now())||
    (offer.max_redemptions&&Number(offer.redemptions)>=Number(offer.max_redemptions))||(planKeys?.length&&!planKeys.includes(plan.key))||
    b.months<Number(offer.min_months||1)||(offer.new_businesses_only&&hasPaid))offerError="Offer is not valid for this business and plan";
   else {discount=offer.discount_type==="percent"?Math.round(list*Math.min(100,Number(offer.discount_value))/100):offer.discount_type==="flat"?Math.min(list,Math.round(Number(offer.discount_value)*100)):0;extra=Number(offer.extra_days||0);}
  }
 }
 return c.json({plan_key:plan.key,plan_name:plan.name,months:b.months,list_price:list/100,discount:discount/100,extra_days:extra,amount:(list-discount)/100,
  offer:offer&&!offerError?serializeOffer(offer):null,offer_error:offerError});
});
r.post("/platform/businesses/:id/subscriptions",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||typeof b.plan_key!=="string"||!Number.isInteger(b.months)||b.months<1||b.months>60||
  typeof b.amount_paid!=="number"||!Number.isFinite(b.amount_paid)||b.amount_paid<0||b.amount_paid>10000000||
  !["upi","bank_transfer","cash","card","cheque","free","other"].includes(b.payment_method||"upi")||
  !["paid","complimentary","trial"].includes(b.kind||"paid")||!Number.isInteger(b.extra_days??0)||(b.extra_days??0)<0||(b.extra_days??0)>365||
  (b.payment_reference!=null&&(typeof b.payment_reference!=="string"||b.payment_reference.length>100))||
  (b.note!=null&&(typeof b.note!=="string"||b.note.length>300)))return fail(c,422,"VALIDATION_ERROR","Invalid subscription record");
 const [config,plan]=await Promise.all([
  c.env.DB.prepare("SELECT paid_until FROM tenant_configs WHERE vendor_id=?").bind(id).first<any>(),
  c.env.DB.prepare("SELECT * FROM plans WHERE key=?").bind(b.plan_key).first<any>()
 ]);
 if(!config)return fail(c,404,"NOT_FOUND","Business not found");
 if(!plan)return fail(c,404,"PLAN_NOT_FOUND","Plan not found");
 let offer:any=null,discount=0,extraDays=Number(b.extra_days||0);
 const list=planPrice(plan,b.months);
 if(b.offer_code){
  offer=await c.env.DB.prepare("SELECT * FROM subscription_offers WHERE upper(code)=?").bind(String(b.offer_code).trim().toUpperCase()).first<any>();
  if(!offer)return fail(c,404,"OFFER_NOT_FOUND","Subscription offer not found");
  const paid=await c.env.DB.prepare("SELECT snap_entitlements FROM subscriptions WHERE vendor_id=?").bind(id).all<any>();
  const hasPaid=(paid.results||[]).some((x:any)=>parse<any>(x.snap_entitlements,{}).kind==="paid");
  const planKeys=parse<string[]|null>(offer.plan_keys,null);
  if(!offer.is_active||(offer.starts_at&&Date.parse(offer.starts_at)>Date.now())||(offer.ends_at&&Date.parse(offer.ends_at)<=Date.now())||
   (offer.max_redemptions&&Number(offer.redemptions)>=Number(offer.max_redemptions))||(planKeys?.length&&!planKeys.includes(plan.key))||
   b.months<Number(offer.min_months||1)||(offer.new_businesses_only&&hasPaid))return fail(c,409,"OFFER_NOT_ELIGIBLE","Subscription offer is not eligible");
  discount=offer.discount_type==="percent"?Math.round(list*Math.min(100,Number(offer.discount_value))/100):offer.discount_type==="flat"?Math.min(list,Math.round(Number(offer.discount_value)*100)):0;
  extraDays+=Number(offer.extra_days||0);
 }
 const now=Date.now(),requestedStart=b.start_date&&Number.isFinite(Date.parse(b.start_date))?Date.parse(b.start_date):now;
 const start=Math.max(requestedStart,Date.parse(config.paid_until||"")||0),end=start+(b.months*30+extraDays)*86400000;
 const nowIso=new Date().toISOString(),startIso=new Date(start).toISOString(),endIso=new Date(end).toISOString();
 const subscriptionId=crypto.randomUUID(),snapshot={kind:b.kind||"paid",plan_key:plan.key,plan_name:plan.name,features:parse(plan.features,[]),limits:parse(plan.limits,{}),
  price_monthly:Number(plan.price_monthly||0),months:b.months,amount_paid:b.amount_paid,payment_method:b.payment_method||"upi",
  payment_reference:b.payment_reference||null,note:b.note||null,recorded_by:c.get("platform").email,
  offer:offer?{id:offer.id,code:offer.code,name:offer.name}:null,paid_at:nowIso,list_price:list/100,discount:discount/100,
  extra_days:extraDays,amount_due:(list-discount)/100};
 const statements=[
  c.env.DB.prepare("INSERT INTO subscriptions(id,vendor_id,snap_entitlements,start_date,end_date) VALUES(?,?,?,?,?)").bind(subscriptionId,id,JSON.stringify(snapshot),startIso,endIso),
  c.env.DB.prepare("UPDATE tenant_configs SET paid_until=?,status='active',lapsed_at=NULL,plan_key=? WHERE vendor_id=?").bind(endIso,plan.key,id)
 ];
 if(offer)statements.push(c.env.DB.prepare("UPDATE subscription_offers SET redemptions=redemptions+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND (max_redemptions IS NULL OR redemptions<max_redemptions)").bind(offer.id));
 const result=await c.env.DB.batch(statements);
 if(result.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not record subscription");
 await audit(c,"subscription.record",id,{plan:plan.key,months:b.months,amount:b.amount_paid,kind:snapshot.kind,paid_until:endIso});
 return c.json({id:subscriptionId,start_date:startIso,end_date:endIso,paid_until:endIso,plan_key:plan.key,plan_name:plan.name,features:parse(plan.features,[]),limits:parse(plan.limits,{}),price_monthly:Number(plan.price_monthly||0),months:b.months,amount_paid:b.amount_paid,payment_method:b.payment_method||"upi",payment_reference:b.payment_reference||null,note:b.note||null,recorded_by:c.get("platform").email,kind:b.kind||"paid",list_price:list/100,discount:discount/100,extra_days:extraDays,amount_due:(list-discount)/100,offer:snapshot.offer,paid_at:nowIso});
});
r.post("/platform/businesses/:id/demo",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||!Number.isInteger(b.days)||b.days<1||b.days>365||(b.plan_key!=null&&typeof b.plan_key!=="string")||
  (b.note!=null&&(typeof b.note!=="string"||b.note.length>200)))return fail(c,422,"VALIDATION_ERROR","Invalid demo period");
 const [config,plan]=await Promise.all([
  c.env.DB.prepare("SELECT paid_until,plan_key FROM tenant_configs WHERE vendor_id=?").bind(id).first<any>(),
  b.plan_key?c.env.DB.prepare("SELECT * FROM plans WHERE key=?").bind(b.plan_key).first<any>():Promise.resolve(null)
 ]);
 if(!config)return fail(c,404,"NOT_FOUND","Business not found");
 if(b.plan_key&&!plan)return fail(c,404,"PLAN_NOT_FOUND","Plan not found");
 const chosen=plan||await c.env.DB.prepare("SELECT * FROM plans WHERE key=?").bind(config.plan_key||"starter").first<any>();
 const start=Math.max(Date.now(),Date.parse(config.paid_until||"")||0),end=start+b.days*86400000;
 const startIso=new Date(start).toISOString(),endIso=new Date(end).toISOString(),now=new Date().toISOString(),subscriptionId=crypto.randomUUID();
 const snapshot={kind:"trial",plan_key:chosen?.key||config.plan_key,plan_name:chosen?.name||"Demo",features:parse(chosen?.features,[]),limits:parse(chosen?.limits,{}),months:0,amount_paid:0,note:b.note||"Demo period"};
 const result=await c.env.DB.batch([
  c.env.DB.prepare("INSERT INTO subscriptions(id,vendor_id,snap_entitlements,start_date,end_date) VALUES(?,?,?,?,?)").bind(subscriptionId,id,JSON.stringify(snapshot),startIso,endIso),
  c.env.DB.prepare("UPDATE tenant_configs SET paid_until=?,status='active',lapsed_at=NULL,plan_key=COALESCE(?,plan_key) WHERE vendor_id=?").bind(endIso,b.plan_key||null,id)
 ]);
 if(result.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not grant demo");
 await audit(c,"subscription.demo",id,{days:b.days,plan_key:b.plan_key||null,note:b.note||null});
 return c.json({id:subscriptionId,start_date:startIso,end_date:endIso,paid_until:endIso,plan_key:chosen?.key||config.plan_key,plan_name:chosen?.name||"Demo",features:parse(chosen?.features,[]),limits:parse(chosen?.limits,{}),price_monthly:Number(chosen?.price_monthly||0),months:0,amount_paid:0,payment_method:"free",payment_reference:null,note:b.note||"Demo period",recorded_by:c.get("platform").email,kind:"trial",list_price:0,discount:0,extra_days:b.days,offer:null,paid_at:now});
});
r.post("/platform/businesses/:id/development",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id"),b=await c.req.json<any>().catch(()=>null);
 if(!uuid(id)||!b||typeof b.enabled!=="boolean"||(b.note!=null&&(typeof b.note!=="string"||b.note.length>200)))return fail(c,422,"VALIDATION_ERROR","Invalid development access setting");
 const config=await c.env.DB.prepare("SELECT paid_until,plan_key FROM tenant_configs WHERE vendor_id=?").bind(id).first<any>();
 if(!config)return fail(c,404,"NOT_FOUND","Business not found");
 const now=new Date().toISOString();
 if(b.enabled){
  const plan=await c.env.DB.prepare("SELECT * FROM plans WHERE key=?").bind(config.plan_key||"starter").first<any>();
  const end="2099-12-31T00:00:00.000Z";
  const snapshot={kind:"development",plan_key:plan?.key||config.plan_key,plan_name:plan?.name||"Development",features:parse(plan?.features,[]),limits:parse(plan?.limits,{}),amount_paid:0,note:b.note||null};
  const result=await c.env.DB.batch([
   c.env.DB.prepare("INSERT INTO subscriptions(id,vendor_id,snap_entitlements,start_date,end_date) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),id,JSON.stringify(snapshot),now,end),
   c.env.DB.prepare("UPDATE tenant_configs SET paid_until=?,status='active',lapsed_at=NULL WHERE vendor_id=?").bind(end,id)
  ]);
  if(result.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not enable development access");
 }else{
  const rows=await c.env.DB.prepare("SELECT id,start_date,end_date,snap_entitlements FROM subscriptions WHERE vendor_id=? ORDER BY start_date DESC").bind(id).all<any>();
  const development=(rows.results||[]).find((x:any)=>parse<any>(x.snap_entitlements,{}).kind==="development"&&Date.parse(x.end_date)>Date.now());
  if(development)await c.env.DB.prepare("UPDATE subscriptions SET end_date=? WHERE id=? AND vendor_id=?").bind(now,development.id,id).run();
  const previous=(rows.results||[]).find((x:any)=>x.id!==development?.id&&parse<any>(x.snap_entitlements,{}).kind!=="development");
  const restored=previous?.end_date||now;
  await c.env.DB.prepare("UPDATE tenant_configs SET paid_until=?,status='active',lapsed_at=NULL WHERE vendor_id=?").bind(restored,id).run();
 }
 await audit(c,"subscription.development",id,{enabled:b.enabled,note:b.note||null});
 return r.request(`/platform/businesses/${id}`,{headers:{Authorization:c.req.header("Authorization")||""}},c.env);
});
r.post("/platform/jobs/subscription-check",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const summary=await runSubscriptionCheck(c.env.DB,c.get("platform").email);
 return c.json(summary);
});

const temporaryPassword=()=>{
 const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
 const bytes=crypto.getRandomValues(new Uint8Array(18));
 return Array.from(bytes,(value)=>alphabet[value%alphabet.length]).join("");
};
const PLATFORM_OWNER_ROLES=[
 {key:"owner",name:"Owner",permissions:["*"]},
 {key:"manager",name:"Manager",permissions:["orders.create","orders.view_all","orders.pay","orders.discount","orders.void_item","orders.cancel","orders.reprint","orders.accept_online","tables.view","tables.manage","tables.transfer","kitchen.view","kitchen.update","menu.view","menu.manage","inventory.view","inventory.manage","customers.view","customers.view_contact","customers.manage","offers.apply","offers.manage","reports.view","reports.view_own","staff.view","staff.manage","staff.self","settings.manage","channels.manage","email.manage","audit.view"]},
 {key:"cashier",name:"Cashier",permissions:["orders.create","orders.view_all","orders.pay","orders.discount","orders.reprint","orders.accept_online","tables.view","tables.transfer","kitchen.view","kitchen.update","menu.view","inventory.view","customers.view","customers.view_contact","customers.manage","offers.apply","reports.view_own","staff.self"]},
 {key:"waiter",name:"Captain / Waiter",permissions:["orders.create","tables.view","tables.transfer","kitchen.view","kitchen.update","menu.view","customers.view","offers.apply","reports.view_own","staff.self"]},
 {key:"kitchen",name:"Kitchen",permissions:["kitchen.view","kitchen.update","menu.view","staff.self"]}
];
r.post("/platform/businesses",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const b=await c.req.json<any>().catch(()=>null);
 if(!b||typeof b.business_name!=="string"||b.business_name.trim().length<2||b.business_name.length>100||
  !["restaurant","retail","cloud_kitchen","cafe"].includes(b.business_type||"restaurant")||
  typeof b.owner_name!=="string"||b.owner_name.trim().length<1||b.owner_name.length>80||
  typeof b.owner_email!=="string"||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.owner_email)||b.owner_email.length>254||
  typeof b.owner_phone!=="string"||!/^\+?[0-9 ]{6,16}$/.test(b.owner_phone)||
  (b.password!=null&&(typeof b.password!=="string"||b.password.length<8||b.password.length>64))||
  (b.demo_days!=null&&(!Number.isInteger(b.demo_days)||b.demo_days<0||b.demo_days>365))||
  (b.development!==undefined&&typeof b.development!=="boolean"))return fail(c,422,"VALIDATION_ERROR","Invalid business onboarding details");
 const email=b.owner_email.trim().toLowerCase(),phone=b.owner_phone.trim(),planKey=typeof b.plan_key==="string"?b.plan_key:"pro";
 await ensurePlatformPlans(c.env.DB);
 const [existing,plan,trialSetting]=await Promise.all([
  c.env.DB.prepare("SELECT id FROM global_users WHERE lower(email)=? OR phone=? LIMIT 1").bind(email,phone).first<any>(),
  c.env.DB.prepare("SELECT key,name,features,limits FROM plans WHERE key=?").bind(planKey).first<any>(),
  c.env.DB.prepare("SELECT value FROM platform_settings WHERE key='trial_days'").first<any>()
 ]);
 if(existing)return fail(c,409,"ACCOUNT_EXISTS","An account with this email or phone already exists");
 if(!plan)return fail(c,404,"PLAN_NOT_FOUND","Plan not found");
 const password=b.password||temporaryPassword(),passwordHash=await hashPassword(password);
 const tenantId=crypto.randomUUID(),globalUserId=crypto.randomUUID(),staffId=crypto.randomUUID(),locationId=crypto.randomUUID();
 const now=Date.now(),demoDays=b.demo_days===undefined||b.demo_days===null?Math.max(0,Number(parse(trialSetting?.value,7))):b.demo_days;
 const development=b.development===true;
 const paidDays=development?null:demoDays;
 const paidUntil=development?"2099-12-31T00:00:00.000Z":paidDays?new Date(now+paidDays*86400000).toISOString():null;
 const snapshot=development?{kind:"development",plan_key:plan.key,plan_name:plan.name,features:parse(plan.features,[]),limits:parse(plan.limits,{}),amount_paid:0}:
  {kind:"trial",plan_key:plan.key,plan_name:plan.name,features:parse(plan.features,[]),limits:parse(plan.limits,{}),months:0,amount_paid:0};
 const statements=[
  c.env.DB.prepare("INSERT INTO global_vendors(id,name,plan_type,business_type) VALUES(?,?,?,?)").bind(tenantId,b.business_name.trim(),plan.key,b.business_type||"restaurant"),
  c.env.DB.prepare("INSERT INTO global_users(id,email,phone,full_name,password_hash,is_active) VALUES(?,?,?,?,?,1)").bind(globalUserId,email,phone,b.owner_name.trim(),passwordHash),
  c.env.DB.prepare("INSERT INTO tenant_configs(vendor_id,db_url,status,plan_key,paid_until,session_version) VALUES(?,NULL,'active',?,?,1)").bind(tenantId,plan.key,paidUntil),
  c.env.DB.prepare("INSERT INTO locations(id,tenant_id,name) VALUES(?,?,?)").bind(locationId,tenantId,"Main Branch"),
  c.env.DB.prepare("INSERT INTO users(id,tenant_id,username,full_name,role,location_id,password_hash,is_active) VALUES(?,?,?,?,?,?,?,1)").bind(staffId,tenantId,email,b.owner_name.trim(),"owner",locationId,passwordHash),
  c.env.DB.prepare("INSERT INTO business_settings(tenant_id,business_name,business_type,phone,email,currency_symbol,default_tax_rate,gst_registration) VALUES(?,?,?,?,?,'Rs.',0,'unregistered')").bind(tenantId,b.business_name.trim(),b.business_type||"restaurant",phone,email),
  ...PLATFORM_OWNER_ROLES.map(role=>c.env.DB.prepare("INSERT INTO roles(id,tenant_id,key,name,permissions,is_system) VALUES(?,?,?,?,?,1)").bind(crypto.randomUUID(),tenantId,role.key,role.name,JSON.stringify(role.permissions))),
  ...[["POS","Counter / In-store",1],["QR","QR ordering",0],["ONLINE","Online store",0],["DELIVERY","Delivery",0],["OTHER","Other orders",1]].map(([code,name,enabled])=>c.env.DB.prepare("INSERT INTO sales_channels(id,tenant_id,code,name,enabled,commission_pct,webhook_secret) VALUES(?,?,?,?,?,0,?)").bind(crypto.randomUUID(),tenantId,code,name,enabled,crypto.randomUUID()+crypto.randomUUID()))
 ];
 if(paidUntil)statements.push(c.env.DB.prepare("INSERT INTO subscriptions(id,vendor_id,snap_entitlements,start_date,end_date) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,JSON.stringify(snapshot),new Date(now).toISOString(),paidUntil));
 const result=await c.env.DB.batch(statements);
 if(result.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not create business");
 await audit(c,"business.create",tenantId,{name:b.business_name.trim(),plan:plan.key,demo_days:demoDays,development});
 return c.json({id:tenantId,owner_email:email,temporary_password:b.password?null:password},201);
});
r.post("/platform/businesses/:id/reset-owner-password",async c=>{
 const denied=writeOnly(c);if(denied)return denied;
 const id=c.req.param("id");if(!uuid(id))return fail(c,422,"INVALID_ID","Invalid business id");
 const owner=await c.env.DB.prepare("SELECT id,username FROM users WHERE tenant_id=? AND role='owner' AND is_active=1 ORDER BY created_at LIMIT 1").bind(id).first<any>();
 if(!owner)return fail(c,404,"OWNER_NOT_FOUND","This business has no active owner");
 const password=temporaryPassword(),hash=await hashPassword(password),now=new Date().toISOString();
 const result=await c.env.DB.batch([
  c.env.DB.prepare("UPDATE users SET password_hash=? WHERE id=? AND tenant_id=?").bind(hash,owner.id,id),
  c.env.DB.prepare("UPDATE global_users SET password_hash=? WHERE lower(email)=lower(?)").bind(hash,owner.username),
  c.env.DB.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason='Owner password reset' WHERE tenant_id=? AND revoked_at IS NULL").bind(now,id),
  c.env.DB.prepare("UPDATE tenant_configs SET session_version=session_version+1 WHERE vendor_id=?").bind(id)
 ]);
 if(result.some((x:any)=>!x.success))return fail(c,503,"DATABASE_ERROR","Could not reset owner password");
 await audit(c,"business.reset_owner_password",id,{owner:owner.username});
 return c.json({owner_email:owner.username,temporary_password:password});
});

export default r;
