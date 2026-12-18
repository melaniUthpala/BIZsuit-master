import { Hono } from "hono";
import { hashPassword } from "../lib/password-hash";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

type Env = BusinessAuthEnv & { Bindings: BusinessAuthEnv["Bindings"] & { MEDIA?: R2Bucket } };
const r = new Hono<Env>();
const FEATURES: Record<string,string> = {tables:"Tables & dine-in",kitchen:"Kitchen display",online_orders:"Online orders",qr_ordering:"QR ordering",online_store:"Online store",inventory:"Inventory",customers:"Customers & CRM",loyalty:"Loyalty",offers:"Offers",email:"Customer emails",brands:"Multiple brands",staff:"Staff accounts",custom_roles:"Custom roles",reports:"Reports",advanced_reports:"Advanced reports",menu_ocr:"Menu OCR",integrations:"Integrations",audit_log:"Audit log"};
const PERMS: Record<string,[string,string,string|null]> = {
 "orders.create":["Billing","Take orders",null],"orders.view_all":["Billing","See all orders",null],"orders.pay":["Billing","Collect payments",null],"orders.discount":["Billing","Apply discounts",null],"orders.void_item":["Billing","Void items",null],"orders.cancel":["Billing","Cancel bills",null],"orders.reprint":["Billing","Reprint bills",null],"orders.accept_online":["Billing","Accept online orders","online_orders"],
 "tables.view":["Tables","See tables","tables"],"tables.manage":["Tables","Manage tables","tables"],"tables.transfer":["Tables","Transfer orders","tables"],"kitchen.view":["Kitchen","See kitchen display","kitchen"],"kitchen.update":["Kitchen","Update kitchen tickets","kitchen"],
 "menu.view":["Menu","See menu",null],"menu.manage":["Menu","Manage menu",null],"inventory.view":["Inventory","See stock","inventory"],"inventory.manage":["Inventory","Manage stock","inventory"],
 "customers.view":["Customers","See customers","customers"],"customers.view_contact":["Customers","See contact details","customers"],"customers.manage":["Customers","Manage customers","customers"],"offers.apply":["Offers","Apply offers","offers"],"offers.manage":["Offers","Manage offers","offers"],
 "reports.view":["Reports","See reports","reports"],"reports.view_own":["Reports","See own reports","reports"],"staff.view":["Staff","See staff","staff"],"staff.manage":["Staff","Manage staff","staff"],"staff.self":["Staff","Self service","staff"],"settings.manage":["Settings","Manage settings",null],"channels.manage":["Settings","Manage channels","online_orders"],"email.manage":["Settings","Manage email","email"],"audit.view":["Settings","See audit log","audit_log"]
};
const BUILTIN: Record<string,string[]> = {owner:Object.keys(PERMS),manager:Object.keys(PERMS).filter(x=>!["settings.manage","channels.manage","audit.view"].includes(x)),cashier:["orders.create","orders.view_all","orders.pay","orders.discount","orders.reprint","orders.accept_online","tables.view","tables.transfer","kitchen.view","kitchen.update","menu.view","inventory.view","customers.view","customers.view_contact","customers.manage","offers.apply","reports.view_own","staff.self"],waiter:["orders.create","tables.view","tables.transfer","kitchen.view","kitchen.update","menu.view","customers.view","offers.apply","reports.view_own","staff.self"],kitchen:["kitchen.view","kitchen.update","menu.view","staff.self"]};
const parse = <T>(v:unknown,d:T):T => {try{return (typeof v==="string"?JSON.parse(v):v) as T ?? d;}catch{return d;}};
const obj=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const bad=(c:any,s:400|403|404|409|413|422|503,code:string,message:string)=>c.json({success:false,error:{code,message}},s);
const uuid=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
const email=(v:unknown)=>typeof v==="string"&&v.length<255&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
r.use("/access/*",requireBusinessAuth);
r.use("/roles",requireBusinessAuth);r.use("/roles/*",requireBusinessAuth);
r.use("/staff",requireBusinessAuth);r.use("/staff/*",requireBusinessAuth);
r.use("/audit",requireBusinessAuth);r.use("/audit/*",requireBusinessAuth);
r.use("/modules",requireBusinessAuth);
r.use("/media/*",requireBusinessAuth);
r.use("/settings",requireBusinessAuth);

