import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

type AiBinding = { run(model: string, input: Record<string, unknown>): Promise<unknown> };
type Env = BusinessAuthEnv & {
  Bindings: BusinessAuthEnv["Bindings"] & { AI?: AiBinding };
  Variables: BusinessAuthEnv["Variables"] & { traceId: string };
};
const router = new Hono<Env>();
const MAX_FILES = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

type MenuItem = { name: string; price: number | null; category: string | null; variants: { name: string; price: number }[]; confidence: number };
type MenuResult = { items: MenuItem[]; categories: string[]; lines: string[]; warnings: string[] };

function jsonFromModel(value: unknown): unknown {
  const response = value && typeof value === "object"
    ? (value as Record<string, unknown>).response ?? (value as Record<string, unknown>).result
    : value;
  if (typeof response !== "string") return response;
  const cleaned = response.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
  try { return JSON.parse(cleaned); } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { /* try line-based OCR below */ }
    }
  }
  // Some vision responses contain readable OCR lines even when the model ignores
  // the JSON-only instruction. Keep those lines so they can be recovered safely.
  return cleaned;
}

export function classifyMenuAiError(error: unknown): { status: 403 | 503 | 502; code: string; message: string } {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/license|acceptable use policy|must agree|accept.{0,20}terms/i.test(message)) {
    return { status: 403, code: "AI_LICENSE_REQUIRED", message: "The BIZsuit owner must accept the Meta Llama Vision model license in the Cloudflare account before menu scanning can be used." };
  }
  if (/\b410\b|model.{0,30}(unavailable|not found|deprecated)/i.test(message)) {
    return { status: 503, code: "AI_MODEL_UNAVAILABLE", message: "The menu-reading AI model is unavailable in this Cloudflare account. Contact the BIZsuit administrator." };
  }
  return { status: 502, code: "MENU_EXTRACTION_FAILED", message: "Could not read this menu image. Try a clearer JPEG, PNG or WEBP photo." };
}

function numericPrice(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 999999) return value;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/(?:LKR|Rs\\.?)/gi, "").replace(/,/g, "").trim();
  if (!/^\\d+(?:\\.\\d{1,2})?$/.test(cleaned)) return null;
  const price = Number(cleaned);
  return Number.isFinite(price) && price >= 0 && price <= 999999 ? price : null;
}

function itemsFromOcrLines(value: string): MenuItem[] {
  return value.split(/\\r?\\n/)
    .map((line) => line.replace(/^\\s*(?:[-*•]|\\d+[.)])\\s*/, "").trim())
    .flatMap((line): MenuItem[] => {
      const match = line.match(/^(.+?)\\s+(?:(?:LKR|Rs\\.?)\\s*)?([0-9][0-9,]*(?:\\.\\d{1,2})?)\\s*$/i);
      if (!match) return [];
      const name = match[1]!.trim().replace(/[.:–—-]+$/, "").slice(0, 160);
      const price = numericPrice(match[2]);
      if (name.length < 2 || price === null) return [];
      return [{ name, price, category: null, variants: [], confidence: 0.45 }];
    }).slice(0, 500);
}

export function normalizeMenuResult(value: unknown): MenuResult {
  const parsed = jsonFromModel(value);
  if (typeof parsed === "string") {
    const items = itemsFromOcrLines(parsed);
    return { items, categories: [], lines: parsed.split(/\\r?\\n/).filter(Boolean).slice(0, 1000), warnings: items.length ? ["The AI returned OCR text instead of structured JSON; review the extracted prices before importing."] : ["The AI response did not contain readable item names and prices."] };
  }
  const data = parsed as Record<string, unknown>;
  if (!data || typeof data !== "object" || !Array.isArray(data.items)) throw new Error("AI response did not contain menu items");
  const items: MenuItem[] = data.items.slice(0, 500).flatMap((entry): MenuItem[] => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim().slice(0, 160) : "";
    if (!name) return [];
    const price = numericPrice(row.price);
    const variants = Array.isArray(row.variants) ? row.variants.slice(0, 20).flatMap((v) => {
      if (!v || typeof v !== "object") return [];
      const variant = v as Record<string, unknown>;
      return typeof variant.name === "string" && variant.name.trim() && typeof variant.price === "number" && Number.isFinite(variant.price) && variant.price >= 0
        ? [{ name: variant.name.trim().slice(0, 80), price: variant.price }] : [];
    }) : [];
    const confidence = typeof row.confidence === "number" && Number.isFinite(row.confidence) ? Math.max(0, Math.min(1, row.confidence)) : 0.5;
    return [{ name, price, category: typeof row.category === "string" && row.category.trim() ? row.category.trim().slice(0, 80) : null, variants, confidence }];
  });
  const strings = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map(x => x.slice(0, 500)).slice(0, 1000) : [];
  const categories = [...new Set([...strings(data.categories), ...items.map(x => x.category).filter((x): x is string => Boolean(x))])].slice(0, 100);
  return { items, categories, lines: strings(data.lines), warnings: strings(data.warnings) };
}

