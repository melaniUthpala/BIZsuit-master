import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { requireBusinessAuth, requireBusinessRoles, requireBusinessPermission } from "./business-auth";
import { signBizSuitToken, type BizSuitTokenClaims } from "./jwt";

const SECRET = "business-auth-test-secret-at-least-32-characters";
const claims: BizSuitTokenClaims = {
  sub: "global-user-1",
  tenant_id: "11111111-1111-4111-8111-111111111111",
  role: "owner",
  staff_id: "staff-1",
  sid: "session-1",
  sv: 4,
  iat: Math.floor(Date.now() / 1000) - 5,
  exp: Math.floor(Date.now() / 1000) + 3600,
  type: "access",
  jti: "access-1",
};

const validRow = {
  session_id: "session-1",
  user_id: "global-user-1",
  tenant_id: claims.tenant_id,
  staff_id: "staff-1",
  session_kind: "business",
  revoked_at: null,
  global_user_active: 1,
  tenant_status: "active",
  session_version: 4,
  membership_role: "owner",
  membership_active: 1,
};

function appWith(first: ReturnType<typeof vi.fn>) {
  const app = new Hono();
  app.get("/private", requireBusinessAuth, (c) =>
    c.json({ success: true, principal: c.get("businessPrincipal") }),
  );
  const DB = {
    prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })),
  } as unknown as D1Database;
  return { app, env: { DB, JWT_SECRET: SECRET } as never };
}

describe("requireBusinessAuth middleware", () => {
  it("rejects missing bearer credentials", async () => {
    const { app, env } = appWith(vi.fn());
    const response = await app.request("/private", {}, env);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: "UNAUTHENTICATED" },
    });
  });

  it("rejects malformed or expired tokens before querying D1", async () => {
    const first = vi.fn();
    const { app, env } = appWith(first);
    const response = await app.request("/private", {
      headers: { Authorization: "Bearer not.a.valid.token" },
    }, env);
    expect(response.status).toBe(401);
    expect(first).not.toHaveBeenCalled();
  });

  it("sets the principal only after authoritative D1 validation", async () => {
    const first = vi.fn(async () => validRow);
    const { app, env } = appWith(first);
    const token = await signBizSuitToken(claims, SECRET);
    const response = await app.request("/private", {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      principal: {
        userId: "global-user-1",
        tenantId: claims.tenant_id,
        staffId: "staff-1",
        role: "owner",
      },
    });
    expect(first).toHaveBeenCalledOnce();
  });

  it("rejects a revoked session", async () => {
    const first = vi.fn(async () => ({ ...validRow, revoked_at: "2026-12-16T00:00:00Z" }));
    const { app, env } = appWith(first);
    const token = await signBizSuitToken(claims, SECRET);
    const response = await app.request("/private", {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: "SESSION_INVALID" },
    });
  });

  it("fails closed with 503 when authoritative D1 is unavailable", async () => {
    const first = vi.fn(async () => { throw new Error("D1 unavailable"); });
    const { app, env } = appWith(first);
    const token = await signBizSuitToken(claims, SECRET);
    const response = await app.request("/private", {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "AUTH_UNAVAILABLE" },
    });
  });
});