// Access and permission catalogue
r.get("/access/me",async c=>{
 const p=c.get("businessPrincipal"),cfg=await c.env.DB.prepare("SELECT plan_key,feature_overrides FROM tenant_configs WHERE vendor_id=?").bind(p.tenantId).first<any>();
 const plan=cfg?.plan_key?await c.env.DB.prepare("SELECT name,features,limits FROM plans WHERE key=?").bind(cfg.plan_key).first<any>():null;
 const s=await c.env.DB.prepare("SELECT disabled_modules FROM business_settings WHERE tenant_id=?").bind(p.tenantId).first<any>();
 const features=new Set<string>(parse(plan?.features,Object.keys(FEATURES))),hidden=new Set<string>(parse(s?.disabled_modules,[]));
 for(const [k,v] of Object.entries(parse<Record<string,boolean>>(cfg?.feature_overrides,{})))if(v)features.add(k);else features.delete(k);
 for(const k of hidden)features.delete(k);
 const role=await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,p.role).first<any>();
 const permissions=p.role==="owner"?Object.keys(PERMS):parse<string[]>(role?.permissions,BUILTIN[p.role]||[]);
 return c.json({role:p.role,staff_id:p.staffId,name:null,permissions,features:[...features],plan:{key:cfg?.plan_key||"pro",name:plan?.name||"Pro",limits:parse(plan?.limits,{})}});
});
r.get("/access/permissions",requireBusinessPermission("staff.view"),async c=>{
 const p=c.get("businessPrincipal"),cfg=await c.env.DB.prepare("SELECT plan_key,feature_overrides FROM tenant_configs WHERE vendor_id=?").bind(p.tenantId).first<any>(),plan=cfg?.plan_key?await c.env.DB.prepare("SELECT features FROM plans WHERE key=?").bind(cfg.plan_key).first<any>():null,s=await c.env.DB.prepare("SELECT disabled_modules FROM business_settings WHERE tenant_id=?").bind(p.tenantId).first<any>();
 const features=new Set<string>(parse(plan?.features,Object.keys(FEATURES)));for(const [k,v] of Object.entries(parse<Record<string,boolean>>(cfg?.feature_overrides,{})))if(v)features.add(k);else features.delete(k);
 const hidden=new Set(parse<string[]>(s?.disabled_modules,[])),groups=new Map<string,any[]>();
 for(const [code,[group,description,feature]] of Object.entries(PERMS)){const a=groups.get(group)||[];a.push({code,description,feature,available:!feature||(features.has(feature)&&!hidden.has(feature))});groups.set(group,a);}
 return c.json([...groups].map(([group,permissions])=>({group,permissions})));
});

