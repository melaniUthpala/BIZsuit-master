import { describe, expect, it } from "vitest";
import app from "../index";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "media-route-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("private R2 media routes", () => {
  it.each([
    ["POST", "/api/v1/media/upload"],
    ["GET", "/api/v1/media/00000000-0000-4000-8000-000000000000"],
    ["DELETE", "/api/v1/media/00000000-0000-4000-8000-000000000000"],
  ])("%s %s requires a verified business session", async (method, path) => {
    const response = await app.request(path, { method }, env);
    expect(response.status).toBe(401);
  });
});
