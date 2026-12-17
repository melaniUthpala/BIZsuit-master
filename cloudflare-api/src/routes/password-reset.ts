import { Hono } from "hono";
import { hashPassword } from "../lib/password-hash";

type Env = {
  Bindings: {
    DB: D1Database;
    JWT_SECRET: string;
    RESEND_API_KEY?: string;
    EMAIL_FROM?: string;
  };
};

const router = new Hono<Env>();
const OTP_TTL_SECONDS = 600;
const GENERIC_MESSAGE = "If an active account exists for this email, a reset code has been sent.";
const INVALID_CODE = "The reset code is invalid or has expired. Request a new code.";

function normalizedEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 5 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

async function hmac(secret: string, value: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function rateLimit(db: D1Database, secret: string, scope: string, email: string, maxHits: number): Promise<boolean> {
  const key = base64url(await hmac(secret, `${scope}:${email}`));
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % 900);
  const row = await db.prepare(`
    INSERT INTO auth_rate_limits (bucket_key, window_started_at, hit_count)
    VALUES (?, ?, 1)
    ON CONFLICT(bucket_key) DO UPDATE SET
      hit_count = CASE WHEN auth_rate_limits.window_started_at <= ? THEN 1 ELSE auth_rate_limits.hit_count + 1 END,
      window_started_at = CASE WHEN auth_rate_limits.window_started_at <= ? THEN excluded.window_started_at ELSE auth_rate_limits.window_started_at END
    WHERE auth_rate_limits.window_started_at <= ? OR auth_rate_limits.hit_count < ?
    RETURNING hit_count
  `).bind(key, windowStart, now - 900, now - 900, now - 900, maxHits).first<{ hit_count: number }>();
  return row !== null;
}

