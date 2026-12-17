import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "subscription-route-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("Cloudflare business subscription routes", () => {
  it.each(["/api/v1/subscription", "/api/v1/subscription/quote", "/api/v1/subscription/requests"])(
    "requires a verified business session (%s)",
    async (path) => {
      const response = await app.request(path, {
        method: path.endsWith("/quote") || path.endsWith("/requests") ? "POST" : "GET",
        headers: { "Content-Type": "application/json" },
        body: path.endsWith("/quote") || path.endsWith("/requests") ? "{}" : undefined,
      }, env);
      expect(response.status).toBe(401);
    },
  );
});
