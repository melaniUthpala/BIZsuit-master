import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessRoles, type BusinessAuthEnv } from "../lib/business-auth";

type Env = {
  Bindings: BusinessAuthEnv["Bindings"] & { CACHE: KVNamespace };
  Variables: BusinessAuthEnv["Variables"];
};
const router = new Hono<Env>();
// KV values are limited to 25 MiB. Base64 expands binary data by ~33%, so
// keep uploads at 10 MiB to leave room for JSON metadata.
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MEDIA_PREFIX = "bizsuit:private-media:v1:";

type StoredMedia = {
  tenantId: string;
  contentType: string;
  size: number;
  base64: string;
  originalName: string;
};

export const mediaObjectKey = (tenantId: string, id: string) => `${MEDIA_PREFIX}${tenantId}:${id}`;

export function detectImageContentType(bytes: Uint8Array, declaredType: string): string | null {
  const declared = declaredType.toLowerCase();
  const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp = bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  const actual = isJpeg ? "image/jpeg" : isPng ? "image/png" : isWebp ? "image/webp" : null;
  return actual && TYPES.has(declared) && declared === actual ? actual : null;
}

export function encodeMediaBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function decodeMediaBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const fail = (c: any, status: 400 | 404 | 413 | 415 | 503, code: string, message: string) =>
  c.json({ success: false, error: { code, message } }, status);
const validId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

router.post("/media/upload", requireBusinessAuth, requireBusinessRoles("owner", "manager"), async (c) => {
  let form: FormData;
  try { form = await c.req.formData(); } catch { return fail(c, 400, "INVALID_UPLOAD", "Upload a file using multipart form data."); }
  const file = form.get("file");
  if (!(file instanceof File)) return fail(c, 400, "FILE_REQUIRED", "Choose a file to upload.");
  if (file.size < 1 || file.size > MAX_BYTES) return fail(c, 413, "FILE_TOO_LARGE", "Files must be between 1 byte and 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = detectImageContentType(bytes, file.type);
  if (!contentType) return fail(c, 415, "UNSUPPORTED_MEDIA_TYPE", "Upload a valid JPEG, PNG or WEBP image.");
  const id = crypto.randomUUID();
  const tenantId = c.get("businessPrincipal").tenantId;
  const stored: StoredMedia = {
    tenantId,
    contentType,
    size: bytes.byteLength,
    base64: encodeMediaBase64(bytes),
    originalName: (file.name || "upload").replace(/[\\/\r\n]/g, "_").slice(0, 120),
  };
  try {
    await c.env.CACHE.put(mediaObjectKey(tenantId, id), JSON.stringify(stored));
  } catch {
    return fail(c, 503, "MEDIA_STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable. Please try again.");
  }
  return c.json({ id, content_type: contentType, size: file.size }, 201);
});

router.get("/media/:id", requireBusinessAuth, async (c) => {
  const id = c.req.param("id");
  if (!validId(id)) return fail(c, 404, "NOT_FOUND", "Media not found.");
  const tenantId = c.get("businessPrincipal").tenantId;
  let raw: string | null;
  try { raw = await c.env.CACHE.get(mediaObjectKey(tenantId, id)); } catch {
    return fail(c, 503, "MEDIA_STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable. Please try again.");
  }
  if (!raw) return fail(c, 404, "NOT_FOUND", "Media not found.");
  let stored: StoredMedia;
  try { stored = JSON.parse(raw) as StoredMedia; } catch { return fail(c, 404, "NOT_FOUND", "Media not found."); }
  if (stored.tenantId !== tenantId || !TYPES.has(stored.contentType) || typeof stored.base64 !== "string") {
    return fail(c, 404, "NOT_FOUND", "Media not found.");
  }
  const headers = new Headers({
    "Content-Type": stored.contentType,
    "Content-Length": String(stored.size),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    ETag: `"${id}"`,
  });
  const imageBytes = decodeMediaBase64(stored.base64);\n  return new Response(imageBytes.buffer as ArrayBuffer, { headers });
});

router.delete("/media/:id", requireBusinessAuth, requireBusinessRoles("owner", "manager"), async (c) => {
  const id = c.req.param("id");
  if (!validId(id)) return fail(c, 404, "NOT_FOUND", "Media not found.");
  const tenantId = c.get("businessPrincipal").tenantId;
  const key = mediaObjectKey(tenantId, id);
  let raw: string | null;
  try { raw = await c.env.CACHE.get(key); } catch {
    return fail(c, 503, "MEDIA_STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable. Please try again.");
  }
  if (!raw) return fail(c, 404, "NOT_FOUND", "Media not found.");
  try {
    const stored = JSON.parse(raw) as StoredMedia;
    if (stored.tenantId !== tenantId) return fail(c, 404, "NOT_FOUND", "Media not found.");
    await c.env.CACHE.delete(key);
  } catch {
    return fail(c, 503, "MEDIA_STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable. Please try again.");
  }
  return c.json({ success: true });
});

export default router;
