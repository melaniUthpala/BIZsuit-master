import { Hono } from "hono";
import { hashPassword, verifyPassword } from "../lib/password-hash";
import { issueBizSuitTokenPair, verifyBizSuitToken } from "../lib/jwt";

type Env = {
  Bindings: {
    DB: D1Database;
    JWT_SECRET: string;
    APP_ENV?: string;
  };
  Variables: {
    authUser?: { id: string; email: string; full_name: string | null; profile_photo: string | null; platform_role: string | null };
    authClaims?: Awaited<ReturnType<typeof verifyBizSuitToken>>;
  };
};

const router = new Hono<Env>();
/** Reject platform tokens immediately when an administrator's platform role is removed or changed in D1. */
export function isActivePlatformSession(
  session: { kind?: unknown; user_platform_role?: unknown } | null | undefined,
  claims: { role?: unknown } | null | undefined,
): boolean {
  return !!session && !!claims &&
    session.kind === "platform" &&
    typeof claims.role === "string" && claims.role.length > 0 &&
    session.user_platform_role === claims.role;
}

const OWNER_PERMISSIONS = [
  "orders.create","orders.view_all","orders.pay","orders.discount","orders.void_item","orders.cancel","orders.reprint","orders.accept_online",
  "tables.view","tables.manage","tables.transfer","kitchen.view","kitchen.update","menu.view","menu.manage",
  "inventory.view","inventory.manage","customers.view","customers.view_contact","customers.manage","offers.apply","offers.manage",
  "reports.view","reports.view_own","staff.view","staff.manage","staff.self","settings.manage","channels.manage","email.manage","audit.view"
];
const BUILTIN_ROLES = [
  { key:"owner", name:"Owner", description:"Full access to everything.", permissions:OWNER_PERMISSIONS },
  { key:"manager", name:"Manager", description:"Runs daily operations and reports.", permissions:OWNER_PERMISSIONS.filter(p=>!["settings.manage","channels.manage","audit.view"].includes(p)) },
  { key:"cashier", name:"Cashier", description:"Billing, payments and customer service.", permissions:["orders.create","orders.view_all","orders.pay","orders.discount","orders.reprint","orders.accept_online","tables.view","tables.transfer","kitchen.view","kitchen.update","menu.view","inventory.view","customers.view","customers.view_contact","customers.manage","offers.apply","reports.view_own","staff.self"] },
  { key:"waiter", name:"Captain / Waiter", description:"Takes orders and manages tables.", permissions:["orders.create","tables.view","tables.transfer","kitchen.view","kitchen.update","menu.view","customers.view","offers.apply","reports.view_own","staff.self"] },
  { key:"kitchen", name:"Kitchen", description:"Kitchen display and staff self-service.", permissions:["kitchen.view","kitchen.update","menu.view","staff.self"] }
];
const DEFAULT_CHANNELS = [
  ["POS","Counter / In-store",1],["QR","QR ordering",0],["ONLINE","Online store",0],["DELIVERY","Delivery",0],["OTHER","Other orders",1]
] as const;

