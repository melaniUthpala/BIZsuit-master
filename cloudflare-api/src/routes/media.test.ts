import { describe, expect, it } from "vitest";
import app from "../index";
import { decodeMediaBase64, detectImageContentType, encodeMediaBase64, mediaObjectKey } from "./media";

const env = {
  DB: {} as D1Database,
  JWT_SECRET: "media-route-test-secret-at-least-32-characters",
  APP_ENV: "test",
} as never;

describe("private KV media routes", () => {
  it.each([
    ["POST", "/api/v1/media/upload"],
    ["GET", "/api/v1/media/00000000-0000-4000-8000-000000000000"],
    ["DELETE", "/api/v1/media/00000000-0000-4000-8000-000000000000"],
  ])("%s %s requires a verified business session", async (method, path) => {
    const response = await app.request(path, { method }, env);
    expect(response.status).toBe(401);
  });

  it("detects supported image types from file signatures, not MIME headers alone", () => {
    expect(detectImageContentType(new Uint8Array([0xff, 0xd8, 0xff, 0x00]), "image/jpeg")).toBe("image/jpeg");
    expect(detectImageContentType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]), "image/png")).toBe("image/png");
    expect(detectImageContentType(new Uint8Array([..."RIFFxxxxWEBPxxxx"].map((x) => x.charCodeAt(0))), "image/webp")).toBe("image/webp");
    expect(detectImageContentType(new Uint8Array([0xff, 0xd8, 0xff, 0x00]), "image/png")).toBeNull();
    expect(detectImageContentType(new Uint8Array([1, 2, 3, 4]), "image/jpeg")).toBeNull();
    expect(detectImageContentType(new Uint8Array([0xff, 0xd8, 0xff, 0x00]), "image/svg+xml")).toBeNull();
  });

  it("round-trips image bytes through base64 storage encoding", () => {\n    const source = new Uint8Array([0, 1, 2, 127, 128, 255]);\n    expect(decodeMediaBase64(encodeMediaBase64(source))).toEqual(source);\n  });\n\n  it("always namespaces media objects by tenant", () => {
    expect(mediaObjectKey("tenant-a", "object-1")).toBe("bizsuit:private-media:v1:tenant-a:object-1");
    expect(mediaObjectKey("tenant-b", "object-1")).not.toBe(mediaObjectKey("tenant-a", "object-1"));
  });
});
