import { describe, expect, it } from "vitest";
import { normalizeMenuResult } from "./ai-menu";

describe("Cloudflare AI menu result normalization", () => {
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
      { name: "Tea", price: null, category: null, variants: [{ name: "Large", price: 150 }], confidence: 0.5 },
    ]);
    expect(result.categories).toEqual(["Meals"]);
  });

  it("rejects malformed model JSON instead of returning invented menu data", () => {
    expect(() => normalizeMenuResult({ response: "not json" })).toThrow();
  });

  it("rejects a response without an items array", () => {
    expect(() => normalizeMenuResult({ response: JSON.stringify({ categories: [] }) })).toThrow();
  });
});
