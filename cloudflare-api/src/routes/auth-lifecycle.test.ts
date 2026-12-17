import { describe, expect, it } from "vitest";
import { isActivePlatformSession } from "./auth-lifecycle";

describe("platform session role revocation", () => {
  it("accepts a platform session only while the stored role matches the token", () => {
    expect(isActivePlatformSession(
      { kind: "platform", user_platform_role: "super_admin" },
      { role: "super_admin" },
    )).toBe(true);
  });

  it("rejects a token after the platform role is removed", () => {
    expect(isActivePlatformSession(
      { kind: "platform", user_platform_role: null },
      { role: "super_admin" },
    )).toBe(false);
  });

  it("rejects a token after the platform role is downgraded", () => {
    expect(isActivePlatformSession(
      { kind: "platform", user_platform_role: "support" },
      { role: "super_admin" },
    )).toBe(false);
  });

  it("rejects business sessions and missing roles", () => {
    expect(isActivePlatformSession(
      { kind: "business", user_platform_role: "super_admin" },
      { role: "super_admin" },
    )).toBe(false);
    expect(isActivePlatformSession(
      { kind: "platform", user_platform_role: "super_admin" },
      {},
    )).toBe(false);
  });
});
