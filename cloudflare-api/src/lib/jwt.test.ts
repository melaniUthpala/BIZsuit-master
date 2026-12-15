import { beforeAll, describe, expect, it } from "vitest";
import { signBizSuitToken, verifyBizSuitToken, type BizSuitTokenClaims } from "./jwt";

const SECRET = "test-secret-that-is-at-least-32-characters-long";
const NOW = 1_800_000_000;
const claims: BizSuitTokenClaims = {
  sub: "user-1",
  tenant_id: "11111111-1111-4111-8111-111111111111",
  role: "owner",
  staff_id: null,
  sid: "session-1",
  sv: 1,
  iat: NOW - 10,
  exp: NOW + 3600,
  type: "access",
  jti: "token-1",
};

beforeAll(() => {
  if (!globalThis.crypto?.subtle) throw new Error("WebCrypto is required for JWT tests");
});

describe("Worker HS256 JWT", () => {
  it("signs and verifies an access token", async () => {
    const token = await signBizSuitToken(claims, SECRET);
    await expect(verifyBizSuitToken(token, SECRET, "access", NOW)).resolves.toEqual(claims);
  });

  it("rejects a modified payload", async () => {
    const token = await signBizSuitToken(claims, SECRET);
    const [header, payload, signature] = token.split(".");
    const changed = btoa(JSON.stringify({ ...claims, role: "platform_admin" }))
      .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    await expect(verifyBizSuitToken(`${header}.${changed}.${signature}`, SECRET, "access", NOW))
      .rejects.toThrow("Invalid token signature");
  });

  it("rejects access/refresh token confusion", async () => {
    const token = await signBizSuitToken({ ...claims, type: "refresh" }, SECRET);
    await expect(verifyBizSuitToken(token, SECRET, "access", NOW)).rejects.toThrow("Invalid token type");
  });

  it("rejects expired and future-issued tokens", async () => {
    const expired = await signBizSuitToken({ ...claims, exp: NOW }, SECRET);
    await expect(verifyBizSuitToken(expired, SECRET, "access", NOW)).rejects.toThrow("Token expired");
    const future = await signBizSuitToken({ ...claims, iat: NOW + 61, exp: NOW + 3600 }, SECRET);
    await expect(verifyBizSuitToken(future, SECRET, "access", NOW)).rejects.toThrow("Token issued in the future");
  });

  it("rejects weak signing secrets and malformed tokens", async () => {
    await expect(signBizSuitToken(claims, "short")).rejects.toThrow("at least 32");
    await expect(verifyBizSuitToken("not.a.valid.token", SECRET, "access", NOW)).rejects.toThrow();
  });
});
