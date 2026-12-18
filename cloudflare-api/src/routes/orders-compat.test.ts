import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import compat, { serializeOrderItem, validateDeliveryInput } from "./orders-compat";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";

const SECRET = "orders-compat-test-secret-at-least-32-characters";
const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const claims: BizSuitTokenClaims = {
  sub: "global-user-1", tenant_id: TENANT_ID, role: "owner", staff_id: "staff-1",
  sid: "session-1", sv: 1, iat: Math.floor(Date.now()/1000)-5,
  exp: Math.floor(Date.now()/1000)+3600, type: "access", jti: "orders-compat-test-token",
};
const session = {
  session_id: "session-1", user_id: "global-user-1", tenant_id: TENANT_ID, staff_id: "staff-1",
  session_kind: "business", revoked_at: null, global_user_active: 1, tenant_status: "active",
  session_version: 1, membership_role: "owner", membership_active: 1,
};

function makeApp() {
  const DB = {
    prepare(sql: string) {
      return {
        bind(..._values: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes("FROM user_sessions s")) return session as T;
              return null;
            },
            async all<T>() { return { success: true, results: [] as T[] }; },
            async run() { return { success: true, meta: { changes: 1 } }; },
          };
        },
      };
    },
    async batch(statements: unknown[]) { return statements.map(() => ({ success: true, meta: { changes: 1 } })); },
  } as unknown as D1Database;
  const app = new Hono();
  app.route("/api/v1", compat);
  return { app, env: { DB, JWT_SECRET: SECRET } as never };
}

async function authHeaders() {
  return { Authorization: `Bearer ${await signBizSuitToken(claims, SECRET)}`, "Content-Type": "application/json" };
}

describe("frontend-compatible order routes", () => {
  it("requires valid customer details for counter-entered delivery orders", () => {
    expect(validateDeliveryInput({ order_type: "DELIVERY" })).toBe("Add the customer name and phone for delivery");
    expect(validateDeliveryInput({ order_type: "DELIVERY", customer_name: "Sam", customer_phone: "123", delivery_address: "Horana" })).toBe("Enter a valid delivery customer phone number");
    expect(validateDeliveryInput({ order_type: "DELIVERY", customer_name: "Sam", customer_phone: "+94771234567" })).toBe("Add the delivery address");
    expect(validateDeliveryInput({ order_type: "DELIVERY", customer_name: "Sam", customer_phone: "+94771234567", delivery_address: "Horana" })).toBeNull();
    expect(validateDeliveryInput({ order_type: "DELIVERY", channel: "SWIGGY" })).toBeNull();
  });

  it("serializes the stored item subtotal as the mobile line total", () => {
    expect(serializeOrderItem({ id: "line-1", quantity: 1, unit_price: 1519, subtotal: 1519 })).toMatchObject({ line_total: 1519 });
    expect(serializeOrderItem({ id: "line-2", quantity: 2, unit_price: 100, subtotal: 200 })).toMatchObject({ line_total: 200 });
    expect(serializeOrderItem({ id: "line-3", subtotal: 0 })).toMatchObject({ line_total: 0 });
  });
  it("rejects unauthenticated item additions", async () => {
    const { app, env } = makeApp();
    const response = await app.request("/api/v1/orders/33333333-3333-4333-8333-333333333333/items", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: [] }),
    }, env);
    expect(response.status).toBe(401);
  });

  it("validates order and item identifiers before touching business data", async () => {
    const { app, env } = makeApp();
    const headers = await authHeaders();
    const add = await app.request("/api/v1/orders/not-a-uuid/items", {
      method: "POST", headers, body: JSON.stringify({ items: [{ product_id: "bad", quantity: 1 }] }),
    }, env);
    const remove = await app.request("/api/v1/orders/not-a-uuid/items/not-a-uuid", {
      method: "DELETE", headers,
    }, env);
    const pay = await app.request("/api/v1/orders/not-a-uuid/pay", {
      method: "POST", headers, body: JSON.stringify({ payments: [{ method: "CASH", amount: 10 }] }),
    }, env);
    expect(add.status).toBe(400);
    expect(remove.status).toBe(400);
    expect(pay.status).toBe(400);
  });

  it("rejects an empty multi-payment request", async () => {
    const { app, env } = makeApp();
    const response = await app.request("/api/v1/orders/33333333-3333-4333-8333-333333333333/pay", {
      method: "POST", headers: await authHeaders(), body: JSON.stringify({ payments: [] }),
    }, env);
    expect(response.status).toBe(400);
  });
});
