import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "admin-parity-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare admin parity routes", () => {
  it.each([
    ["GET","/api/v1/access/me"],["GET","/api/v1/access/permissions"],["GET","/api/v1/roles"],
    ["POST","/api/v1/roles"],["PUT","/api/v1/roles/cashier"],["DELETE","/api/v1/roles/cashier"],
    ["GET","/api/v1/staff"],["POST","/api/v1/staff"],["PUT","/api/v1/staff/00000000-0000-4000-8000-000000000000"],
    ["GET","/api/v1/audit"],["GET","/api/v1/modules"],["PUT","/api/v1/modules"],
    ["GET","/api/v1/settings"],["PUT","/api/v1/settings"],["GET","/api/v1/media/logo.png"],
    ["PUT","/api/v1/media/logo.png"],["DELETE","/api/v1/media/logo.png"],
    ["GET","/api/v1/email/status"],["GET","/api/v1/email/templates"],["PUT","/api/v1/email/templates/welcome"],
    ["DELETE","/api/v1/email/templates/welcome"],["POST","/api/v1/email/templates/welcome/preview"],
    ["POST","/api/v1/email/templates/welcome/test"],["GET","/api/v1/email/logs"],
  ])("%s %s requires a valid business session", async (method,path) => {
    const response=await app.request(path,{method},env);
    expect(response.status).toBe(401);
  });
});