describe("requireBusinessRoles middleware", () => {
  it("allows only a verified owner on owner-only routes", async () => {
    const first = vi.fn(async () => validRow);
    const { app, env } = appWith(first);
    app.get("/owner-only", requireBusinessAuth, requireBusinessRoles("owner"), (c) =>
      c.json({ success: true }),
    );
    const token = await signBizSuitToken(claims, SECRET);
    const response = await app.request("/owner-only", {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(response.status).toBe(200);
  });

  it("denies a valid but insufficient membership role", async () => {
    const first = vi.fn(async () => ({ ...validRow, membership_role: "cashier" }));
    const { app, env } = appWith(first);
    app.get("/owner-only", requireBusinessAuth, requireBusinessRoles("owner"), (c) =>
      c.json({ success: true }),
    );
    const token = await signBizSuitToken({ ...claims, role: "cashier" }, SECRET);
    const response = await app.request("/owner-only", {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
  });

  it("does not accept unknown roles even if requested by the route", async () => {
    const first = vi.fn(async () => ({ ...validRow, membership_role: "platform_admin" }));
    const { app, env } = appWith(first);
    app.get("/any-role", requireBusinessAuth, requireBusinessRoles("owner"), (c) =>
      c.json({ success: true }),
    );
    const token = await signBizSuitToken({ ...claims, role: "platform_admin" }, SECRET);
    const response = await app.request("/any-role", {
      headers: { Authorization: `Bearer ${token}` },
    }, env);
    expect(response.status).toBe(403);
  });
});


describe("requireBusinessPermission middleware", () => {
  function permissionApp(first: ReturnType<typeof vi.fn>) {
    const app = new Hono();
    app.get("/menu", requireBusinessAuth, requireBusinessPermission("menu.view"), (c) => c.json({ success: true }));
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })) } as unknown as D1Database;
    return { app, env: { DB, JWT_SECRET: SECRET } as never };
  }

  it("allows an owner without looking up a role row", async () => {
    const first = vi.fn(async () => validRow);
    const { app, env } = permissionApp(first);
    const token = await signBizSuitToken(claims, SECRET);
    const response = await app.request("/menu", { headers: { Authorization: `Bearer ${token}` } }, env);
    expect(response.status).toBe(200);
    expect(first).toHaveBeenCalledOnce();
  });

  it("allows a custom role only when its tenant role grants the permission", async () => {
    const first = vi.fn()
      .mockResolvedValueOnce({ ...validRow, membership_role: "menu_reader" })
      .mockResolvedValueOnce({ permissions: JSON.stringify(["menu.view"]) });
    const { app, env } = permissionApp(first);
    const token = await signBizSuitToken({ ...claims, role: "menu_reader" }, SECRET);
    const response = await app.request("/menu", { headers: { Authorization: `Bearer ${token}` } }, env);
    expect(response.status).toBe(200);
    expect(first).toHaveBeenCalledTimes(2);
  });

  it("denies a custom role without the requested permission", async () => {
    const first = vi.fn()
      .mockResolvedValueOnce({ ...validRow, membership_role: "menu_reader" })
      .mockResolvedValueOnce({ permissions: JSON.stringify(["reports.view"]) });
    const { app, env } = permissionApp(first);
    const token = await signBizSuitToken({ ...claims, role: "menu_reader" }, SECRET);
    const response = await app.request("/menu", { headers: { Authorization: `Bearer ${token}` } }, env);
    expect(response.status).toBe(403);
  });

  it("fails closed when the role permission lookup is unavailable", async () => {
    const first = vi.fn()
      .mockResolvedValueOnce({ ...validRow, membership_role: "menu_reader" })
      .mockRejectedValueOnce(new Error("D1 unavailable"));
    const { app, env } = permissionApp(first);
    const token = await signBizSuitToken({ ...claims, role: "menu_reader" }, SECRET);
    const response = await app.request("/menu", { headers: { Authorization: `Bearer ${token}` } }, env);
    expect(response.status).toBe(503);
  });
  it("grants inventory management to the built-in manager role", async () => {
    const first = vi.fn()
      .mockResolvedValueOnce({ ...validRow, membership_role: "manager" })
      .mockResolvedValueOnce(null);
    const app = new Hono();
    app.post("/inventory", requireBusinessAuth, requireBusinessPermission("inventory.manage"), (c) => c.json({ success: true }));
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })) } as unknown as D1Database;
    const token = await signBizSuitToken({ ...claims, role: "manager" }, SECRET);
    const response = await app.request("/inventory", { method: "POST", headers: { Authorization: `Bearer ${token}` } }, { DB, JWT_SECRET: SECRET } as never);
    expect(response.status).toBe(200);
  });

  it("does not grant inventory management to the built-in cashier role", async () => {
    const first = vi.fn()
      .mockResolvedValueOnce({ ...validRow, membership_role: "cashier" })
      .mockResolvedValueOnce(null);
    const app = new Hono();
    app.post("/inventory", requireBusinessAuth, requireBusinessPermission("inventory.manage"), (c) => c.json({ success: true }));
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })) } as unknown as D1Database;
    const token = await signBizSuitToken({ ...claims, role: "cashier" }, SECRET);
    const response = await app.request("/inventory", { method: "POST", headers: { Authorization: `Bearer ${token}` } }, { DB, JWT_SECRET: SECRET } as never);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
  });

});
