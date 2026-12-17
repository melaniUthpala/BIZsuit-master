import type { MiddlewareHandler } from "hono";
import {
  authenticateBusinessSession,
  type AuthenticatedBusinessPrincipal,
} from "./auth-session";
import { verifyBizSuitToken } from "./jwt";

export type BusinessAuthBindings = {
  DB: D1Database;
  JWT_SECRET: string;
  TIMEZONE?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
};

export type BusinessAuthVariables = {
  businessPrincipal: AuthenticatedBusinessPrincipal;
};

export type BusinessAuthEnv = {
  Bindings: BusinessAuthBindings;
  Variables: BusinessAuthVariables;
};

/**
 * Hono middleware for protected business routes.
 *
 * Requires a signed access token AND an authoritative D1 session/membership
 * check on every request. Missing configuration or unavailable D1 fails closed.
 */
export const requireBusinessAuth: MiddlewareHandler<BusinessAuthEnv> = async (
  c,
  next,
) => {
  const authorization = c.req.header("Authorization") || "";
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(authorization);
  if (!match) {
    return c.json({
      success: false,
      error: { code: "UNAUTHENTICATED", message: "Authentication required" },
    }, 401);
  }

  const secret = c.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    return c.json({
      success: false,
      error: { code: "AUTH_UNAVAILABLE", message: "Authentication service unavailable" },
    }, 503);
  }

  let claims;
  try {
    claims = await verifyBizSuitToken(match[1], secret, "access");
  } catch {
    return c.json({
      success: false,
      error: { code: "INVALID_TOKEN", message: "Invalid or expired access token" },
    }, 401);
  }

  let principal: AuthenticatedBusinessPrincipal;
  try {
    principal = await authenticateBusinessSession(c.env.DB, claims);
  } catch (error) {
    // A missing/revoked/mismatched session is an authentication failure.
    // Infrastructure errors are surfaced as 503, never bypassed.
    const message = error instanceof Error ? error.message : "";
    const stateFailure =
      message === "Session or business membership not found" ||
      message === "Session revoked or wrong session type" ||
      message === "Account or business membership inactive" ||
      message === "Business unavailable" ||
      message === "Session version changed" ||
      message === "Membership role changed" ||
      message === "Access token required" ||
      message === "Business membership required";
    return c.json({
      success: false,
      error: stateFailure
        ? { code: "SESSION_INVALID", message: "Session is no longer valid" }
        : { code: "AUTH_UNAVAILABLE", message: "Authentication service unavailable" },
    }, stateFailure ? 401 : 503);
  }

  c.set("businessPrincipal", principal);
  await next();
};


const BUSINESS_ROLES = new Set(["owner", "manager", "cashier", "waiter", "kitchen"]);

/**
 * Restrict a protected business route to one or more verified membership roles.
 * Must be mounted after requireBusinessAuth; it never reads role data from the request.
 */
export function requireBusinessRoles(
  ...allowedRoles: Array<"owner" | "manager" | "cashier" | "waiter" | "kitchen">
): MiddlewareHandler<BusinessAuthEnv> {
  const allowed = new Set(allowedRoles);
  return async (c, next) => {
    const principal = c.get("businessPrincipal");
    if (!principal || !BUSINESS_ROLES.has(principal.role)) {
      return c.json({
        success: false,
        error: { code: "FORBIDDEN", message: "This account role is not permitted" },
      }, 403);
    }
    if (!allowed.has(principal.role as "owner" | "manager" | "cashier" | "waiter" | "kitchen")) {
      return c.json({
        success: false,
        error: { code: "FORBIDDEN", message: "You do not have permission to perform this action" },
      }, 403);
    }
    await next();
  };
}


const BUILTIN_ROLE_PERMISSIONS: Record<string, readonly string[]> = {
  owner: ["*"],
  manager: ["menu.view", "menu.manage", "inventory.view", "inventory.manage", "orders.view", "orders.manage", "orders.pay", "orders.accept_online", "payments.manage", "kot.manage", "customers.view", "customers.manage", "staff.view", "staff.self", "attendance.view", "attendance.clock", "leave.view", "leave.request", "leave.manage", "payroll.view", "payroll.manage", "reports.view", "offers.apply", "offers.manage"],
  cashier: ["menu.view", "inventory.view", "orders.view", "orders.manage", "orders.pay", "orders.accept_online", "payments.manage", "customers.view", "customers.manage", "offers.apply", "staff.self", "attendance.clock", "leave.request"],
  waiter: ["menu.view", "orders.view", "orders.manage", "customers.view", "staff.self", "attendance.clock", "leave.request"],
  kitchen: ["menu.view", "inventory.view", "orders.view", "kot.manage", "staff.self", "attendance.clock", "leave.request"],
};

/**
 * Enforce the source backend's role-permission model for a business route.
 * Custom roles are resolved from the tenant's roles row; built-in roles use
 * the same defaults as backend/app/core/catalog.py. D1 errors fail closed.
 */
export function requireBusinessPermission(
  permission: string,
): MiddlewareHandler<BusinessAuthEnv> {
  return async (c, next) => {
    const principal = c.get("businessPrincipal");
    if (!principal) {
      return c.json({ success: false, error: { code: "UNAUTHENTICATED", message: "Authentication required" } }, 401);
    }
    if (principal.role === "owner") {
      await next();
      return;
    }

    let row: { permissions: string } | null;
    try {
      row = await c.env.DB.prepare(
        "SELECT permissions FROM roles WHERE tenant_id = ? AND key = ? LIMIT 1",
      ).bind(principal.tenantId, principal.role).first<{ permissions: string }>();
    } catch {
      return c.json({ success: false, error: { code: "AUTH_UNAVAILABLE", message: "Permission service unavailable" } }, 503);
    }

    let permissions: unknown;
    if (row) {
      try {
        permissions = typeof row.permissions === "string"
          ? JSON.parse(row.permissions)
          : row.permissions;
      } catch {
        return c.json({ success: false, error: { code: "AUTH_UNAVAILABLE", message: "Permission data is invalid" } }, 503);
      }
    } else {
      permissions = BUILTIN_ROLE_PERMISSIONS[principal.role] || [];
    }

    if (!Array.isArray(permissions) || !permissions.every((item) => typeof item === "string")) {
      return c.json({ success: false, error: { code: "AUTH_UNAVAILABLE", message: "Permission data is invalid" } }, 503);
    }
    if (!permissions.includes(permission)) {
      return c.json({ success: false, error: { code: "FORBIDDEN", message: "Your role does not have permission for this action" } }, 403);
    }
    await next();
  };
}