async function sendResetEmail(apiKey: string, from: string, to: string, code: string): Promise<void> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [to],
      subject: "Your BIZsuit password reset code",
      text: `Your BIZsuit password reset code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
      html: `<p>Your BIZsuit password reset code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. If you did not request this, ignore this email.</p>`,
    }),
  });
  if (!response.ok) throw new Error(`Email provider returned ${response.status}`);
}

router.post("/forgot-password", async (c) => {
  const body: { email?: unknown } = await c.req.json<{ email?: unknown }>().catch((): { email?: unknown } => ({}));
  const email = normalizedEmail(body.email);
  if (!email) return c.json({ success: false, detail: "Please enter a valid email address." }, 422);
  const secret = c.env.JWT_SECRET;
  if (!secret || secret.length < 32 || !c.env.RESEND_API_KEY || !c.env.EMAIL_FROM) {
    return c.json({ success: false, detail: "Password reset is temporarily unavailable. Please contact your BIZsuit administrator." }, 503);
  }
  try {
    if (!(await rateLimit(c.env.DB, secret, "forgot", email, 4))) {
      return c.json({ success: true, message: GENERIC_MESSAGE });
    }
    const user = await c.env.DB.prepare(
      "SELECT id, email FROM global_users WHERE lower(email) = ? AND is_active = 1 LIMIT 1",
    ).bind(email).first<{ id: string; email: string }>();
    if (user) {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
      const codeHash = base64url(await hmac(secret, `password-reset:${user.id}:${code}`));
      const id = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE password_reset_tokens SET consumed_at = ?, consume_id = NULL WHERE user_id = ? AND consumed_at IS NULL")
          .bind(new Date().toISOString(), user.id),
        c.env.DB.prepare("INSERT INTO password_reset_tokens (id, user_id, email_normalized, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)")
          .bind(id, user.id, email, codeHash, expiresAt),
      ]);
      try {
        await sendResetEmail(c.env.RESEND_API_KEY, c.env.EMAIL_FROM, user.email, code);
      } catch (error) {
        await c.env.DB.prepare("UPDATE password_reset_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL")
          .bind(new Date().toISOString(), id).run();
        console.error("BIZsuit password reset email delivery failed", error instanceof Error ? error.message : "unknown");
      }
    }
    return c.json({ success: true, message: GENERIC_MESSAGE });
  } catch (error) {
    console.error("BIZsuit forgot-password request failed", error instanceof Error ? error.message : "unknown");
    return c.json({ success: false, detail: "Password reset is temporarily unavailable. Please try again later." }, 503);
  }
});

router.post("/reset-password", async (c) => {
  const body: { email?: unknown; code?: unknown; new_password?: unknown } = await c.req.json<{ email?: unknown; code?: unknown; new_password?: unknown }>().catch((): { email?: unknown; code?: unknown; new_password?: unknown } => ({}));
  const email = normalizedEmail(body.email);
  if (!email || typeof body.code !== "string" || !/^\d{6}$/.test(body.code) ||
      typeof body.new_password !== "string" || body.new_password.length < 8 || body.new_password.length > 64) {
    return c.json({ success: false, detail: "Please provide a valid email, six-digit code and a password of 8-64 characters." }, 422);
  }
  const secret = c.env.JWT_SECRET;
  if (!secret || secret.length < 32) return c.json({ success: false, detail: "Password reset is temporarily unavailable." }, 503);

  try {
    if (!(await rateLimit(c.env.DB, secret, "reset", email, 8))) {
      return c.json({ success: false, detail: INVALID_CODE }, 400);
    }
    const candidate = await c.env.DB.prepare(`
      SELECT id, user_id, code_hash FROM password_reset_tokens
      WHERE email_normalized = ? AND consumed_at IS NULL AND expires_at > ?
      ORDER BY created_at DESC LIMIT 1
    `).bind(email, new Date().toISOString()).first<{ id: string; user_id: string; code_hash: string }>();
    if (!candidate) return c.json({ success: false, detail: INVALID_CODE }, 400);

    const expected = await hmac(secret, `password-reset:${candidate.user_id}:${body.code}`);
    const actual = Uint8Array.from(atob(candidate.code_hash.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - candidate.code_hash.length % 4) % 4)), (char) => char.charCodeAt(0));
    if (actual.length !== expected.length) return c.json({ success: false, detail: INVALID_CODE }, 400);
    let mismatch = 0;
    for (let index = 0; index < expected.length; index++) mismatch |= expected[index] ^ actual[index];
    if (mismatch !== 0) return c.json({ success: false, detail: INVALID_CODE }, 400);

    const user = await c.env.DB.prepare("SELECT id FROM global_users WHERE id = ? AND lower(email) = ? AND is_active = 1")
      .bind(candidate.user_id, email).first<{ id: string }>();
    if (!user) return c.json({ success: false, detail: INVALID_CODE }, 400);

    const passwordHash = await hashPassword(body.new_password);
    const now = new Date().toISOString();
    const consumeId = crypto.randomUUID();
    const results = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE password_reset_tokens SET consumed_at = ?, consume_id = ?
        WHERE id = ? AND user_id = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?`)
        .bind(now, consumeId, candidate.id, candidate.user_id, candidate.code_hash, now),
      c.env.DB.prepare(`UPDATE global_users SET password_hash = ?
        WHERE id = ? AND is_active = 1 AND EXISTS (
          SELECT 1 FROM password_reset_tokens WHERE id = ? AND consume_id = ? AND consumed_at = ?
        )`).bind(passwordHash, candidate.user_id, candidate.id, consumeId, now),
      c.env.DB.prepare(`UPDATE users SET password_hash = ?
        WHERE lower(username) = (SELECT lower(email) FROM global_users WHERE id = ?)
        AND EXISTS (SELECT 1 FROM password_reset_tokens WHERE id = ? AND consume_id = ? AND consumed_at = ?)`)
        .bind(passwordHash, candidate.user_id, candidate.id, consumeId, now),
      c.env.DB.prepare(`UPDATE user_sessions SET revoked_at = ?, revoked_reason = 'Password reset'
        WHERE user_id = ? AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM password_reset_tokens WHERE id = ? AND consume_id = ? AND consumed_at = ?)`)
        .bind(now, candidate.user_id, candidate.id, consumeId, now),
    ]);

    if (!results[0]?.success || (results[0].meta?.changes ?? 0) !== 1 ||
        !results[1]?.success || (results[1].meta?.changes ?? 0) !== 1) {
      return c.json({ success: false, detail: INVALID_CODE }, 400);
    }
    return c.json({ success: true });
  } catch (error) {
    console.error("BIZsuit reset-password request failed", error instanceof Error ? error.message : "unknown");
    return c.json({ success: false, detail: "Password reset is temporarily unavailable. Please try again later." }, 503);
  }
});

export default router;
