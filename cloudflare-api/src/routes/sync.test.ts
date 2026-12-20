import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import sync from "./sync";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";

const SECRET = "offline-sync-route-test-secret-at-least-32-characters";
const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const claims: BizSuitTokenClaims = {
  sub: "global-user-1", tenant_id: TENANT_ID, role: "owner", staff_id: "staff-1",
  sid: "session-1", sv: 1, iat: Math.floor(Date.now()/1000)-5,
  exp: Math.floor(Date.now()/1000)+3600, type: "access", jti: "offline-sync-test-token",
};
const session = {
  session_id: "session-1", user_id: "global-user-1", tenant_id: TENANT_ID, staff_id: "staff-1",
  session_kind: "business", revoked_at: null, global_user_active: 1, tenant_status: "active",
  session_version: 1, membership_role: "owner", membership_active: 1,
};

function makeApp(role = "owner", rolePermissions?: string[]) {
  const calls: Array<{sql:string;values:unknown[]}> = [];
  const DB = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          calls.push({sql, values});
          return {
            async first<T>() {
              if (sql.includes("FROM user_sessions s")) return {...session, membership_role: role} as T;
              if (sql.includes("FROM roles WHERE") && rolePermissions) return {permissions: JSON.stringify(rolePermissions)} as T;
              return null;
            },
            async all<T>() { return {success:true, results: [] as T[]}; },
            async run() { return {success:true, meta:{changes:1}}; },
          };
        },
      };
    },
    async batch(statements: unknown[]) {
      return statements.map(() => ({success:true, meta:{changes:1}}));
    },
  } as unknown as D1Database;
  const app = new Hono();
  app.route("/api/v1", sync);
  return {app, env:{DB, JWT_SECRET:SECRET} as never, calls};
}

async function headers(role = "owner") {
  const token = await signBizSuitToken({...claims, role}, SECRET);
  return {Authorization:`Bearer ${token}`, "Content-Type":"application/json"};
}

describe("offline sync push validation and permissions", () => {
  it("rejects a non-array orders payload", async () => {
    const {app,env} = makeApp();
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers(), body:JSON.stringify({orders:"not-an-array"}),
    }, env);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({success:false,error:{code:"VALIDATION_ERROR"}});
  });

  it("rejects batches larger than 200 orders", async () => {
    const {app,env} = makeApp();
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers(), body:JSON.stringify({orders:Array.from({length:201},(_,i)=>({id:String(i)}))}),
    }, env);
    expect(response.status).toBe(400);
  });

  it("returns a per-order validation result for an invalid client UUID", async () => {
    const {app,env} = makeApp();
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers(), body:JSON.stringify({orders:[{id:"not-a-uuid"}]}),
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      results:[{id:null,status:"error",code:400}],
      synced:0,total:1,
    });
  });

  it("allows an owner whose persisted role grants orders.create to sync offline bills", async () => {
    const {app,env} = makeApp("owner", ["orders.create", "orders.view", "payments.manage"]);
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers("owner"), body:JSON.stringify({orders:[]}),
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({results:[],synced:0,total:0});
  });

  it("does not let a legacy owner role row remove payment permission for offline bills", async () => {
    const {app,env} = makeApp("owner", ["orders.create"]);
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers("owner"),
      body:JSON.stringify({orders:[{
        id:"22222222-2222-4222-8222-222222222229",order_type:"TAKEAWAY",channel:"POS",
        items:[{product_id:"33333333-3333-4333-8333-333333333333",quantity:1}],
        payments:[{method:"CASH",amount:100}],
      }]}),
    }, env);
    expect(response.status).toBe(200);
    // With owner wildcard access, processing reaches the unavailable test channel row;
    // it must not be rejected at the payment-permission check (403).
    expect(await response.json()).toMatchObject({results:[{status:"error",code:400,error:"Sales channel is unavailable"}]});
  });

  it("requires orders.create permission", async () => {
    const {app,env} = makeApp("kitchen");
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers("kitchen"), body:JSON.stringify({orders:[]}),
    }, env);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({success:false,error:{code:"FORBIDDEN"}});
  });

  it("rejects offline delivery orders without customer name, phone and address", async () => {
    const {app,env} = makeApp();
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers(),
      body:JSON.stringify({orders:[{
        id:"22222222-2222-4222-8222-222222222225",
        order_type:"DELIVERY", channel:"POS",
        items:[{product_id:"33333333-3333-4333-8333-333333333333",quantity:1}],
        payments:[],
      }]}),
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      results:[{status:"error",code:400,error:"Add the customer name and phone for delivery"}],
      synced:0,total:1,
    });
  });

  it("requires discount permission for offline manual discounts and loyalty redemption", async () => {
    const {app,env} = makeApp("cashier");
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers("cashier"),
      body:JSON.stringify({orders:[{
        id:"22222222-2222-4222-8222-222222222223",order_type:"TAKEAWAY",
        items:[{product_id:"33333333-3333-4333-8333-333333333333",quantity:1}],
        redeem_points:1,
      }]}),
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({results:[{status:403}]});
  });

  it("requires offer permission when an offline order explicitly selects an offer", async () => {
    const {app,env} = makeApp("cashier");
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers("cashier"),
      body:JSON.stringify({orders:[{
        id:"22222222-2222-4222-8222-222222222224",order_type:"TAKEAWAY",
        items:[{product_id:"33333333-3333-4333-8333-333333333333",quantity:1}],
        offer_id:"44444444-4444-4444-8444-444444444444",
      }]}),
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({results:[{status:"error",code:403}]});
  });

  it("rejects fractional loyalty point redemption amounts", async () => {
    const {app,env} = makeApp();
    const response = await app.request("/api/v1/sync/push", {
      method:"POST", headers:await headers(),
      body:JSON.stringify({orders:[{
        id:"22222222-2222-4222-8222-222222222222",order_type:"TAKEAWAY",
        items:[{product_id:"33333333-3333-4333-8333-333333333333",quantity:1}],
        redeem_points:1.5,
      }]}),
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      results:[{status:"error",code:400}],
      synced:0,total:1,
    });
  });

});

describe("offline sync pull validation", () => {
  it("rejects an invalid since timestamp before querying snapshot data", async () => {
    const {app,env,calls} = makeApp();
    const response = await app.request("/api/v1/sync/pull", {
      method:"POST", headers:await headers(), body:JSON.stringify({since:"not-a-date"}),
    }, env);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({success:false,error:{code:"VALIDATION_ERROR"}});
    expect(calls.some(call => call.sql.includes("FROM business_settings"))).toBe(false);
  });
});
