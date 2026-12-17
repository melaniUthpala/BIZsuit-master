import { describe, expect, it } from "vitest";
import app from "../index";

const env = { DB: {} as D1Database, JWT_SECRET: "tax-route-test-secret-at-least-32-characters", APP_ENV: "test" } as never;

describe("Cloudflare tax routes", () => {
  it("requires authentication for tax overview", async () => {
    const response = await app.request("/api/v1/taxes", { method: "GET" }, env);
    expect(response.status).toBe(401);
  });
  it("requires authentication for tax presets", async () => {
    const response = await app.request("/api/v1/taxes/presets", { method: "GET" }, env);
    expect(response.status).toBe(401);
  });
  it("requires authentication for tax class creation", async () => {
    const response = await app.request("/api/v1/taxes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Standard", rate: 5 }) }, env);
    expect(response.status).toBe(401);
  });
  it("requires authentication for rate scheduling and bulk assignment", async () => {
    const rate = await app.request("/api/v1/taxes/11111111-1111-4111-8111-111111111111/rates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rate: 8, effective_from: "2030-01-01T00:00:00Z" }) }, env);
    const assign = await app.request("/api/v1/taxes/assign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tax_class_id: null, all_products: true }) }, env);
    expect(rate.status).toBe(401);
    expect(assign.status).toBe(401);
  });
});
