import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "offers-route-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare offer routes", () => {
  it("requires authentication to list offers", async () => {
    const response = await app.request("/api/v1/offers", { method: "GET" }, env);
    expect(response.status).toBe(401);
  });

  it("requires authentication to create offers", async () => {
    const response = await app.request("/api/v1/offers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Weekend offer", kind: "bill", benefit_type: "percent", benefit_value: 10 }),
    }, env);
    expect(response.status).toBe(401);
  });

  it("requires authentication to toggle an offer", async () => {
    const response = await app.request("/api/v1/offers/11111111-1111-4111-8111-111111111111/active", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: false }),
    }, env);
    expect(response.status).toBe(401);
  });
});
