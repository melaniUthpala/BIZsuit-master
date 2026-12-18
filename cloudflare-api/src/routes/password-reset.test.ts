import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "password-reset-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

const json = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("password reset API validation and configuration gates", () => {
  it("rejects malformed email addresses without querying the database", async () => {
    const response = await app.request("/api/v1/auth/forgot-password", json({ email: "not-an-email" }), env);
    expect(response.status).toBe(422);
  });

  it("fails closed when the email provider is not configured", async () => {
    const response = await app.request("/api/v1/auth/forgot-password", json({ email: "owner@example.com" }), env);
    expect(response.status).toBe(503);
  });

  it("rejects malformed reset codes and weak passwords", async () => {
    const response = await app.request("/api/v1/auth/reset-password", json({
      email: "owner@example.com",
      code: "123",
      new_password: "short",
    }), env);
    expect(response.status).toBe(422);
  });

  it("fails closed when the signing secret is missing", async () => {
    const response = await app.request("/api/v1/auth/reset-password", json({
      email: "owner@example.com",
      code: "123456",
      new_password: "a-strong-password",
    }), { DB: {} as D1Database, APP_ENV: "test" } as never);
    expect(response.status).toBe(503);
  });
});
