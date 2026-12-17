import { describe, expect, it } from "vitest";
import app from "../index";

describe("Cloudflare table management routes", () => {
  it("requires an authenticated business session to list tables", async () => {
    const response = await app.request("/api/v1/tables", { method: "GET" }, {
      DB: {} as D1Database,
      JWT_SECRET: "table-management-test-secret-at-least-32-characters",
      APP_ENV: "test",
    } as never);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: "UNAUTHENTICATED" },
    });
  });

  it("requires an authenticated business session to create tables", async () => {
    const response = await app.request("/api/v1/tables", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ table_number: "T1" }),
    }, {
      DB: {} as D1Database,
      JWT_SECRET: "table-management-test-secret-at-least-32-characters",
      APP_ENV: "test",
    } as never);
    expect(response.status).toBe(401);
  });
});
