import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessRoles, type BusinessAuthEnv } from "../lib/business-auth";

type Env = {
  Bindings: BusinessAuthEnv["Bindings"] & { MEDIA?: R2Bucket };
  Variables: BusinessAuthEnv["Variables"];
};
const router = new Hono<Env>();
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export const mediaObjectKey = (tenantId: string, id: string) => `${tenantId}/${id}`;
export function detectImageContentType(bytes: Uint8Array, declaredType: string): string | null {
  const declared = declaredType.toLowerCase();
  const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp = bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  const actual = isJpeg ? "image/jpeg" : isPng ? "image/png" : isWebp ? "image/webp" : null;
  return actual && TYPES.has(declared) && declared === actual ? actual : null;
}
const fail = (c: any, status: 400 | 404 | 413 | 415 | 503, code: string, message: string) =>
  c.json({ success: false, error: { code, message } }, status);
const validId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

router.post("/media/upload", requireBusinessAuth, requireBusinessRoles("owner", "manager"), async (c) => {
  if (!c.env.MEDIA) return fail(c, 503, "MEDIA_NOT_CONFIGURED", "Private media storage is not configured for this environment.");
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
  const key = mediaObjectKey(tenantId, id);
  await c.env.MEDIA.put(key, bytes, {
    httpMetadata: { contentType, cacheControl: "private, no-store" },
    customMetadata: { tenantId, originalName: (file.name || "upload").replace(/[\\/\r\n]/g, "_").slice(0, 120) },
  });
  return c.json({ id, content_type: contentType, size: file.size }, 201);
});

router.get("/media/:id", requireBusinessAuth, async (c) => {
  if (!c.env.MEDIA) return fail(c, 503, "MEDIA_NOT_CONFIGURED", "Private media storage is not configured for this environment.");
  const id = c.req.param("id");
  if (!validId(id)) return fail(c, 404, "NOT_FOUND", "Media not found.");
  const tenantId = c.get("businessPrincipal").tenantId;
  const object = await c.env.MEDIA.get(mediaObjectKey(tenantId, id));
  if (!object) return fail(c, 404, "NOT_FOUND", "Media not found.");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(object.body, { headers });
});

router.delete("/media/:id", requireBusinessAuth, requireBusinessRoles("owner", "manager"), async (c) => {
  if (!c.env.MEDIA) return fail(c, 503, "MEDIA_NOT_CONFIGURED", "Private media storage is not configured for this environment.");
  const id = c.req.param("id");
  if (!validId(id)) return fail(c, 404, "NOT_FOUND", "Media not found.");
  const tenantId = c.get("businessPrincipal").tenantId;
  const key = mediaObjectKey(tenantId, id);
  const object = await c.env.MEDIA.head(key);
  if (!object) return fail(c, 404, "NOT_FOUND", "Media not found.");
  await c.env.MEDIA.delete(key);
  return c.json({ success: true });
});

export default router;
