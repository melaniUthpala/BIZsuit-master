import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import orders from "./orders";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";

const SECRET = "orders-route-test-secret-at-least-32-characters";
const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "33333333-3333-4333-8333-333333333333";
const claims: BizSuitTokenClaims = {
  sub: "global-user-1", tenant_id: TENANT_ID, role: "owner", staff_id: "staff-1",
  sid: "session-1", sv: 1, iat: Math.floor(Date.now()/1000)-5,
  exp: Math.floor(Date.now()/1000)+3600, type: "access", jti: "orders-test-token",
};
const session = {
  session_id: "session-1", user_id: "global-user-1", tenant_id: TENANT_ID, staff_id: "staff-1",
  session_kind: "business", revoked_at: null, global_user_active: 1, tenant_status: "active",
  session_version: 1, membership_role: "owner", membership_active: 1,
};

function makeApp(role = "owner", orderExists = true, orderStatus = "pending") {
  const calls: Array<{sql:string;values:unknown[]}> = [];
  const DB = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          calls.push({sql, values});
          return {
            async first<T>() {
              if (sql.includes("FROM user_sessions s")) return {...session, membership_role: role} as T;
              if (sql.includes("SELECT id FROM locations")) return {id:"22222222-2222-4222-8222-222222222222"} as T;
              if (sql.includes("SELECT id,name,base_price,tax_rate,print_to_kitchen,is_active FROM products")) return {id:"44444444-4444-4444-8444-444444444444",name:"Test item",base_price:100,tax_rate:15,print_to_kitchen:0,is_active:1} as T;
              if (sql.includes("SELECT id,location_id,table_id,status,stock_deducted")) {
                return (orderExists ? {
                  id: ORDER_ID, location_id: "22222222-2222-4222-8222-222222222222",
                  table_id: null, status: "pending", stock_deducted: 0, customer_id: null,
                  loyalty_points_redeemed: 0, loyalty_points_earned: 0, total_amount: 0, offer_id: null,
                } : null) as T;
              }
              if (sql.includes("SELECT id,total_amount,status,location_id,table_id,customer_id,offer_id")) {
                return (orderExists ? {
                  id: ORDER_ID, total_amount: 100, status: orderStatus,
                  location_id: "22222222-2222-4222-8222-222222222222", table_id: null,
                  customer_id: null, offer_id: null, stock_deducted: 0, loyalty_points_redeemed: 0,
                } : null) as T;
              }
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
  app.route("/api/v1", orders);
  return {app, env:{DB, JWT_SECRET:SECRET} as never, calls};
}

async function headers(role = "owner") {
  const token = await signBizSuitToken({...claims, role}, SECRET);
  return {Authorization:`Bearer ${token}`, "Content-Type":"application/json"};
}

describe("order cancellation route", () => {
  it("validates cancellation IDs and reason before order reads", async () => {
    const {app,env,calls} = makeApp();
    const response = await app.request("/api/v1/orders/not-uuid/cancel", {
      method:"POST", headers:await headers(), body:JSON.stringify({reason:"test"}),
    }, env);
    expect(response.status).toBe(400);
    expect(calls.some(call => call.sql.includes("SELECT id,location_id,table_id,status"))).toBe(false);
  });

  it("requires orders.cancel permission", async () => {
    const {app,env} = makeApp("cashier");
    const response = await app.request(`/api/v1/orders/${ORDER_ID}/cancel`, {
      method:"POST", headers:await headers("cashier"), body:JSON.stringify({reason:"duplicate"}),
    }, env);
    expect(response.status).toBe(403);
  });

  it("returns not found for another tenant's order", async () => {
    const {app,env} = makeApp("owner", false);
    const response = await app.request(`/api/v1/orders/${ORDER_ID}/cancel`, {
      method:"POST", headers:await headers(), body:JSON.stringify({reason:"duplicate"}),
    }, env);
    expect(response.status).toBe(404);
  });
});

describe("online order rejection route", () => {
  it("validates order IDs and rejection reason before order reads", async () => {
    const {app,env,calls} = makeApp();
    const response = await app.request("/api/v1/orders/not-uuid/reject", {
      method:"POST", headers:await headers(), body:JSON.stringify({reason:"out of stock"}),
    }, env);
    expect(response.status).toBe(400);
    expect(calls.some(call => call.sql.includes("SELECT id,location_id,table_id,status,stock_deducted"))).toBe(false);
  });

  it("requires online-order acceptance permission", async () => {
    const {app,env} = makeApp("waiter");
    const response = await app.request(`/api/v1/orders/${ORDER_ID}/reject`, {
      method:"POST", headers:await headers("waiter"), body:JSON.stringify({reason:"out of stock"}),
    }, env);
    expect(response.status).toBe(403);
  });
});


describe("order payment state guards", () => {
  it("does not accept payments for completed bills", async () => {
    const {app,env,calls} = makeApp("owner", true, "completed");
    const response = await app.request("/api/v1/orders/" + ORDER_ID + "/payments", {
      method:"POST", headers:await headers(), body:JSON.stringify({method:"cash",amount:10}),
    }, env);
    expect(response.status).toBe(409);
    expect(calls.some(call => call.sql.includes("INSERT INTO payments"))).toBe(false);
  });

  it("requires an online order to be accepted before recording payment", async () => {
    const {app,env,calls} = makeApp("owner", true, "placed");
    const response = await app.request("/api/v1/orders/" + ORDER_ID + "/payments", {
      method:"POST", headers:await headers(), body:JSON.stringify({method:"card",amount:10}),
    }, env);
    expect(response.status).toBe(409);
    expect(calls.some(call => call.sql.includes("INSERT INTO payments"))).toBe(false);
  });
});


describe("tax-free new bill pricing policy", () => {
  it("does not charge catalog tax metadata on newly created POS bills", async () => {
    const {app,env,calls} = makeApp();
    const response = await app.request("/api/v1/orders", {
      method:"POST", headers:await headers(),
      body:JSON.stringify({location_id:"22222222-2222-4222-8222-222222222222",type:"takeaway",items:[{product_id:"44444444-4444-4444-8444-444444444444",quantity:2}]}),
    }, env);
    expect(response.status).toBe(201);
    const payload = await response.json() as {order:{subtotal:number;tax_amount:number;total_amount:number}};
    expect(payload.order).toMatchObject({subtotal:200,tax_amount:0,total_amount:200});
    const itemInsert = calls.find(call => call.sql.includes("INSERT INTO order_items"));
    expect(itemInsert).toBeDefined();
    expect(itemInsert?.values[9]).toBe(0);
    expect(itemInsert?.values[10]).toBe(0);
  });
});
