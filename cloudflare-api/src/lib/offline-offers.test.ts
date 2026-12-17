import { describe, expect, it } from "vitest";
import { evaluateOfflineOffer } from "./offline-offers";

const now = new Date("2026-12-17T13:30:00.000Z");
const context = {
  lines: [
    { productId: "product-a", categoryId: "category-a", quantity: 2, amount: 200 },
    { productId: "product-b", categoryId: "category-b", quantity: 1, amount: 100 },
  ],
  channel: "POS", orderType: "TAKEAWAY", customerId: "customer-a",
  visits: 4, redemptions: 0, code: null, now, timezone: "Asia/Colombo",
};

describe("offline offer eligibility", () => {
  it("calculates a percentage discount on selected products only", () => {
    const result = evaluateOfflineOffer({
      is_active: 1, kind: "items", benefit_type: "percent", benefit_value: 10,
      product_ids: JSON.stringify(["product-a"]), category_ids: null,
    }, context);
    expect(result).toMatchObject({ eligible: true, discount: 20, freeProductId: null });
  });

  it("enforces coupon codes for automatic offers", () => {
    const offer = { is_active: 1, kind: "bill", benefit_type: "flat", benefit_value: 25, code: "SAVE25" };
    expect(evaluateOfflineOffer(offer, { ...context, requireCode: true }).reason).toBe("Needs the offer code");
    expect(evaluateOfflineOffer(offer, { ...context, code: "save25", requireCode: true })).toMatchObject({ eligible: true, discount: 25 });
  });

  it("enforces channel, order type, visit and minimum-bill restrictions", () => {
    const offer = {
      is_active: 1, kind: "loyalty", benefit_type: "flat", benefit_value: 50,
      channels: '["ONLINE"]', order_types: '["DINE_IN"]', min_visits: 5, min_order_amount: 500,
    };
    expect(evaluateOfflineOffer(offer, context).reason).toBe("Not valid on this channel");
    expect(evaluateOfflineOffer(offer, { ...context, channel: "ONLINE" }).reason).toBe("Not valid for this order type");
    expect(evaluateOfflineOffer(offer, { ...context, channel: "ONLINE", orderType: "DINE_IN" }).reason).toBe("Not enough completed visits for this reward");
    expect(evaluateOfflineOffer(offer, { ...context, channel: "ONLINE", orderType: "DINE_IN", visits: 5 }).reason).toBe("Bill is below the minimum order amount");
  });

  it("supports free-item offers without reducing the bill subtotal", () => {
    expect(evaluateOfflineOffer({
      is_active: 1, kind: "bill", benefit_type: "free_item",
      free_product_id: "free-product", free_quantity: 2,
    }, context)).toMatchObject({ eligible: true, discount: 0, freeProductId: "free-product", freeQuantity: 2 });
  });

  it("enforces daily windows including overnight windows in the business timezone", () => {
    const offer = { is_active: 1, kind: "bill", benefit_type: "flat", benefit_value: 10, start_time: "18:00", end_time: "02:00" };
    expect(evaluateOfflineOffer(offer, context).eligible).toBe(true);
    expect(evaluateOfflineOffer(offer, { ...context, now: new Date("2026-12-17T02:00:00.000Z") }).eligible).toBe(false);
  });
});
