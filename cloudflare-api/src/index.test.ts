import { describe, expect, it, vi } from "vitest";
import app from "./index";

function envWithDatabase(shouldFail = false) {
  const first = vi.fn(async () => {
    if (shouldFail) throw new Error("database unavailable");
    return { ok: 1 };
  });
  const DB = {
    prepare: vi.fn(() => ({ first })),
  } as unknown as D1Database;

  return {
    env: { DB, APP_NAME: "BIZsuit test", APP_ENV: "test" } as never,
    first,
  };
}

describe("Cloudflare API scaffold", () => {
  it("reports healthy when D1 responds", async () => {
    const { env, first } = envWithDatabase();
    const response = await app.request("/health", {}, env);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      status: "ok",
      service: "bizsuit",
      database: "ok",
      runtime: "cloudflare-workers",
    });
    expect(first).toHaveBeenCalledOnce();
  });

  it("reports degraded when D1 is unavailable", async () => {
    const { env } = envWithDatabase(true);
    const response = await app.request("/health", {}, env);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({ status: "degraded", database: "error" });
  });

  it("keeps public menu validation routes accessible without business authentication", async () => {
    const { env } = envWithDatabase();
    const response = await app.request("/api/v1/public/not-a-uuid/menu", {}, env);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Invalid business or sales channel" },
    });
  });

  it("returns a structured 404 and trace id", async () => {
    const { env } = envWithDatabase();
    const response = await app.request("/missing", {}, env);
    const body = (await response.json()) as { error: { trace_id: string } };

    expect(response.status).toBe(404);
    expect(body).toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
    expect(response.headers.get("X-Trace-ID")).toBeTruthy();
    expect(body.error.trace_id).toBe(response.headers.get("X-Trace-ID"));
  });

  it("preserves a valid caller trace id", async () => {
    const { env } = envWithDatabase();
    const response = await app.request(
      "/",
      { headers: { "X-Trace-ID": "test-trace-123" } },
      env,
    );

    expect(response.headers.get("X-Trace-ID")).toBe("test-trace-123");
  });
});
