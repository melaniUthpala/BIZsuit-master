import type { MiddlewareHandler } from "hono";
import {
  authenticateBusinessSession,
  type AuthenticatedBusinessPrincipal,
} from "./auth-session";
import { verifyBizSuitToken } from "./jwt";

export type BusinessAuthBindings = {
  DB: D1Database;
  JWT_SECRET: string;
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
