import { describe, expect, it } from "vitest";
import app from "../index";
const env = { DB: {} as D1Database, JWT_SECRET: "channel-owner-test-secret-at-least-32-characters", APP_ENV: "test" } as never;
describe("Cloudflare channel, brand and owner request routes", () => {
  it("requires authentication for channels and brands", async () => {
    expect((await app.request("/api/v1/channels", {}, env)).status).toBe(401);
    expect((await app.request("/api/v1/brands", {}, env)).status).toBe(401);
  });
  it("requires authentication for owner requests", async () => {
    expect((await app.request("/api/v1/owner/requests", {}, env)).status).toBe(401);
    expect((await app.request("/api/v1/owner/requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "other", message: "Please help" }) }, env)).status).toBe(401);
  });
  it("requires authentication for channel secret rotation", async () => {
    expect((await app.request("/api/v1/channels/STORE/rotate-secret", { method: "POST" }, env)).status).toBe(401);
  });
});
