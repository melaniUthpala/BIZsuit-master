import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "owner-watch-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare owner watch routes", () => {
  it("requires a verified business session for the owner watch report", async () => {
    expect((await app.request("/api/v1/owner/watch", {}, env)).status).toBe(401);
    expect((await app.request("/api/v1/owner/watch/events", {}, env)).status).toBe(401);
  });

  it("does not expose owner watch data through unauthenticated filter requests", async () => {
    const response = await app.request(
      "/api/v1/owner/watch?date_from=2026-12-01T00:00:00Z&date_to=2026-12-17T00:00:00Z&limit=100",
      {},
      env,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: "UNAUTHENTICATED" },
    });
  });
});
