import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password-hash";

describe("versioned Worker password hashes", () => {
  it("hashes and verifies a new password without storing plaintext", async () => {
    const password = "BizSuit-New-Password-2026";
    const hash = await hashPassword(password);
    expect(hash).toMatch(/^pbkdf2_sha256\$100000\$/);
    expect(hash).not.toContain(password);
    await expect(verifyPassword(password, hash)).resolves.toBe(true);
    await expect(verifyPassword("wrong-password", hash)).resolves.toBe(false);
  });

  it("rejects legacy bcrypt hashes instead of misinterpreting them", async () => {
    await expect(verifyPassword("old-password", "$2b$12$legacy-bcrypt-hash")).resolves.toBe(false);
  });

  it("enforces the existing reset password length contract", async () => {
    await expect(hashPassword("short")).rejects.toThrow("8-64");
    await expect(hashPassword("x".repeat(65))).rejects.toThrow("8-64");
  });
});