async function imageData(file: File): Promise<{ dataUrl: string; mime: string }> {
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) throw new Error("Each menu photo must be between 1 byte and 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let mime = file.type.toLowerCase();
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const webp = bytes.length > 12 && String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP";
  mime = jpeg ? "image/jpeg" : png ? "image/png" : webp ? "image/webp" : "";
  if (!mime || (file.type && !IMAGE_TYPES.has(file.type.toLowerCase()))) throw new Error("Unsupported or invalid image. Upload JPEG, PNG or WEBP.");
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return { dataUrl: `data:${mime};base64,${btoa(binary)}`, mime };
}

async function extractOne(ai: AiBinding, file: File): Promise<MenuResult> {
  const { dataUrl } = await imageData(file);
  // Cloudflare's Llama 3.2 Vision binding accepts the image as a top-level
  // data URL alongside text-only chat messages. Keep image bytes out of logs.
  const response = await ai.run(MODEL, {
    messages: [
      { role: "system", content: "You extract printed menus into structured data. Never invent a price or item. Return only valid JSON with keys items, categories, lines, warnings. Each item: name, price (number or null), category (string or null), variants (array of {name,price}), confidence (0..1). Preserve original item names, including Sinhala when visible. For multiple prices such as Half/Full, put each in variants and set price to the highest variant price. If uncertain, set price null and explain in warnings." },
      { role: "user", content: [
        { type: "text", text: "Read every menu item and visible price from the attached image. Ignore phone numbers, addresses, tax IDs and decorative text. Use numeric rupee values without currency symbols. Do not guess missing values. Return only the requested JSON object." },
        { type: "image_url", image_url: { url: dataUrl } },
      ] },
    ],
    max_tokens: 4096,
    temperature: 0,
  });
  return normalizeMenuResult(response);
}

const extractMenu = async (c: Context<Env>, legacy = false) => {
  if (!c.env.AI) return c.json({ success: false, error: { code: "AI_NOT_CONFIGURED", message: "Menu scanning is not enabled on this API environment yet." } }, 503);
  const declaredLength = Number(c.req.header("content-length") || 0);
  if (declaredLength > MAX_FILES * MAX_FILE_BYTES + 1024 * 1024) {
    return c.json({ success: false, error: { code: "UPLOAD_TOO_LARGE", message: "The total menu upload must be 50 MB or less." } }, 413);
  }
  let form: FormData;
  try { form = await c.req.formData(); } catch {
    return c.json({ success: false, error: { code: "INVALID_UPLOAD", message: "Upload menu photos as multipart form data." } }, 400);
  }
  const files = form.getAll("files").filter((v): v is File => typeof v === "object" && v !== null && "arrayBuffer" in v);
  if (files.length < 1 || files.length > MAX_FILES) {
    return c.json({ success: false, error: { code: "INVALID_FILE_COUNT", message: "Upload between 1 and 5 menu photos." } }, 400);
  }
  try {
    const results: MenuResult[] = [];
    for (const file of files) results.push(await extractOne(c.env.AI, file));
    const candidates = results.flatMap((result) => result.items);
    const seen = new Set<string>();
    const items = candidates.filter((item) => {
      const key = `${item.name.toLowerCase().replace(/[^0-9a-z]/g, "")}|${item.price === null ? "null" : item.price}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const categories = [...new Set(items.map((item) => item.category).filter((value): value is string => Boolean(value)))];
    const lines = results.flatMap((result) => result.lines);
    const warnings = results.flatMap((result, index) => result.warnings.map((warning) => results.length > 1 ? `Image ${index + 1}: ${warning}` : warning));
    if (!items.length) warnings.push("No priced menu items could be identified. Try a clearer, well-lit photo.");
    const result: Record<string, unknown> = { items, categories, lines, warnings };
    if (legacy) {
      result.message = "Menu processed successfully.";
      result.raw_ocr_text = lines.join("\n").slice(0, 500);
      result.extracted_items = items.map((item) => ({ category: item.category || "Scanned", name: item.name, price: item.price, description: "" }));
    }
    return c.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/between 1 byte|Unsupported or invalid image/i.test(message)) {
      return c.json({ success: false, error: { code: "INVALID_IMAGE", message } }, 400);
    }
    const failure = classifyMenuAiError(error);
    const rawMessage = error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message ?? "Unknown AI error")
        : String(error ?? "Unknown AI error");
    const safeMessage = rawMessage
      .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
      .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
      .slice(0, 500);
    console.error("Menu extraction failed", {
      traceId: c.get("traceId"),
      code: failure.code,
      errorName: error instanceof Error ? error.name : "NonError",
      errorMessage: safeMessage,
    });
    return c.json({ success: false, error: { code: failure.code, message: failure.message } }, failure.status);
  }
};

router.post("/ai/menu/extract", requireBusinessAuth, requireBusinessPermission("menu.manage"), (c) => extractMenu(c));
router.post("/ai/upload-menu", requireBusinessAuth, requireBusinessPermission("menu.manage"), (c) => extractMenu(c, true));

export default router;
