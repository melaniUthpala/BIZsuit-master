import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import catalog from "./catalog";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";

const SECRET = "catalog-route-test-secret-at-least-32-characters";
const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const baseClaims: BizSuitTokenClaims = {
  sub: "global-user-1",
  tenant_id: TENANT_ID,
  role: "owner",
  staff_id: "staff-1",
  sid: "session-1",
  sv: 1,
  iat: Math.floor(Date.now() / 1000) - 5,
  exp: Math.floor(Date.now() / 1000) + 3600,
  type: "access",
  jti: "catalog-test-token",
};

const sessionRow = {
  session_id: "session-1",
  user_id: "global-user-1",
  tenant_id: TENANT_ID,
  staff_id: "staff-1",
  session_kind: "business",
  revoked_at: null,
  global_user_active: 1,
  tenant_status: "active",
  session_version: 1,
  membership_role: "owner",
  membership_active: 1,
};

function makeApp(options: {
  role?: string;
  categoryRows?: Array<{ id: string; name: string; sort_order: number; is_active: number }>;
  categoryForDelete?: { id: string };
  productForDelete?: { id: string };
  productForRead?: Record<string, unknown>;
} = {}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const app = new Hono();
  app.route("/api/v1", catalog);

  const DB = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          calls.push({ sql, values });
          return {
            async first<T>() {
              if (sql.includes("FROM user_sessions s")) {
                return { ...sessionRow, membership_role: options.role ?? "owner" } as T;
              }
              if (sql.includes("FROM roles WHERE")) return null;
              if (sql.includes("FROM product_categories WHERE id = ?")) return (options.categoryForDelete ?? null) as T;
              if (sql.includes("SELECT id FROM products WHERE id = ? AND tenant_id = ?")) return (options.productForDelete ?? null) as T;
              if (sql.includes("FROM products WHERE id = ? AND tenant_id = ? LIMIT 1")) return (options.productForRead ?? options.productForDelete ?? null) as T;
              if (sql.includes("FROM products WHERE id = ? AND tenant_id = ?")) return (options.productForDelete ?? null) as T;
              if (sql.includes("SELECT COALESCE(MAX(version)")) return { version: 0 } as T;
              if (sql.includes("FROM product_categories WHERE tenant_id")) return null;
              return null;
            },
            async all<T>() {
              if (sql.includes("FROM product_variants")) return { success: true, results: [] as T[] };
              if (sql.includes("FROM product_categories")) {
                return { success: true, results: (options.categoryRows ?? []) as T[] };
              }
              return { success: true, results: [] as T[] };
            },
            async run() {
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  return { app, env: { DB, JWT_SECRET: SECRET } as never, calls };
}

async function authHeader(role = "owner") {
  const token = await signBizSuitToken({ ...baseClaims, role }, SECRET);
  return { Authorization: `Bearer ${token}` };
}

describe("catalog route authorization and tenant scoping", () => {
  it("rejects unauthenticated requests before querying tenant data", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/categories", {}, env);

    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("scopes category reads to the authenticated tenant", async () => {
    const { app, env, calls } = makeApp({
      categoryRows: [{ id: "category-1", name: "Drinks", sort_order: 0, is_active: 1 }],
    });
    const response = await app.request("/api/v1/catalog/categories", {
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { id: "category-1", name: "Drinks", sort_order: 0, is_active: true },
    ]);
    const categoryQuery = calls.find((call) => call.sql.includes("FROM product_categories"));
    expect(categoryQuery?.values).toContain(TENANT_ID);
  });

  it("allows an owner to create a category within the active tenant", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/categories", {
      method: "POST",
      headers: { ...(await authHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hot Drinks", sort_order: 2 }),
    }, env);

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      name: "Hot Drinks",
      sort_order: 2,
      is_active: true,
    });
    const insert = calls.find((call) => call.sql.includes("INSERT INTO product_categories"));
    expect(insert?.values).toContain(TENANT_ID);
  });

  it("denies a cashier permission to create catalog categories", async () => {
    const { app, env } = makeApp({ role: "cashier" });
    const response = await app.request("/api/v1/catalog/categories", {
      method: "POST",
      headers: { ...(await authHeader("cashier")), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Restricted" }),
    }, env);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("rejects invalid category input without writing to D1", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/categories", {
      method: "POST",
      headers: { ...(await authHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "   ", sort_order: -1 }),
    }, env);

    expect(response.status).toBe(400);
    expect(calls.some((call) => call.sql.includes("INSERT INTO product_categories"))).toBe(false);
  });



  it("rejects barcode generation for a product that already has a barcode", async () => {
    const productId = "33333333-3333-4333-8333-333333333333";
    const { app, env, calls } = makeApp({
      productForRead: { id: productId, barcode: "2000000000000" },
    });
    const response = await app.request(`/api/v1/catalog/products/${productId}/barcode`, {
      method: "POST", headers: await authHeader(),
    }, env);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, error: { code: "CONFLICT" } });
    expect(calls.some((call) => call.sql.includes("INSERT INTO tenant_counters"))).toBe(false);
  });

  it("rejects barcode generation for an invalid product id before database access", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/products/not-a-uuid/barcode", {
      method: "POST", headers: await authHeader(),
    }, env);

    expect(response.status).toBe(400);
    expect(calls.some((call) => call.sql.includes("FROM products"))).toBe(false);
  });


  it("rejects invalid product history IDs before database access", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/products/nope/history", { headers: await authHeader() }, env);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(1); // authentication/session lookup only
  });

  it("rejects malformed bulk import payloads without writing", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/bulk-import", {
      method: "POST",
      headers: { ...(await authHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ items: [] }),
    }, env);
    expect(response.status).toBe(400);
    expect(calls.some(call => call.sql.includes("INSERT INTO products"))).toBe(false);
  });

  it("denies a cashier access to product history", async () => {
    const { app, env } = makeApp({ role: "cashier" });
    const response = await app.request("/api/v1/catalog/products/33333333-3333-4333-8333-333333333333/history", {
      headers: await authHeader("cashier"),
    }, env);
    expect(response.status).toBe(403);
  });


  it("rejects malformed bulk product action requests before product reads", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/products/bulk", {
      method: "POST",
      headers: { ...(await authHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ product_ids: [], action: "remove" }),
    }, env);
    expect(response.status).toBe(400);
    expect(calls.some(call => call.sql.includes("FROM products WHERE tenant_id = ? AND id IN"))).toBe(false);
  });

  it("requires menu management permission for bulk product actions", async () => {
    const { app, env } = makeApp({ role: "cashier" });
    const response = await app.request("/api/v1/catalog/products/bulk", {
      method: "POST",
      headers: { ...(await authHeader("cashier")), "Content-Type": "application/json" },
      body: JSON.stringify({ product_ids: ["33333333-3333-4333-8333-333333333333"], action: "remove" }),
    }, env);
    expect(response.status).toBe(403);
  });

  it("rejects a price bulk action without a value", async () => {
    const { app, env } = makeApp();
    const response = await app.request("/api/v1/catalog/products/bulk", {
      method: "POST",
      headers: { ...(await authHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ product_ids: ["33333333-3333-4333-8333-333333333333"], action: "price_pct" }),
    }, env);
    expect(response.status).toBe(422);
  });

  it("returns a single product with its active variants inside the authenticated tenant", async () => {
    const productId = "33333333-3333-4333-8333-333333333333";
    const { app, env, calls } = makeApp({
      productForRead: {
        id: productId, name: "Coffee", description: null, base_price: 450,
        cost_price: 250, tax_rate: 0, tax_class_id: null, channel_prices: null,
        category_id: null, brand_id: null, barcode: "200001", sku: "COF-01",
        unit: "cup", is_veg: null, is_active: 1, print_to_kitchen: 0,
        track_stock: 1, low_stock_threshold: 5, sort_order: 0,
      },
    });
    const response = await app.request(`/api/v1/catalog/products/${productId}`, {
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: productId, name: "Coffee", base_price: 450, cost_price: 250,
      channel_prices: {}, is_active: true, print_to_kitchen: false,
      track_stock: true, variants: [],
    });
    const productQuery = calls.find((call) => call.sql.includes("FROM products WHERE id = ? AND tenant_id = ? LIMIT 1"));
    expect(productQuery?.values).toEqual([productId, TENANT_ID]);
  });

  it("returns not found for a product outside the authenticated tenant", async () => {
    const productId = "33333333-3333-4333-8333-333333333333";
    const { app, env, calls } = makeApp();
    const response = await app.request(`/api/v1/catalog/products/${productId}`, {
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      success: false, error: { code: "NOT_FOUND" },
    });
    expect(calls.find((call) => call.sql.includes("FROM products WHERE id = ? AND tenant_id = ? LIMIT 1"))?.values)
      .toEqual([productId, TENANT_ID]);
  });

  it("rejects an invalid product id before querying the database", async () => {
    const { app, env, calls } = makeApp();
    const response = await app.request("/api/v1/catalog/products/not-a-uuid", {
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false, error: { code: "VALIDATION_ERROR" },
    });
    expect(calls.some((call) => call.sql.includes("FROM products"))).toBe(false);
  });

  it("soft-deletes a category only inside the authenticated tenant", async () => {
    const { app, env, calls } = makeApp({ categoryForDelete: { id: "22222222-2222-4222-8222-222222222222" } });
    const response = await app.request("/api/v1/catalog/categories/22222222-2222-4222-8222-222222222222", {
      method: "DELETE",
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    const update = calls.find((call) => call.sql.includes("UPDATE product_categories SET is_active = 0"));
    expect(update?.values).toEqual(["22222222-2222-4222-8222-222222222222", TENANT_ID]);
  });

  it("soft-deletes a product and records a version for its history", async () => {
    const productId = "33333333-3333-4333-8333-333333333333";
    const { app, env, calls } = makeApp({ productForDelete: { id: productId } });
    const response = await app.request(`/api/v1/catalog/products/${productId}`, {
      method: "DELETE",
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    const update = calls.find((call) => call.sql.includes("UPDATE products SET is_active = 0"));
    expect(update?.values).toEqual([productId, TENANT_ID]);
    expect(calls.some((call) => call.sql.includes("INSERT INTO product_versions"))).toBe(true);
  });

  it("does not reveal or delete a product belonging to another tenant", async () => {
    const productId = "33333333-3333-4333-8333-333333333333";
    const { app, env, calls } = makeApp();
    const response = await app.request(`/api/v1/catalog/products/${productId}`, {
      method: "DELETE",
      headers: await authHeader(),
    }, env);

    expect(response.status).toBe(404);
    expect(calls.some((call) => call.sql.includes("UPDATE products SET is_active = 0"))).toBe(false);
    expect(calls.find((call) => call.sql.includes("SELECT id FROM products WHERE id = ?"))?.values).toEqual([productId, TENANT_ID]);
  });

});
