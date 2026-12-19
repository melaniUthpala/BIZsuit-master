import { describe, expect, it } from "vitest";
import { classifyMenuAiError, normalizeMenuResult } from "./ai-menu";
import app from "../index";

describe("Cloudflare AI menu result normalization", () => {
  it("explains when the Cloudflare model license has not been accepted", () => {
    expect(classifyMenuAiError(new Error("Meta license must be accepted before use"))).toMatchObject({ status: 403, code: "AI_LICENSE_REQUIRED" });
  });

  it("explains when the configured model is unavailable", () => {
    expect(classifyMenuAiError(new Error("Model unavailable (410)"))).toMatchObject({ status: 503, code: "AI_MODEL_UNAVAILABLE" });
  });

  it("keeps image/model failures safe and actionable", () => {
    expect(classifyMenuAiError(new Error("opaque inference failure"))).toMatchObject({ status: 502, code: "MENU_EXTRACTION_FAILED" });
  });
  it("normalizes model output to the mobile menu-scan contract", () => {
    const result = normalizeMenuResult({ response: JSON.stringify({
      items: [
        { name: "Rice & Curry", price: 950, category: "Meals", variants: [], confidence: 1.2 },
        { name: "Tea", price: "100", category: "", variants: [{ name: "Large", price: 150 }] },
        { name: "", price: 10 },
      ],
      categories: ["Meals", "Meals"], lines: ["Rice & Curry 950"], warnings: [],
    }) });
    expect(result.items).toEqual([
      { name: "Rice & Curry", price: 950, category: "Meals", variants: [], confidence: 1 },
      { name: "Tea", price: 100, category: null, variants: [{ name: "Large", price: 150 }], confidence: 0.5 },
    ]);
    expect(result.categories).toEqual(["Meals"]);
  });

  it("recovers item names and rupee prices when the vision model returns OCR lines instead of JSON", () => {
    const result = normalizeMenuResult({ response: "Shanghai Fried Rice Rs. 1450\\nSweet & Sour Chicken 850\\nHot & Sour Soup Rs. 850" });
    expect(result.items.map((item) => [item.name, item.price])).toEqual([
      ["Shanghai Fried Rice", 1450],
      ["Sweet & Sour Chicken", 850],
      ["Hot & Sour Soup", 850],
    ]);
    expect(result.warnings).toHaveLength(1);
  });

  it("returns no fabricated items when OCR text has no trailing prices", () => {
    const result = normalizeMenuResult({ response: "Shanghai menu\\nThank you" });
    expect(result.items).toEqual([]);
  });

  it("rejects a response without an items array", () => {
    expect(() => normalizeMenuResult({ response: JSON.stringify({ categories: [] }) })).toThrow();
  });
});

describe("Cloudflare legacy AI menu upload alias", () => {
  it("requires the same authenticated business session as menu extraction", async () => {
    const env = { DB: {} as D1Database, JWT_SECRET: "ai-menu-test-secret-at-least-32-characters", APP_ENV: "test" } as never;
    expect((await app.request("/api/v1/ai/menu/extract", { method: "POST" }, env)).status).toBe(401);
    expect((await app.request("/api/v1/ai/upload-menu", { method: "POST" }, env)).status).toBe(401);
  });
});
