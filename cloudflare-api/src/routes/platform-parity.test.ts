import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "platform-parity-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare platform parity routes", () => {
  it.each([
    ["GET","/api/v1/platform/me"],
    ["GET","/api/v1/platform/overview"],
    ["GET","/api/v1/platform/businesses"],
    ["POST","/api/v1/platform/businesses"],
    ["GET","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000"],
    ["PUT","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/reset-owner-password"],
    ["GET","/api/v1/platform/plans"],
    ["POST","/api/v1/platform/plans"],
    ["PUT","/api/v1/platform/plans/basic"],
    ["GET","/api/v1/platform/subscription-requests"],
    ["POST","/api/v1/platform/subscription-requests/00000000-0000-4000-8000-000000000000/approve"],
    ["POST","/api/v1/platform/subscription-requests/00000000-0000-4000-8000-000000000000/reject"],
    ["POST","/api/v1/platform/subscription-requests/00000000-0000-4000-8000-000000000000/review"],
    ["GET","/api/v1/platform/owner-requests"],
    ["POST","/api/v1/platform/owner-requests/00000000-0000-4000-8000-000000000000/resolve"],
    ["GET","/api/v1/platform/subscription-offers"],
    ["POST","/api/v1/platform/subscription-offers"],
    ["PUT","/api/v1/platform/subscription-offers/00000000-0000-4000-8000-000000000000"],
    ["GET","/api/v1/platform/audit"],
    ["GET","/api/v1/platform/settings"],
    ["PUT","/api/v1/platform/settings"],
    ["GET","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/orders"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/orders/archive"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/orders/unarchive"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/orders/delete"],
    ["GET","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/sessions"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/sign-out"],
    ["POST","/api/v1/platform/sessions/00000000-0000-4000-8000-000000000000/revoke"],
    ["GET","/api/v1/platform/tax/presets"],
    ["POST","/api/v1/platform/tax/presets"],
    ["POST","/api/v1/platform/tax/presets/FOOD/rates"],
    ["GET","/api/v1/platform/jobs"],
    ["POST","/api/v1/platform/jobs/subscription-check"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/quote"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/subscriptions"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/demo"],
    ["POST","/api/v1/platform/businesses/00000000-0000-4000-8000-000000000000/development"],
  ])("%s %s requires platform authentication", async (method,path) => {
    const response=await app.request(path,{method},env);
    expect(response.status).toBe(401);
  });
});
