import { describe, expect, it, vi } from "vitest";
import { authenticateBusinessSession, revokeOwnedSession, type AuthD1Database, type AuthD1WriteDatabase } from "./auth-session";
import type { BizSuitTokenClaims } from "./jwt";

const claims: BizSuitTokenClaims = {
  sub: "user-1",
  tenant_id: "11111111-1111-4111-8111-111111111111",
  role: "owner",
  staff_id: "staff-1",
  sid: "session-1",
  sv: 2,
  iat: 100,
  exp: 9999999999,
  type: "access",
  jti: "token-1",
};
const validRow = {
  session_id: "session-1",
  user_id: "user-1",
  tenant_id: claims.tenant_id,
  staff_id: "staff-1",
  session_kind: "business",
  revoked_at: null,
  global_user_active: 1,
  tenant_status: "active",
  session_version: 2,
  membership_role: "owner",
  membership_active: 1,
};

function dbWith(row: unknown): { db: AuthD1Database; prepare: ReturnType<typeof vi.fn>; bind: ReturnType<typeof vi.fn>; first: ReturnType<typeof vi.fn> } {
  const first = vi.fn(async () => row);
  const bind = vi.fn(() => ({ first }));
  const prepare = vi.fn(() => ({ bind }));
  return { db: { prepare } as unknown as AuthD1Database, prepare, bind, first };
}

describe("D1 business session authentication", () => {
  it("returns principal only after matching session, account, tenant and membership checks", async () => {
    const mock = dbWith(validRow);
    await expect(authenticateBusinessSession(mock.db, claims)).resolves.toEqual({
      userId: "user-1", tenantId: claims.tenant_id, staffId: "staff-1",
      role: "owner", sessionId: "session-1", sessionVersion: 2,
    });
    expect(mock.bind).toHaveBeenCalledWith("session-1", "user-1", claims.tenant_id, "staff-1");
  });

  it("rejects a refresh token and a token without business membership", async () => {
    await expect(authenticateBusinessSession(dbWith(validRow).db, { ...claims, type: "refresh" }))
      .rejects.toThrow("Access token required");
    await expect(authenticateBusinessSession(dbWith(validRow).db, { ...claims, staff_id: null }))
      .rejects.toThrow("Business membership required");
  });

  it("fails closed when no exact session and membership match exists", async () => {
    await expect(authenticateBusinessSession(dbWith(null).db, claims))
      .rejects.toThrow("Session or business membership not found");
  });

  it.each([
    [{ ...validRow, revoked_at: "2026-01-01T00:00:00Z" }, "Session revoked"],
    [{ ...validRow, global_user_active: 0 }, "inactive"],
    [{ ...validRow, membership_active: 0 }, "inactive"],
    [{ ...validRow, tenant_status: "suspended" }, "Business unavailable"],
    [{ ...validRow, session_version: 3 }, "Session version changed"],
    [{ ...validRow, membership_role: "cashier" }, "Membership role changed"],
  ])("rejects invalid authoritative state", async (row, message) => {
    await expect(authenticateBusinessSession(dbWith(row).db, claims)).rejects.toThrow(message);
  });

  it("fails closed on database errors", async () => {
    const mock = dbWith(null);
    mock.first.mockRejectedValue(new Error("D1 unavailable"));
    await expect(authenticateBusinessSession(mock.db, claims)).rejects.toThrow("D1 unavailable");
  });
});


describe("owned device session revocation", () => {
  it("revokes only the requested session belonging to the user", async () => {
    const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
    const bind = vi.fn(() => ({ run }));
    const prepare = vi.fn(() => ({ bind }));
    const db = { prepare } as unknown as AuthD1WriteDatabase;
    await expect(revokeOwnedSession(db, "session-1", "user-1", "Signed out", "2026-12-16T00:00:00.000Z"))
      .resolves.toBe(true);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("WHERE id = ? AND user_id = ? AND revoked_at IS NULL"));
    expect(bind).toHaveBeenCalledWith("2026-12-16T00:00:00.000Z", "Signed out", "session-1", "user-1");
  });

  it("returns false when no owned active session was changed", async () => {
    const run = vi.fn(async () => ({ success: true, meta: { changes: 0 } }));
    const db = { prepare: () => ({ bind: () => ({ run }) }) } as unknown as AuthD1WriteDatabase;
    await expect(revokeOwnedSession(db, "other-session", "user-1", "Signed out")).resolves.toBe(false);
  });

  it("rejects database write failures", async () => {
    const run = vi.fn(async () => ({ success: false }));
    const db = { prepare: () => ({ bind: () => ({ run }) }) } as unknown as AuthD1WriteDatabase;
    await expect(revokeOwnedSession(db, "session-1", "user-1", "Signed out"))
      .rejects.toThrow("Could not revoke session");
  });
});
