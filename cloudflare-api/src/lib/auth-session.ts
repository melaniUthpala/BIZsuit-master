import type { BizSuitTokenClaims } from "./jwt";

export interface AuthD1Database {
  prepare(query: string): {
    bind(...values: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
    };
  };
}

export interface AuthenticatedBusinessPrincipal {
  userId: string;
  tenantId: string;
  staffId: string;
  role: string;
  sessionId: string;
  sessionVersion: number;
}

/**
 * Resolve a business principal against authoritative D1 rows on every request.
 * A valid JWT alone is never sufficient. Fails closed when D1 is unavailable.
 */
export async function authenticateBusinessSession(
  db: AuthD1Database,
  claims: BizSuitTokenClaims,
): Promise<AuthenticatedBusinessPrincipal> {
  if (claims.type !== "access") throw new Error("Access token required");
  if (!claims.tenant_id || !claims.staff_id) throw new Error("Business membership required");

  const sql = `
    SELECT
      s.id AS session_id,
      s.user_id AS user_id,
      s.tenant_id AS tenant_id,
      s.staff_id AS staff_id,
      s.kind AS session_kind,
      s.revoked_at AS revoked_at,
      gu.is_active AS global_user_active,
      tc.status AS tenant_status,
      tc.session_version AS session_version,
      u.role AS membership_role,
      u.is_active AS membership_active
    FROM user_sessions s
    INNER JOIN global_users gu ON gu.id = s.user_id
    INNER JOIN tenant_configs tc ON tc.vendor_id = s.tenant_id
    INNER JOIN users u ON u.id = s.staff_id AND u.tenant_id = s.tenant_id
    WHERE s.id = ? AND s.user_id = ? AND s.tenant_id = ? AND s.staff_id = ?
    LIMIT 1
  `;
  const row = await db.prepare(sql).bind(
    claims.sid,
    claims.sub,
    claims.tenant_id,
    claims.staff_id,
  ).first<{
    session_id: string;
    user_id: string;
    tenant_id: string;
    staff_id: string;
    session_kind: string;
    revoked_at: string | null;
    global_user_active: number;
    tenant_status: string;
    session_version: number;
    membership_role: string;
    membership_active: number;
  }>();

  if (!row) throw new Error("Session or business membership not found");
  if (row.session_kind !== "business" || row.revoked_at !== null) {
    throw new Error("Session revoked or wrong session type");
  }
  if (row.global_user_active !== 1 || row.membership_active !== 1) {
    throw new Error("Account or business membership inactive");
  }
  if (row.tenant_status !== "active") throw new Error("Business unavailable");
  if (!Number.isSafeInteger(row.session_version) || row.session_version !== claims.sv) {
    throw new Error("Session version changed");
  }
  if (row.membership_role !== claims.role) throw new Error("Membership role changed");

  return {
    userId: row.user_id,
    tenantId: row.tenant_id,
    staffId: row.staff_id,
    role: row.membership_role,
    sessionId: row.session_id,
    sessionVersion: row.session_version,
  };
}


export interface AuthD1WriteDatabase {
  prepare(query: string): {
    bind(...values: unknown[]): {
      run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
    };
  };
}

/** Revoke one device session only when it belongs to the authenticated global user. */
export async function revokeOwnedSession(
  db: AuthD1WriteDatabase,
  sessionId: string,
  userId: string,
  reason: string,
  nowIso = new Date().toISOString(),
): Promise<boolean> {
  if (!sessionId || !userId) throw new Error("Session and user identifiers are required");
  const result = await db.prepare(`
    UPDATE user_sessions
    SET revoked_at = ?, revoked_reason = ?
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
  `).bind(nowIso, reason.slice(0, 120), sessionId, userId).run();
  if (!result.success) throw new Error("Could not revoke session");
  return (result.meta?.changes ?? 0) > 0;
}
