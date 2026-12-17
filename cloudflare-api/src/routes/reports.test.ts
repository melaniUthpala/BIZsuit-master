import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "reports-route-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare reports routes", () => {
  it.each([
    "/api/v1/reports/summary",
    "/api/v1/reports/items",
    "/api/v1/reports/staff",
    "/api/v1/reports/wastage",
    "/api/v1/reports/sales-by-day",
    "/api/v1/reports/top-products",
    "/api/v1/reports/low-stock",
  ])("requires authentication for %s", async (path) => {
    const response = await app.request(path, { method: "GET" }, env);
    expect(response.status).toBe(401);
  });
});
