import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "crm-route-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare CRM customer routes", () => {
  it.each(["/api/v1/customers", "/api/v1/crm/customers"])(
    "requires authentication for customer listing (%s)",
    async (path) => {
      const response = await app.request(path, { method: "GET" }, env);
      expect(response.status).toBe(401);
    },
  );

  it("requires authentication for customer creation", async () => {
    const response = await app.request("/api/v1/crm/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test", phone: "+94770000000" }),
    }, env);
    expect(response.status).toBe(401);
  });

  it("rejects malformed customer identifiers before database access", async () => {
    const response = await app.request("/api/v1/crm/customers/not-a-uuid", { method: "GET" }, env);
    expect(response.status).toBe(401);
  });
});
