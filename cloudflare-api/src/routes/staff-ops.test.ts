import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "staff-ops-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare staff operations", () => {
  it("requires a verified business session for attendance, leave and payroll", async () => {
    const paths = [
      "/api/v1/staff",
      "/api/v1/attendance",
      "/api/v1/attendance/punch-in",
      "/api/v1/attendance/punch-out",
      "/api/v1/leave",
      "/api/v1/payroll",
    ];
    for (const path of paths) {
      expect((await app.request(path, {}, env)).status, path).toBe(401);
    }
  });

  it("does not allow unauthenticated attendance or payroll writes", async () => {
    const headers = { "Content-Type": "application/json" };
    expect((await app.request("/api/v1/attendance/punch-in", { method: "POST", headers, body: "{}" }, env)).status).toBe(401);
    expect((await app.request("/api/v1/payroll", { method: "POST", headers, body: "{}" }, env)).status).toBe(401);
  });
});
