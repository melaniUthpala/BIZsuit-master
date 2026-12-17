import { describe, expect, it } from "vitest";
import app from "../index";

describe("Cloudflare kitchen routes", () => {
  it("requires a business session to read kitchen tickets", async () => {
    const response = await app.request("/api/v1/kitchen/tickets", { method: "GET" }, {
      DB: {} as D1Database,
      JWT_SECRET: "kitchen-route-test-secret-at-least-32-characters",
      APP_ENV: "test",
    } as never);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ success: false, error: { code: "UNAUTHENTICATED" } });
  });

  it("requires a business session to change a kitchen ticket", async () => {
    const response = await app.request("/api/v1/kitchen/tickets/11111111-1111-4111-8111-111111111111/status", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "preparing" }),
    }, {
      DB: {} as D1Database,
      JWT_SECRET: "kitchen-route-test-secret-at-least-32-characters",
      APP_ENV: "test",
    } as never);
    expect(response.status).toBe(401);
  });
});