// Roles
r.get("/roles",requireBusinessPermission("staff.view"),async c=>{
 const t=c.get("businessPrincipal").tenantId,rows=await c.env.DB.prepare("SELECT r.*,COUNT(CASE WHEN u.is_active=1 THEN 1 END) staff_count FROM roles r LEFT JOIN users u ON u.tenant_id=r.tenant_id AND u.role=r.key WHERE r.tenant_id=? GROUP BY r.id ORDER BY r.is_system DESC,r.name").bind(t).all<any>();
 return c.json(rows.results.map((x:any)=>({id:x.id,key:x.key,name:x.name,description:x.description,permissions:parse(x.permissions,[]),is_system:!!x.is_system,editable:x.key!=="owner",staff_count:Number(x.staff_count)})));
});
r.post("/roles",requireBusinessPermission("staff.manage"),async c=>{
 const p=c.get("businessPrincipal"),b=obj(await c.req.json().catch(()=>null));if(p.role!=="owner")return bad(c,403,"FORBIDDEN","Only the owner can create roles");
 if(!b||typeof b.name!=="string"||b.name.trim().length<2||b.name.length>40)return bad(c,422,"VALIDATION_ERROR","Role name must be 2-40 characters");
 const permissions=Array.isArray(b.permissions)?[...new Set(b.permissions)]:[];if(permissions.some(x=>typeof x!=="string"||!(x in PERMS)))return bad(c,422,"INVALID_PERMISSIONS","Unknown permission code");
 const key=b.name.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"").slice(0,30)||"role";
 if(key in BUILTIN||await c.env.DB.prepare("SELECT id FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,key).first())return bad(c,409,"ROLE_EXISTS","Role already exists");
 const id=crypto.randomUUID();await c.env.DB.prepare("INSERT INTO roles(id,tenant_id,key,name,description,permissions,is_system) VALUES(?,?,?,?,?,?,0)").bind(id,p.tenantId,key,b.name.trim(),b.description??null,JSON.stringify(permissions)).run();
 return c.json({id,key,name:b.name.trim(),description:b.description??null,permissions,is_system:false,editable:true,staff_count:0},201);
});
r.put("/roles/:key",requireBusinessPermission("staff.manage"),async c=>{
 const p=c.get("businessPrincipal"),key=c.req.param("key"),b=obj(await c.req.json().catch(()=>null));if(p.role!=="owner")return bad(c,403,"FORBIDDEN","Only the owner can change roles");if(key==="owner")return bad(c,400,"OWNER_ROLE_LOCKED","Owner role cannot be changed");if(!b)return bad(c,422,"VALIDATION_ERROR","Invalid body");
 const row=await c.env.DB.prepare("SELECT * FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,key).first<any>();if(!row)return bad(c,404,"NOT_FOUND","Role not found");
 const name=b.name===undefined?row.name:b.name,description=b.description===undefined?row.description:b.description,permissions=b.permissions===undefined?parse(row.permissions,[]):[...new Set(Array.isArray(b.permissions)?b.permissions:[])];
 if(typeof name!=="string"||name.trim().length<2||name.length>40||permissions.some((x:any)=>typeof x!=="string"||!(x in PERMS)))return bad(c,422,"VALIDATION_ERROR","Invalid role fields");
 await c.env.DB.prepare("UPDATE roles SET name=?,description=?,permissions=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND key=?").bind(name.trim(),description,JSON.stringify(permissions),p.tenantId,key).run();
 return c.json({id:row.id,key,name:name.trim(),description,permissions,is_system:!!row.is_system,editable:true,staff_count:0});
});
r.post("/roles/:key/reset",requireBusinessPermission("staff.manage"),async c=>{
 const p=c.get("businessPrincipal"),key=c.req.param("key");if(p.role!=="owner"||!BUILTIN[key]||key==="owner")return bad(c,403,"FORBIDDEN","Only owner can reset a built-in role");
 const row=await c.env.DB.prepare("SELECT id,name,description FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,key).first<any>();if(!row)return bad(c,404,"NOT_FOUND","Role not found");
 await c.env.DB.prepare("UPDATE roles SET permissions=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND key=?").bind(JSON.stringify(BUILTIN[key]),p.tenantId,key).run();
 return c.json({id:row.id,key,name:row.name,description:row.description,permissions:BUILTIN[key],is_system:true,editable:true,staff_count:0});
});
r.delete("/roles/:key",requireBusinessPermission("staff.manage"),async c=>{
 const p=c.get("businessPrincipal"),key=c.req.param("key");if(p.role!=="owner")return bad(c,403,"FORBIDDEN","Only owner can delete roles");
 const role=await c.env.DB.prepare("SELECT is_system FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,key).first<any>();if(!role)return bad(c,404,"NOT_FOUND","Role not found");if(role.is_system)return bad(c,409,"SYSTEM_ROLE","Built-in role cannot be deleted");
 const used=await c.env.DB.prepare("SELECT COUNT(*) n FROM users WHERE tenant_id=? AND role=?").bind(p.tenantId,key).first<any>();if(Number(used?.n))return bad(c,409,"ROLE_IN_USE","Move staff before deleting this role");
 await c.env.DB.prepare("DELETE FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,key).run();return c.json({success:true});
});

// Staff account CRUD; password hashes and session invalidation match the login/session schema.
r.get("/staff",requireBusinessPermission("staff.view"),async c=>{
 const p=c.get("businessPrincipal"),q=(c.req.query("q")||"").trim(),role=c.req.query("role"),active=c.req.query("active"),w=["u.tenant_id=?"],a:unknown[]=[p.tenantId];
 if(q){w.push("(u.full_name LIKE ? OR u.username LIKE ?)");a.push("%"+q+"%","%"+q+"%");}if(role){w.push("u.role=?");a.push(role);}if(active==="true"||active==="false"){w.push("u.is_active=?");a.push(active==="true"?1:0);}
 const rows=await c.env.DB.prepare("SELECT u.id,u.username email,u.full_name,u.role,COALESCE(r.name,u.role) role_name,u.is_active,u.location_id FROM users u LEFT JOIN roles r ON r.tenant_id=u.tenant_id AND r.key=u.role WHERE "+w.join(" AND ")+" ORDER BY u.created_at LIMIT 5000").bind(...a).all<any>();
 return c.json(rows.results.map((x:any)=>({...x,is_active:!!x.is_active})));
});
r.post("/staff",requireBusinessPermission("staff.manage"),async c=>{
 const p=c.get("businessPrincipal"),b=obj(await c.req.json().catch(()=>null));
 if(!b||typeof b.full_name!=="string"||!b.full_name.trim()||b.full_name.length>80||!email(b.email)||typeof b.password!=="string"||b.password.length<8||b.password.length>64||typeof b.role!=="string")return bad(c,422,"VALIDATION_ERROR","Provide staff name, email, role and 8-64 character password");
 if(p.role!=="owner"&&["owner","manager"].includes(b.role))return bad(c,403,"FORBIDDEN","Only owner can add managers or owners");
 const role=await c.env.DB.prepare("SELECT key,permissions FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,b.role).first<any>();if(!role)return bad(c,422,"UNKNOWN_ROLE","Create the role first");if(p.role!=="owner"){const actor=await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,p.role).first<any>(),allowed=new Set<string>(parse(actor?.permissions,BUILTIN[p.role]||[]));if(parse<string[]>(role.permissions,[]).some(x=>!allowed.has(x)))return bad(c,403,"ROLE_ESCALATION","You cannot assign permissions you do not have");}if(b.location_id!==undefined&&b.location_id!==null){const loc=await c.env.DB.prepare("SELECT id FROM locations WHERE id=? AND tenant_id=?").bind(b.location_id,p.tenantId).first();if(!loc)return bad(c,422,"INVALID_LOCATION","Location does not belong to this business");}
 const mail=(b.email as string).trim().toLowerCase();if(await c.env.DB.prepare("SELECT id FROM global_users WHERE lower(email)=?").bind(mail).first())return bad(c,409,"EMAIL_EXISTS","Email is already registered");
 const id=crypto.randomUUID(),gid=crypto.randomUUID(),pw=await hashPassword(b.password),phone=typeof b.phone==="string"?b.phone.replace(/\s/g,""):null;
 try{await c.env.DB.batch([
 c.env.DB.prepare("INSERT INTO global_users(id,email,phone,full_name,password_hash,is_active) VALUES(?,?,?,?,?,1)").bind(gid,mail,phone,b.full_name.trim(),pw),
 c.env.DB.prepare("INSERT INTO users(id,tenant_id,username,full_name,role,location_id,password_hash,is_active) VALUES(?,?,?,?,?,?,?,1)").bind(id,p.tenantId,mail,b.full_name.trim(),b.role,b.location_id??null,pw),
 c.env.DB.prepare("INSERT INTO audit_logs(id,tenant_id,actor_staff_id,actor_name,action,entity_type,entity_id,summary) VALUES(?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),p.tenantId,p.staffId,p.role,"staff.create","staff",id,b.full_name.trim()+" as "+b.role)
 ]);}catch{return bad(c,409,"STAFF_CREATE_CONFLICT","Could not create staff; email, phone or location may already exist");}
 return c.json({id,email:mail,full_name:b.full_name.trim(),role:b.role,role_name:b.role,is_active:true,location_id:b.location_id??null},201);
});
r.put("/staff/:id",requireBusinessPermission("staff.manage"),async c=>{
 const p=c.get("businessPrincipal"),id=c.req.param("id"),b=obj(await c.req.json().catch(()=>null));if(!uuid(id)||!b)return bad(c,422,"VALIDATION_ERROR","Invalid staff id or body");
 const u=await c.env.DB.prepare("SELECT * FROM users WHERE id=? AND tenant_id=?").bind(id,p.tenantId).first<any>();if(!u)return bad(c,404,"NOT_FOUND","Staff not found");
 const role=b.role===undefined?u.role:b.role;if(p.role!=="owner"&&(["owner","manager"].includes(u.role)||["owner","manager"].includes(role)))return bad(c,403,"FORBIDDEN","Only owner can change managers or owners");
 if(id===p.staffId&&(b.is_active===false||role!==u.role))return bad(c,400,"SELF_LOCKOUT","Cannot deactivate or change your own role");
 if(b.role!==undefined){const target=await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,role).first<any>();if(!target)return bad(c,422,"UNKNOWN_ROLE","Unknown role");if(p.role!=="owner"){const actor=await c.env.DB.prepare("SELECT permissions FROM roles WHERE tenant_id=? AND key=?").bind(p.tenantId,p.role).first<any>(),allowed=new Set<string>(parse(actor?.permissions,BUILTIN[p.role]||[]));if(parse<string[]>(target.permissions,[]).some(x=>!allowed.has(x)))return bad(c,403,"ROLE_ESCALATION","You cannot assign permissions you do not have");}}if(b.location_id!==undefined&&b.location_id!==null){const loc=await c.env.DB.prepare("SELECT id FROM locations WHERE id=? AND tenant_id=?").bind(b.location_id,p.tenantId).first();if(!loc)return bad(c,422,"INVALID_LOCATION","Location does not belong to this business");}
 if(b.password!==undefined&&(typeof b.password!=="string"||b.password.length<8||b.password.length>64))return bad(c,422,"VALIDATION_ERROR","Password must be 8-64 characters");
 const global=await c.env.DB.prepare("SELECT id FROM global_users WHERE lower(email)=lower(?)").bind(u.username).first<any>();
 const set:string[]=[],vals:unknown[]=[];for(const k of ["full_name","role","is_active","location_id"])if(b[k]!==undefined){set.push(k+"=?");vals.push(k==="is_active"?(b[k]?1:0):b[k]);}
 const newHash=b.password?await hashPassword(b.password):null;if(newHash){set.push("password_hash=?");vals.push(newHash);}
 if(set.length){await c.env.DB.prepare("UPDATE users SET "+set.join(",")+" WHERE id=? AND tenant_id=?").bind(...vals,id,p.tenantId).run();
 if(global){const gs:string[]=[],gv:unknown[]=[];if(b.full_name!==undefined){gs.push("full_name=?");gv.push(b.full_name);}if(newHash){gs.push("password_hash=?");gv.push(newHash);}if(gs.length)await c.env.DB.prepare("UPDATE global_users SET "+gs.join(",")+" WHERE id=?").bind(...gv,global.id).run();}
 if(b.is_active===false||b.password||b.role!==undefined)await c.env.DB.prepare("UPDATE user_sessions SET revoked_at=CURRENT_TIMESTAMP,revoked_reason='Staff access changed' WHERE tenant_id=? AND staff_id=? AND revoked_at IS NULL").bind(p.tenantId,id).run();
 await c.env.DB.prepare("INSERT INTO audit_logs(id,tenant_id,actor_staff_id,actor_name,action,entity_type,entity_id,summary) VALUES(?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),p.tenantId,p.staffId,p.role,"staff.update","staff",id,"Staff account updated").run();}
 const out=await c.env.DB.prepare("SELECT u.id,u.username email,u.full_name,u.role,COALESCE(r.name,u.role) role_name,u.is_active,u.location_id FROM users u LEFT JOIN roles r ON r.tenant_id=u.tenant_id AND r.key=u.role WHERE u.id=? AND u.tenant_id=?").bind(id,p.tenantId).first<any>();return c.json({...out,is_active:!!out.is_active});
});

// Audit log and plan/module visibility
r.get("/audit",requireBusinessPermission("audit.view"),async c=>{
 const p=c.get("businessPrincipal"),action=c.req.query("action"),staff=c.req.query("staff_id"),limit=Math.min(500,Math.max(1,Number(c.req.query("limit")||100))),offset=Math.max(0,Number(c.req.query("offset")||0));
 if(!Number.isInteger(limit)||!Number.isInteger(offset)||staff&&!uuid(staff))return bad(c,400,"VALIDATION_ERROR","Invalid audit filters");
 const w=["tenant_id=?"],a:unknown[]=[p.tenantId];if(action){w.push("action LIKE ?");a.push(action+"%");}if(staff){w.push("actor_staff_id=?");a.push(staff);}if(c.req.query("date_from")){w.push("created_at>=?");a.push(c.req.query("date_from"));}if(c.req.query("date_to")){w.push("created_at<?");a.push(c.req.query("date_to"));}
 const total=await c.env.DB.prepare("SELECT COUNT(*) n FROM audit_logs WHERE "+w.join(" AND ")).bind(...a).first<any>(),rows=await c.env.DB.prepare("SELECT * FROM audit_logs WHERE "+w.join(" AND ")+" ORDER BY created_at DESC LIMIT ? OFFSET ?").bind(...a,limit,offset).all<any>();
 return c.json({total:Number(total?.n||0),items:rows.results.map((x:any)=>({id:x.id,action:x.action,label:x.action,actor_name:x.actor_name,actor_staff_id:x.actor_staff_id,entity_type:x.entity_type,entity_id:x.entity_id,summary:x.summary,details:parse(x.details,null),created_at:x.created_at}))});
});
r.get("/modules",async c=>{
 const t=c.get("businessPrincipal").tenantId,cfg=await c.env.DB.prepare("SELECT plan_key,feature_overrides,limit_overrides FROM tenant_configs WHERE vendor_id=?").bind(t).first<any>(),plan=cfg?.plan_key?await c.env.DB.prepare("SELECT name,features,limits FROM plans WHERE key=?").bind(cfg.plan_key).first<any>():null,s=await c.env.DB.prepare("SELECT disabled_modules FROM business_settings WHERE tenant_id=?").bind(t).first<any>();
 const fs=new Set<string>(parse(plan?.features,Object.keys(FEATURES)));for(const [k,v] of Object.entries(parse<Record<string,boolean>>(cfg?.feature_overrides,{})))if(v)fs.add(k);else fs.delete(k);const hidden=new Set(parse<string[]>(s?.disabled_modules,[]));
 return c.json({plan_key:cfg?.plan_key||"pro",plan_name:plan?.name||"Pro",limits:{...parse(plan?.limits,{}),...parse(cfg?.limit_overrides,{})},modules:Object.entries(FEATURES).map(([key,name])=>({key,name,in_plan:fs.has(key),hidden:hidden.has(key),enabled:fs.has(key)&&!hidden.has(key)}))});
});
r.put("/modules",requireBusinessPermission("settings.manage"),async c=>{
 const p=c.get("businessPrincipal"),b=obj(await c.req.json().catch(()=>null));if(p.role!=="owner")return bad(c,403,"FORBIDDEN","Only owner can change modules");
 if(!Array.isArray(b?.hidden)||b.hidden.some(x=>typeof x!=="string"||!(x in FEATURES)))return bad(c,422,"VALIDATION_ERROR","Invalid hidden modules");
 await c.env.DB.prepare("UPDATE business_settings SET disabled_modules=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=?").bind(JSON.stringify([...new Set(b.hidden)]),p.tenantId).run();const cfg=await c.env.DB.prepare("SELECT plan_key,feature_overrides,limit_overrides FROM tenant_configs WHERE vendor_id=?").bind(p.tenantId).first<any>(),plan=cfg?.plan_key?await c.env.DB.prepare("SELECT name,features,limits FROM plans WHERE key=?").bind(cfg.plan_key).first<any>():null,s=await c.env.DB.prepare("SELECT disabled_modules FROM business_settings WHERE tenant_id=?").bind(p.tenantId).first<any>();const fs=new Set<string>(parse(plan?.features,Object.keys(FEATURES)));for(const [k,v] of Object.entries(parse<Record<string,boolean>>(cfg?.feature_overrides,{})))if(v)fs.add(k);else fs.delete(k);const hidden=new Set(parse<string[]>(s?.disabled_modules,[]));return c.json({plan_key:cfg?.plan_key||"pro",plan_name:plan?.name||"Pro",limits:{...parse(plan?.limits,{}),...parse(cfg?.limit_overrides,{})},modules:Object.entries(FEATURES).map(([key,name])=>({key,name,in_plan:fs.has(key),hidden:hidden.has(key),enabled:fs.has(key)&&!hidden.has(key)}))});
});

// Tenant-scoped private R2 file storage; no public bucket URL is exposed.
r.put("/media/*",requireBusinessPermission("settings.manage"),async c=>{
 if(!c.env.MEDIA)return bad(c,503,"MEDIA_NOT_CONFIGURED","Bind a private R2 bucket as MEDIA");
 const key=decodeURIComponent(c.req.path.split("/media/")[1]||""),type=c.req.header("Content-Type")||"",allowed=["image/jpeg","image/png","image/webp","application/pdf"];
 if(!key||key.length>180||key.split("/").some(x=>!x||x==="."||x==="..")||!/^[A-Za-z0-9_./-]+$/.test(key))return bad(c,422,"INVALID_KEY","Invalid media key");
 if(!allowed.includes(type))return bad(c,422,"INVALID_TYPE","Only JPEG, PNG, WebP and PDF are allowed");
 const size=Number(c.req.header("Content-Length")||0);if(size>5242880)return bad(c,413,"TOO_LARGE","Maximum upload size is 5 MB");
 const data=await c.req.arrayBuffer();if(data.byteLength>5242880)return bad(c,413,"TOO_LARGE","Maximum upload size is 5 MB");
 const tenant=c.get("businessPrincipal").tenantId;await c.env.MEDIA.put(tenant+"/"+key,data,{httpMetadata:{contentType:type},customMetadata:{tenant_id:tenant}});
 return c.json({key,content_type:type,size:data.byteLength},201);
});
r.get("/media/*",requireBusinessPermission("staff.self"),async c=>{
 if(!c.env.MEDIA)return bad(c,503,"MEDIA_NOT_CONFIGURED","Bind a private R2 bucket as MEDIA");
 const key=decodeURIComponent(c.req.path.split("/media/")[1]||""),o=await c.env.MEDIA.get(c.get("businessPrincipal").tenantId+"/"+key);if(!o)return bad(c,404,"NOT_FOUND","File not found");
 c.header("Content-Type",o.httpMetadata?.contentType||"application/octet-stream");c.header("Cache-Control","private, no-store");c.header("X-Content-Type-Options","nosniff");return c.body(o.body);
});
r.delete("/media/*",requireBusinessPermission("settings.manage"),async c=>{
 if(!c.env.MEDIA)return bad(c,503,"MEDIA_NOT_CONFIGURED","Bind a private R2 bucket as MEDIA");
 const key=decodeURIComponent(c.req.path.split("/media/")[1]||"");if(!key||key.includes(".."))return bad(c,422,"INVALID_KEY","Invalid media key");
 await c.env.MEDIA.delete(c.get("businessPrincipal").tenantId+"/"+key);return c.json({success:true});
});

const SETTINGS=["business_name","business_type","address","phone","email","gstin","fssai","upi_id","currency_symbol","prices_include_tax","default_tax_rate","gst_registration","default_tax_class_id","invoice_prefix","receipt_footer","loyalty_enabled","loyalty_points_per_100","loyalty_point_value","store_enabled","qr_ordering_enabled","qr_payment_mode","ops_thresholds","low_stock_default","email_enabled","email_sender_name","email_reply_to"];
const serializeSettings=(x:any,tenant:string)=>({...x,tenant_id:tenant,prices_include_tax:!!x.prices_include_tax,loyalty_enabled:!!x.loyalty_enabled,store_enabled:!!x.store_enabled,qr_ordering_enabled:!!x.qr_ordering_enabled,email_enabled:!!x.email_enabled,disabled_modules:parse(x.disabled_modules,[]),ops_thresholds:{table_amber_min:45,table_red_min:75,kitchen_amber_min:10,kitchen_red_min:20,online_wait_min:3,...parse(x.ops_thresholds,{})},charges_gst:false,gstin_state:null});
r.get("/settings",async c=>{
 const tenant=c.get("businessPrincipal").tenantId,row=await c.env.DB.prepare("SELECT * FROM business_settings WHERE tenant_id=?").bind(tenant).first<any>();
 if(!row)return bad(c,404,"NOT_FOUND","Business settings not found");return c.json(serializeSettings(row,tenant));
});
r.put("/settings",requireBusinessPermission("settings.manage"),async c=>{
 const tenant=c.get("businessPrincipal").tenantId,b=obj(await c.req.json().catch(()=>null));if(!b)return bad(c,422,"VALIDATION_ERROR","Settings object required");
 const fields=SETTINGS.filter(k=>Object.hasOwn(b,k));if(fields.some(k=>typeof b[k]==="string"&&String(b[k]).length>500))return bad(c,422,"VALIDATION_ERROR","Setting value too long");
 if(b.currency_symbol!==undefined&&(typeof b.currency_symbol!=="string"||!b.currency_symbol.trim()||b.currency_symbol.length>4))return bad(c,422,"VALIDATION_ERROR","Currency symbol must be 1-4 characters");
 if(b.default_tax_rate!==undefined&&(!Number.isFinite(Number(b.default_tax_rate))||Number(b.default_tax_rate)<0||Number(b.default_tax_rate)>40))return bad(c,422,"VALIDATION_ERROR","Invalid default tax rate");
 if(b.default_tax_class_id){const tax=await c.env.DB.prepare("SELECT id FROM tax_classes WHERE id=? AND tenant_id=?").bind(b.default_tax_class_id,tenant).first();if(!tax)return bad(c,404,"NOT_FOUND","Tax class not found");}
 if(b.ops_thresholds!==undefined){const t=obj(b.ops_thresholds),keys=["table_amber_min","table_red_min","kitchen_amber_min","kitchen_red_min","online_wait_min"];if(!t||Object.keys(t).some(k=>!keys.includes(k))||Object.values(t).some(v=>!Number.isInteger(v)||Number(v)<1||Number(v)>600)||Number(t.table_red_min??75)<=Number(t.table_amber_min??45)||Number(t.kitchen_red_min??20)<=Number(t.kitchen_amber_min??10))return bad(c,422,"VALIDATION_ERROR","Invalid operations alert thresholds");}
 if(b.qr_payment_mode!==undefined&&!["counter","upi","both"].includes(String(b.qr_payment_mode)))return bad(c,422,"VALIDATION_ERROR","Invalid QR payment mode");
 if(b.qr_payment_mode==="upi"||b.qr_payment_mode==="both"){const existing=await c.env.DB.prepare("SELECT upi_id FROM business_settings WHERE tenant_id=?").bind(tenant).first<any>();if(!(b.upi_id||existing?.upi_id))return bad(c,422,"VALIDATION_ERROR","Add a UPI ID before enabling UPI payments");}
 if(!fields.length){const row=await c.env.DB.prepare("SELECT * FROM business_settings WHERE tenant_id=?").bind(tenant).first<any>();return c.json(serializeSettings(row,tenant));}
 const values=fields.map(k=>k==="ops_thresholds"?JSON.stringify(b[k]):typeof b[k]==="string"?(b[k] as string).trim()||null:b[k]);
 await c.env.DB.prepare("UPDATE business_settings SET "+fields.map(k=>k+"=?").join(",")+",updated_at=CURRENT_TIMESTAMP WHERE tenant_id=?").bind(...values,tenant).run();
 for(const [code,k] of [["ONLINE","store_enabled"],["QR","qr_ordering_enabled"]] as const)if(b[k]!==undefined)await c.env.DB.prepare("UPDATE sales_channels SET enabled=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND code=?").bind(b[k]?1:0,tenant,code).run();
 await c.env.DB.prepare("INSERT INTO audit_logs(id,tenant_id,actor_staff_id,actor_name,action,entity_type,summary) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenant,c.get("businessPrincipal").staffId,c.get("businessPrincipal").role,"settings.update","settings",fields.join(", ")).run();
 const row=await c.env.DB.prepare("SELECT * FROM business_settings WHERE tenant_id=?").bind(tenant).first<any>();return c.json(serializeSettings(row,tenant));
});

export default r;
