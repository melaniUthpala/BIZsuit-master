/**
 * Minimal HS256 JWT support for Cloudflare Workers WebCrypto.
 *
 * This module deliberately supports only HS256. It does not implement password
 * verification, session lookup, membership checks, or authorization; protected
 * routes must still validate those authoritative records in D1.
 */
export type BizSuitTokenType = "access" | "refresh";

export interface BizSuitTokenClaims {
  sub: string;
  tenant_id: string | null;
  role: string;
  staff_id: string | null;
  sid: string;
  sv: number;
  iat: number;
  exp: number;
  type: BizSuitTokenType;
  jti: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!BASE64URL.test(value)) throw new Error("Malformed token encoding");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const output = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    output[index] = binary.charCodeAt(index);
  }
  return output;
}

function isClaims(value: unknown): value is BizSuitTokenClaims {
  if (!value || typeof value !== "object") return false;
  const claims = value as Record<string, unknown>;
  return (
    typeof claims.sub === "string" && claims.sub.length > 0 &&
    (typeof claims.tenant_id === "string" || claims.tenant_id === null) &&
    typeof claims.role === "string" && claims.role.length > 0 &&
    (typeof claims.staff_id === "string" || claims.staff_id === null) &&
    typeof claims.sid === "string" && claims.sid.length > 0 &&
    Number.isSafeInteger(claims.sv) && (claims.sv as number) >= 0 &&
    Number.isSafeInteger(claims.iat) && Number.isSafeInteger(claims.exp) &&
    (claims.iat as number) >= 0 && (claims.exp as number) > (claims.iat as number) &&
    (claims.type === "access" || claims.type === "refresh") &&
    typeof claims.jti === "string" && claims.jti.length > 0
  );
}

async function signingKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("JWT secret must be at least 32 characters");
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );
}

export async function signBizSuitToken(
  claims: BizSuitTokenClaims,
  secret: string,
): Promise<string> {
  if (!isClaims(claims)) throw new Error("Invalid token claims");
  const header = encodeBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = encodeBase64Url(encoder.encode(JSON.stringify(claims)));
  const input = `${header}.${payload}`;
  const key = await signingKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(input));
  return `${input}.${encodeBase64Url(new Uint8Array(signature))}`;
}

export async function verifyBizSuitToken(
  token: string,
  secret: string,
  expectedType: BizSuitTokenType,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<BizSuitTokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid token");
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(decoder.decode(decodeBase64Url(encodedHeader)));
    payload = JSON.parse(decoder.decode(decodeBase64Url(encodedPayload)));
  } catch {
    throw new Error("Invalid token");
  }
  if (
    !header || typeof header !== "object" ||
    (header as Record<string, unknown>).alg !== "HS256" ||
    (header as Record<string, unknown>).typ !== "JWT" ||
    !isClaims(payload)
  ) {
    throw new Error("Invalid token");
  }
  const key = await signingKey(secret, ["verify"]);
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      "HMAC",
      key,
      decodeBase64Url(encodedSignature),
      encoder.encode(`${encodedHeader}.${encodedPayload}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new Error("Invalid token signature");
  if (payload.type !== expectedType) throw new Error("Invalid token type");
  if (payload.exp <= nowSeconds) throw new Error("Token expired");
  if (payload.iat > nowSeconds + 60) throw new Error("Token issued in the future");
  return payload;
}


/**
 * Create a compatible pair using the source service's documented default
 * lifetimes. Persist the session and refresh-token identifier in D1 before
 * returning these tokens from a login/refresh route.
 */
export async function issueBizSuitTokenPair(
  identity: Omit<BizSuitTokenClaims, "iat" | "exp" | "type" | "jti">,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ accessToken: string; refreshToken: string }> {
  const accessToken = await signBizSuitToken(
    {
      ...identity,
      iat: nowSeconds,
      exp: nowSeconds + 12 * 60 * 60,
      type: "access",
      jti: crypto.randomUUID(),
    },
    secret,
  );
  const refreshToken = await signBizSuitToken(
    {
      ...identity,
      iat: nowSeconds,
      exp: nowSeconds + 30 * 24 * 60 * 60,
      type: "refresh",
      jti: crypto.randomUUID(),
    },
    secret,
  );
  return { accessToken, refreshToken };
}