async function provisionBusiness(db:D1Database, user:any, businessName:string, businessType:string, device:string, ip:string|null) {
  const tenantId=crypto.randomUUID(), staffId=crypto.randomUUID(), locationId=crypto.randomUUID(), sessionId=crypto.randomUUID();
  const now=new Date().toISOString();
  const trialDays=7;
  const paidUntil=new Date(Date.now()+trialDays*86400000).toISOString();
  const statements:D1PreparedStatement[]=[
    db.prepare("INSERT INTO global_vendors (id,name,plan_type,business_type) VALUES (?,?,?,?)").bind(tenantId,businessName,"free",businessType),
    db.prepare("INSERT INTO tenant_configs (vendor_id,db_url,status,paid_until,session_version) VALUES (?,NULL,'active',?,1)").bind(tenantId,paidUntil),
    db.prepare("INSERT INTO locations (id,tenant_id,name) VALUES (?,?,?)").bind(locationId,tenantId,"Main Branch"),
    db.prepare("INSERT INTO users (id,tenant_id,username,full_name,role,location_id,password_hash,is_active) VALUES (?,?,?,?,?,?,?,1)").bind(staffId,tenantId,user.email,user.full_name,"owner",locationId,user.password_hash),
    db.prepare("INSERT INTO business_settings (tenant_id,business_name,business_type,phone,email,currency_symbol,default_tax_rate,gst_registration) VALUES (?,?,?,?,?,'Rs.',0,'unregistered')").bind(tenantId,businessName,businessType,user.phone,user.email),
    ...BUILTIN_ROLES.map(role=>db.prepare("INSERT INTO roles (id,tenant_id,key,name,description,permissions,is_system) VALUES (?,?,?,?,?,?,1)").bind(crypto.randomUUID(),tenantId,role.key,role.name,role.description,JSON.stringify(role.permissions))),
    ...DEFAULT_CHANNELS.map(([code,name,enabled])=>db.prepare("INSERT INTO sales_channels (id,tenant_id,code,name,enabled,commission_pct,webhook_secret) VALUES (?,?,?,?,?,0,?)").bind(crypto.randomUUID(),tenantId,code,name,enabled,crypto.randomUUID()+crypto.randomUUID())),
    db.prepare("INSERT INTO subscriptions (id,vendor_id,snap_entitlements,start_date,end_date) VALUES (?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,JSON.stringify({kind:"trial",plan_key:"pro",plan_name:"Free trial",features:[],limits:{}}),now,paidUntil),
    db.prepare("INSERT INTO user_sessions (id,user_id,tenant_id,staff_id,kind,device,ip,last_seen_at) VALUES (?,?,?,?,'business',?,?,?)").bind(sessionId,user.id,tenantId,staffId,device,ip,now)
  ];
  await db.batch(statements);
  return { id:staffId,tenant_id:tenantId,role:"owner",full_name:user.full_name,business_name:businessName,session_version:1,session_id:sessionId };
}

const encoder = new TextEncoder();

function jsonError(c: any, status: number, detail: string) {
  return c.json({ detail }, status);
}

async function rateLimit(db: D1Database, secret: string, scope: string, identifier: string, maxHits: number) {
  const keyMaterial = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", keyMaterial, encoder.encode(scope + ":" + identifier)));
  const key = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  const now = Math.floor(Date.now() / 1000);
  const start = now - (now % 900);
  const row = await db.prepare(`
    INSERT INTO auth_rate_limits (bucket_key, window_started_at, hit_count)
    VALUES (?, ?, 1)
    ON CONFLICT(bucket_key) DO UPDATE SET
      hit_count = CASE WHEN auth_rate_limits.window_started_at <= ? THEN 1 ELSE auth_rate_limits.hit_count + 1 END,
      window_started_at = CASE WHEN auth_rate_limits.window_started_at <= ? THEN excluded.window_started_at ELSE auth_rate_limits.window_started_at END
    WHERE auth_rate_limits.window_started_at <= ? OR auth_rate_limits.hit_count < ?
    RETURNING hit_count
  `).bind(key, start, now - 900, now - 900, now - 900, maxHits).first();
  return row !== null;
}

async function issueTokens(c: any, user: any, membership: any | null, sessionId: string) {
  const platform = !membership;
  const identity = {
    sub: user.id,
    tenant_id: membership?.tenant_id ?? null,
    role: membership?.role ?? user.platform_role ?? "platform",
    staff_id: membership?.id ?? null,
    sid: sessionId,
    sv: Number(membership?.session_version ?? 1),
  };
  const pair = await issueBizSuitTokenPair(identity, c.env.JWT_SECRET);
  const response: Record<string, unknown> = {
    success: true,
    ...{ access_token: pair.accessToken, refresh_token: pair.refreshToken },
    token_type: "bearer",
    account_type: platform ? "platform" : "business",
    tenant_id: membership?.tenant_id ?? null,
    role: membership?.role ?? null,
    platform_role: user.platform_role ?? null,
    user: {
      id: user.id,
      email: user.email,
      full_name: user.full_name ?? membership?.full_name ?? null,
      profile_photo: user.profile_photo ?? null,
      role: membership?.role ?? null,
      staff_id: membership?.id ?? null,
    },
    business_name: membership?.business_name ?? null,
    subscription: null,
  };
  return response;
}

async function requireAccess(c: any, next: () => Promise<void>) {
  const header = c.req.header("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return jsonError(c, 401, "Not authenticated");
  try {
    const claims = await verifyBizSuitToken(match[1], c.env.JWT_SECRET, "access");
    const session = (await c.env.DB.prepare(`
      SELECT s.id, s.user_id, s.tenant_id, s.staff_id, s.kind, s.revoked_at,
             gu.is_active AS user_active, gu.platform_role AS user_platform_role, tc.status AS tenant_status,
             tc.session_version, u.role AS membership_role, u.is_active AS membership_active
      FROM user_sessions s
      INNER JOIN global_users gu ON gu.id = s.user_id
      LEFT JOIN tenant_configs tc ON tc.vendor_id = s.tenant_id
      LEFT JOIN users u ON u.id = s.staff_id AND u.tenant_id = s.tenant_id
      WHERE s.id = ? AND s.user_id = ? LIMIT 1
    `).bind(claims.sid, claims.sub).first()) as any;
    if (!session || session.revoked_at || session.user_active !== 1) return jsonError(c, 401, "Session expired. Please sign in again.");
    if (claims.tenant_id) {
      if (session.kind !== "business" || session.tenant_id !== claims.tenant_id ||
          session.staff_id !== claims.staff_id || session.membership_active !== 1 ||
          session.tenant_status !== "active" || Number(session.session_version ?? 1) !== claims.sv ||
          session.membership_role !== claims.role) {
        return jsonError(c, 401, "Business session is no longer active. Please sign in again.");
      }
    } else if (!isActivePlatformSession(session, claims)) {
      return jsonError(c, 401, "Platform session is no longer active.");
    }
    c.set("authClaims", claims);
    c.set("authUser", { id: claims.sub });
    await next();
  } catch {
    return jsonError(c, 401, "Invalid or expired access token");
  }
}

router.post("/login", async (c) => {
  const body = await c.req.json<{ email?: unknown; password?: unknown }>().catch(() => ({} as { email?: unknown; password?: unknown }));
  const identifier = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (identifier.length < 3 || identifier.length > 254 || typeof body.password !== "string" || body.password.length < 1 || body.password.length > 128) {
    return jsonError(c, 422, "Please provide a valid email/phone and password.");
  }
  if (!(await rateLimit(c.env.DB, c.env.JWT_SECRET, "login", identifier, 20))) {
    return jsonError(c, 429, "Too many sign-in attempts. Please try again later.");
  }
  const user = (await c.env.DB.prepare(`
    SELECT id, email, phone, full_name, profile_photo, password_hash, is_active, platform_role
    FROM global_users
    WHERE lower(email) = ? OR phone = ? LIMIT 1
  `).bind(identifier, identifier.replace(/\s/g, "")).first()) as any;
  if (!user || user.is_active !== 1 || !(await verifyPassword(body.password, user.password_hash))) {
    return jsonError(c, 401, "Incorrect email/phone or password. If this account still uses the legacy password format, complete password reset first.");
  }

  let membership: any | null = null;
  if (!user.platform_role) {
    membership = await c.env.DB.prepare(`
      SELECT u.id, u.tenant_id, u.full_name, u.role, tc.session_version,
             COALESCE(bs.business_name, gv.name) AS business_name, tc.status AS tenant_status
      FROM users u
      INNER JOIN global_vendors gv ON gv.id = u.tenant_id
      LEFT JOIN business_settings bs ON bs.tenant_id = u.tenant_id
      LEFT JOIN tenant_configs tc ON tc.vendor_id = u.tenant_id
      WHERE lower(u.username) = lower(?) AND u.is_active = 1
      ORDER BY u.created_at ASC LIMIT 1
    `).bind(user.email).first();
    if (!membership) return jsonError(c, 401, "This account is not active for any business.");
    if (membership.tenant_status && membership.tenant_status !== "active") return jsonError(c, 403, "This business account is suspended.");
  }

  const sessionId = crypto.randomUUID();
  const device = (c.req.header("user-agent") || "Unknown device").slice(0, 120);
  const ip = (c.req.header("CF-Connecting-IP") || "").slice(0, 64) || null;
  await c.env.DB.prepare(`
    INSERT INTO user_sessions (id, user_id, tenant_id, staff_id, kind, device, ip, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(sessionId, user.id, membership?.tenant_id ?? null, membership?.id ?? null, membership ? "business" : "platform", device, ip, new Date().toISOString()).run();
  return c.json(await issueTokens(c, user, membership, sessionId));
});

router.post("/refresh", async (c) => {
  const body = await c.req.json<{ refresh_token?: unknown }>().catch(() => ({} as { refresh_token?: unknown }));
  if (typeof body.refresh_token !== "string" || body.refresh_token.length < 10 || body.refresh_token.length > 2048) {
    return jsonError(c, 422, "A valid refresh token is required.");
  }
  try {
    const claims = await verifyBizSuitToken(body.refresh_token, c.env.JWT_SECRET, "refresh");
    const row = (await c.env.DB.prepare(`
      SELECT s.id, s.user_id, s.tenant_id, s.staff_id, s.kind, s.revoked_at,
             gu.email, gu.full_name, gu.profile_photo, gu.platform_role, gu.is_active,
             tc.status AS tenant_status, tc.session_version,
             u.role, u.full_name AS member_name, u.is_active AS membership_active,
             COALESCE(bs.business_name, gv.name) AS business_name
      FROM user_sessions s
      INNER JOIN global_users gu ON gu.id = s.user_id
      LEFT JOIN tenant_configs tc ON tc.vendor_id = s.tenant_id
      LEFT JOIN users u ON u.id = s.staff_id AND u.tenant_id = s.tenant_id
      LEFT JOIN global_vendors gv ON gv.id = s.tenant_id
      LEFT JOIN business_settings bs ON bs.tenant_id = s.tenant_id
      WHERE s.id = ? AND s.user_id = ? LIMIT 1
    `).bind(claims.sid, claims.sub).first()) as any;
    if (!row || row.revoked_at || row.is_active !== 1) return jsonError(c, 401, "Session expired. Please sign in again.");
    let membership: any | null = null;
    if (claims.tenant_id) {
      if (row.kind !== "business" || row.tenant_id !== claims.tenant_id || row.staff_id !== claims.staff_id ||
          row.membership_active !== 1 || row.tenant_status !== "active" ||
          Number(row.session_version ?? 1) !== claims.sv || row.role !== claims.role) {
        return jsonError(c, 401, "Business membership is no longer active. Please sign in again.");
      }
      membership = { id: row.staff_id, tenant_id: row.tenant_id, role: row.role, full_name: row.member_name,
        business_name: row.business_name, session_version: row.session_version };
    } else if (row.kind !== "platform" || !row.platform_role) {
      return jsonError(c, 401, "Platform session is no longer active.");
    }
    await c.env.DB.prepare("UPDATE user_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(new Date().toISOString(), row.id).run();
    return c.json(await issueTokens(c, row, membership, row.id));
  } catch {
    return jsonError(c, 401, "Session expired. Please sign in again.");
  }
});

router.post("/logout", async (c) => {
  const header = c.req.header("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (match) {
    try {
      const claims = await verifyBizSuitToken(match[1], c.env.JWT_SECRET, "access");
      await c.env.DB.prepare(`
        UPDATE user_sessions SET revoked_at = ?, revoked_reason = 'Signed out'
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL
      `).bind(new Date().toISOString(), claims.sid, claims.sub).run();
    } catch {
      // Match the source API: logout is idempotent for invalid or expired access tokens.
    }
  }
  return c.json({ success: true });
});

router.get("/me", requireAccess, async (c) => {
  const claims = c.get("authClaims")!;
  const user = await c.env.DB.prepare("SELECT id, email, phone, full_name, profile_photo, platform_role FROM global_users WHERE id = ?")
    .bind(claims.sub).first();
  if (!user) return jsonError(c, 401, "Account not found");
  if (!claims.tenant_id) return c.json({ id: user.id, email: user.email, full_name: user.full_name, platform_role: user.platform_role, account_type: "platform" });
  const member = await c.env.DB.prepare("SELECT id, full_name, role, tenant_id FROM users WHERE id = ? AND tenant_id = ? AND is_active = 1")
    .bind(claims.staff_id, claims.tenant_id).first();
  if (!member) return jsonError(c, 401, "Business membership not found");
  return c.json({ account_type: "business", staff_id: member.id, id: user.id, email: user.email, phone: user.phone,
    full_name: user.full_name || member.full_name, profile_photo: user.profile_photo, role: member.role, tenant_id: member.tenant_id });
});

router.get("/businesses", requireAccess, async (c) => {
  const claims = c.get("authClaims")!;
  if (!claims.tenant_id) return c.json([]);
  const user = await c.env.DB.prepare("SELECT email FROM global_users WHERE id = ? AND is_active = 1").bind(claims.sub).first<{ email: string }>();
  if (!user) return jsonError(c, 401, "Account not found");
  const rows = await c.env.DB.prepare(`
    SELECT u.tenant_id, COALESCE(bs.business_name, gv.name) AS business_name, gv.business_type,
           u.role, CASE WHEN tc.status IS NULL OR tc.status = 'active' THEN 1 ELSE 0 END AS active
    FROM users u INNER JOIN global_vendors gv ON gv.id = u.tenant_id
    LEFT JOIN business_settings bs ON bs.tenant_id = u.tenant_id
    LEFT JOIN tenant_configs tc ON tc.vendor_id = u.tenant_id
    WHERE lower(u.username) = lower(?) AND u.is_active = 1 ORDER BY u.created_at
  `).bind(user.email).all();
  return c.json((rows.results || []).map((r: any) => ({ ...r, active: r.active === 1 })));
});

router.post("/switch-business", requireAccess, async (c) => {
  const claims = c.get("authClaims")!;
  const body = await c.req.json<{ tenant_id?: unknown }>().catch(() => ({} as { tenant_id?: unknown }));
  if (typeof body.tenant_id !== "string" || body.tenant_id.length < 1 || body.tenant_id.length > 64) {
    return jsonError(c, 422, "A valid business is required.");
  }
  const user = await c.env.DB.prepare("SELECT id, email, full_name, profile_photo, platform_role, is_active FROM global_users WHERE id = ?")
    .bind(claims.sub).first();
  if (!user || user.is_active !== 1 || user.platform_role) return jsonError(c, 401, "Account not available.");
  const membership = await c.env.DB.prepare(`
    SELECT u.id, u.tenant_id, u.full_name, u.role, tc.session_version,
           COALESCE(bs.business_name, gv.name) AS business_name, tc.status AS tenant_status
    FROM users u INNER JOIN global_vendors gv ON gv.id = u.tenant_id
    LEFT JOIN business_settings bs ON bs.tenant_id = u.tenant_id
    LEFT JOIN tenant_configs tc ON tc.vendor_id = u.tenant_id
    WHERE u.tenant_id = ? AND lower(u.username) = lower(?) AND u.is_active = 1 LIMIT 1
  `).bind(body.tenant_id, user.email).first();
  if (!membership) return jsonError(c, 403, "You do not have access to this business.");
  if (membership.tenant_status && membership.tenant_status !== "active") return jsonError(c, 403, "This business account is suspended.");
  const sessionId = crypto.randomUUID();
  await c.env.DB.prepare(`
    INSERT INTO user_sessions (id, user_id, tenant_id, staff_id, kind, device, ip, last_seen_at)
    VALUES (?, ?, ?, ?, 'business', ?, ?, ?)
  `).bind(sessionId, user.id, membership.tenant_id, membership.id,
    (c.req.header("user-agent") || "Unknown device").slice(0, 120),
    (c.req.header("CF-Connecting-IP") || "").slice(0, 64) || null, new Date().toISOString()).run();
  return c.json(await issueTokens(c, user, membership, sessionId));
});


router.post("/register", async (c) => {
  const body=await c.req.json<{vendor_name?:unknown;owner_name?:unknown;email?:unknown;phone?:unknown;password?:unknown;business_type?:unknown;profile_photo?:unknown}>().catch(()=>({} as any));
  const vendorName=typeof body.vendor_name==="string"?body.vendor_name.trim():"";
  const ownerName=typeof body.owner_name==="string"?body.owner_name.trim():null;
  const email=typeof body.email==="string"?body.email.trim().toLowerCase():"";
  const phone=typeof body.phone==="string"?body.phone.replace(/\s/g,""):"";
  const businessType=body.business_type??"restaurant";
  const photo=body.profile_photo??null;
  if(vendorName.length<2||vendorName.length>100||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||
    !/^\+?[0-9]{6,16}$/.test(phone)||typeof body.password!=="string"||body.password.length<8||body.password.length>64||
    !["restaurant","retail","cloud_kitchen","cafe"].includes(String(businessType))||
    (ownerName!==null&&ownerName.length>80)||(photo!==null&&(typeof photo!=="string"||photo.length>700000||!photo.startsWith("data:image/jpeg;base64,")))) {
    return jsonError(c,422,"Please check the registration details and try again.");
  }
  const ip=(c.req.header("CF-Connecting-IP")||"unknown").slice(0,64);
  let existing: { id: string } | null;
  try {
    if(!(await rateLimit(c.env.DB,c.env.JWT_SECRET,"register-ip",ip,5))) return jsonError(c,429,"Too many registration attempts. Please try again later.");
    existing=await c.env.DB.prepare("SELECT id FROM global_users WHERE lower(email)=? OR phone=? LIMIT 1").bind(email,phone).first<{id:string}>();
  } catch(error) {
    console.error("BIZsuit registration preflight failed",{message:error instanceof Error?error.message:"unknown"});
    return jsonError(c,503,"Registration service is temporarily unavailable. Please try again later.");
  }
  if(existing) return jsonError(c,409,"An account with this email or phone number already exists.");
  const user={id:crypto.randomUUID(),email,phone,full_name:ownerName,profile_photo:photo,password_hash:""};
  const businessName=vendorName;
  try {
    // Keep password derivation inside the guarded registration block so staging
    // diagnostics can report crypto/runtime failures instead of a generic 500.
    user.password_hash=await hashPassword(body.password);
    await c.env.DB.prepare("INSERT INTO global_users (id,email,phone,full_name,profile_photo,password_hash,is_active) VALUES (?,?,?,?,?,?,1)")
      .bind(user.id,user.email,user.phone,user.full_name,user.profile_photo,user.password_hash).run();
    const membership=await provisionBusiness(c.env.DB,user,businessName,String(businessType),(c.req.header("user-agent")||"Unknown device").slice(0,120),ip);
    return c.json(await issueTokens(c,user,membership,membership.session_id));
  } catch(error) {
    await c.env.DB.prepare("DELETE FROM global_users WHERE id=?").bind(user.id).run().catch(()=>undefined);
    const registrationError=error instanceof Error?error.message:"unknown";
    console.error("BIZsuit registration failed",{message:registrationError});
    if(c.env.APP_ENV==="staging") {
      return c.json({detail:"Registration failed in staging.",debug_error:registrationError},500);
    }
    return jsonError(c,500,"Registration could not be completed. Please try again.");
  }
});

router.post("/businesses", requireAccess, async (c) => {
  const claims=c.get("authClaims")!;
  const body=await c.req.json<{business_name?:unknown;business_type?:unknown}>().catch(()=>({} as {business_name?:unknown;business_type?:unknown}));
  const name=typeof body.business_name==="string"?body.business_name.trim():"";
  const type=body.business_type??"restaurant";
  if(name.length<2||name.length>100||!["restaurant","retail","cloud_kitchen","cafe"].includes(String(type))) return jsonError(c,422,"Please provide a valid business name and type.");
  const user=await c.env.DB.prepare("SELECT id,email,phone,full_name,profile_photo,password_hash,is_active,platform_role FROM global_users WHERE id=?").bind(claims.sub).first() as any;
  if(!user||user.is_active!==1||user.platform_role) return jsonError(c,401,"Account not available.");
  const current=await c.env.DB.prepare("SELECT role FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(claims.staff_id,claims.tenant_id).first() as any;
  if(!current||current.role!=="owner") return jsonError(c,403,"Only a business owner can add another business to this account.");
  const ip=(c.req.header("CF-Connecting-IP")||"").slice(0,64)||null;
  const membership=await provisionBusiness(c.env.DB,user,name,String(type),(c.req.header("user-agent")||"Unknown device").slice(0,120),ip);
  return c.json(await issueTokens(c,user,membership,membership.session_id));
});


router.put("/profile-photo", requireAccess, async (c) => {
  const claims=c.get("authClaims")!;
  const body=await c.req.json<{profile_photo?:unknown}>().catch(()=>({} as {profile_photo?:unknown}));
  const photo=body.profile_photo??null;
  if(photo!==null&&(typeof photo!=="string"||photo.length>700000||!photo.startsWith("data:image/jpeg;base64,"))) {
    return jsonError(c,422,"Please upload a valid JPEG profile photo.");
  }
  await c.env.DB.prepare("UPDATE global_users SET profile_photo=? WHERE id=? AND is_active=1").bind(photo,claims.sub).run();
  return c.json({success:true,profile_photo:photo});
});

router.post("/change-password", requireAccess, async (c) => {
  const claims=c.get("authClaims")!;
  const body=await c.req.json<{current_password?:unknown;new_password?:unknown}>().catch(()=>({} as {current_password?:unknown;new_password?:unknown}));
  if(typeof body.current_password!=="string"||body.current_password.length<1||body.current_password.length>128||
     typeof body.new_password!=="string"||body.new_password.length<8||body.new_password.length>64) {
    return jsonError(c,422,"Please provide your current password and a new password of 8-64 characters.");
  }
  if(!(await rateLimit(c.env.DB,c.env.JWT_SECRET,"change-password",claims.sub,5))) return jsonError(c,429,"Too many attempts. Please try again later.");
  const user=await c.env.DB.prepare("SELECT password_hash,is_active FROM global_users WHERE id=?").bind(claims.sub).first<{password_hash:string;is_active:number}>();
  if(!user||user.is_active!==1) return jsonError(c,401,"Account not available.");
  if(!(await verifyPassword(body.current_password,user.password_hash))) {
    return jsonError(c,400,"Current password is incorrect. If your account still uses the legacy password format, reset your password first.");
  }
  const hashed=await hashPassword(body.new_password);
  const now=new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE global_users SET password_hash=? WHERE id=?").bind(hashed,claims.sub),
    c.env.DB.prepare("UPDATE users SET password_hash=? WHERE lower(username)= (SELECT lower(email) FROM global_users WHERE id=?)").bind(hashed,claims.sub),
    c.env.DB.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason='Password changed' WHERE user_id=? AND id<>? AND revoked_at IS NULL").bind(now,claims.sub,claims.sid)
  ]);
  return c.json({success:true});
});

router.get("/sessions", requireAccess, async (c) => {
  const claims=c.get("authClaims")!;
  const rows=await c.env.DB.prepare(`
    SELECT id,tenant_id,staff_id,kind,device,ip,created_at,last_seen_at
    FROM user_sessions WHERE user_id=? AND revoked_at IS NULL
    ORDER BY COALESCE(last_seen_at,created_at) DESC LIMIT 50
  `).bind(claims.sub).all();
  return c.json((rows.results||[]).map((row:any)=>({...row,current:row.id===claims.sid})));
});

router.delete("/sessions/:session_id", requireAccess, async (c) => {
  const claims=c.get("authClaims")!;
  const sessionId=c.req.param("session_id");
  if(sessionId.length>64) return jsonError(c,404,"Session not found.");
  const now=new Date().toISOString();
  const result=await c.env.DB.prepare(`
    UPDATE user_sessions SET revoked_at=?,revoked_reason='Signed out from another device'
    WHERE id=? AND user_id=? AND revoked_at IS NULL
  `).bind(now,sessionId,claims.sub).run();
  if(!result.meta.changes) return jsonError(c,404,"Session not found.");
  return c.json({success:true});
});

router.post("/delete-account", requireAccess, async (c) => {
  const claims=c.get("authClaims")!;
  const body=await c.req.json<{password?:unknown;confirm?:unknown}>().catch(()=>({} as {password?:unknown;confirm?:unknown}));
  if(typeof body.password!=="string"||body.password.length<1||body.password.length>128||body.confirm!=="DELETE") {
    return jsonError(c,422,"Password and confirm='DELETE' are required.");
  }
  if(!(await rateLimit(c.env.DB,c.env.JWT_SECRET,"delete-account",claims.sub,5))) return jsonError(c,429,"Too many attempts. Please try again later.");
  const user=await c.env.DB.prepare("SELECT id,email,password_hash,is_active FROM global_users WHERE id=?").bind(claims.sub).first<any>();
  if(!user||user.is_active!==1||!(await verifyPassword(body.password,user.password_hash))) return jsonError(c,400,"Password is incorrect.");
  const member=claims.tenant_id?await c.env.DB.prepare("SELECT id,role,tenant_id,username FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(claims.staff_id,claims.tenant_id).first<any>():null;
  if(!member) return jsonError(c,403,"Only an active business account can request deletion.");
  const now=new Date().toISOString();
  const randomHash=await hashPassword(crypto.randomUUID()+crypto.randomUUID());
  const statements:D1PreparedStatement[]=[];
  if(member.role==="owner") {
    // Match the FastAPI deletion contract: close this tenant, disable every tenant login,
    // erase customer contact data, and retain orders/payments/financial history.
    statements.push(c.env.DB.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason='Business account deleted' WHERE revoked_at IS NULL AND user_id IN (SELECT gu.id FROM global_users gu WHERE lower(gu.email) IN (SELECT lower(u.username) FROM users u WHERE u.tenant_id=?))").bind(now,member.tenant_id));
    statements.push(c.env.DB.prepare("UPDATE global_users SET email='deleted-'||replace(id,'-','')||'@deleted.invalid',phone=NULL,full_name=NULL,profile_photo=NULL,password_hash=?,is_active=0 WHERE lower(email) IN (SELECT lower(username) FROM users WHERE tenant_id=?)").bind(randomHash,member.tenant_id));
    statements.push(c.env.DB.prepare("UPDATE users SET is_active=0,full_name=NULL,username='deleted-'||replace(id,'-','')||'@deleted.invalid',password_hash=? WHERE tenant_id=?").bind(randomHash,member.tenant_id));
    statements.push(c.env.DB.prepare("UPDATE customers SET name='Deleted customer',phone='deleted-'||substr(id,1,8),email=NULL,notes=NULL WHERE tenant_id=?").bind(member.tenant_id));
    statements.push(c.env.DB.prepare("UPDATE tenant_configs SET status='deleted',status_reason='Owner requested account deletion' WHERE vendor_id=?").bind(member.tenant_id));
  } else {
    const erasedEmail="deleted-"+crypto.randomUUID().replace(/-/g,"").slice(0,16)+"@deleted.invalid";
    statements.push(c.env.DB.prepare("UPDATE user_sessions SET revoked_at=?,revoked_reason='Account deleted' WHERE user_id=? AND revoked_at IS NULL").bind(now,claims.sub));
    statements.push(c.env.DB.prepare("UPDATE users SET is_active=0,full_name=NULL,username=?,password_hash=? WHERE id=? AND tenant_id=?").bind(erasedEmail,randomHash,member.id,member.tenant_id));
    statements.push(c.env.DB.prepare("UPDATE global_users SET email=?,phone=NULL,full_name=NULL,profile_photo=NULL,password_hash=?,is_active=0 WHERE id=?").bind(erasedEmail,randomHash,claims.sub));
  }
  await c.env.DB.batch(statements);
  return c.json({success:true,business_closed:member.role==="owner"});
});

export default router;
