import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import publicRoutes from "./public";

function makeApp() {
  const calls: string[] = [];
  const DB = {
    prepare(sql: string) {
      calls.push(sql);
      return { bind() { return {
        async first() { return null; },
        async all() { return { success: true, results: [] }; },
        async run() { return { success: true, meta: { changes: 0 } }; },
      }; } };
    },
    async batch() { return []; },
  } as unknown as D1Database;
  const app = new Hono();
  app.route("/api/v1", publicRoutes);
  return { app, env: { DB } as never, calls };
}

const tenant = "11111111-1111-4111-8111-111111111111";
const order = "22222222-2222-4222-8222-222222222222";
const product = "33333333-3333-4333-8333-333333333333";
const valid = {
  id: order, source: "ONLINE", order_type: "TAKEAWAY", table_id: null,
  customer_name: "Test Customer", customer_phone: "+94771234567",
  items: [{ product_id: product, quantity: 1 }],
};

describe("public order submission validation", () => {
  it("rejects malformed tenant and order IDs before database access", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/public/not-a-uuid/orders", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(valid),
    }, env);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("requires a client-generated UUID for retry-safe public orders", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request(`/api/v1/public/${tenant}/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...valid, id: "invalid" }),
    }, env);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("requires QR orders to include a table and dine-in type", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request(`/api/v1/public/${tenant}/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...valid, source: "QR", order_type: "DINE_IN" }),
    }, env);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("requires a delivery address for delivery orders", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request(`/api/v1/public/${tenant}/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...valid, order_type: "DELIVERY" }),
    }, env);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("rejects online UPI claims because online checkout only supports counter payment", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request(`/api/v1/public/${tenant}/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...valid, payment: "upi" }),
    }, env);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
