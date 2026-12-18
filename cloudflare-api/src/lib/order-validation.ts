/** Shared server-side validation for counter-entered delivery orders. */
export function validateDeliveryInput(input: Record<string, unknown>): string | null {
  if (String(input.order_type || "TAKEAWAY").toUpperCase() !== "DELIVERY") return null;
  const channel = typeof input.channel === "string" ? input.channel.toUpperCase() : "POS";
  if (["SWIGGY", "ZOMATO", "ONDC", "MAGICPIN", "OTHER"].includes(channel)) return null;
  const name = typeof input.customer_name === "string" ? input.customer_name.trim() : "";
  const phone = typeof input.customer_phone === "string" ? input.customer_phone.replace(/\s/g, "") : "";
  const address = typeof input.delivery_address === "string" ? input.delivery_address.trim() : "";
  if (!name || !phone) return "Add the customer name and phone for delivery";
  if (!/^\+?[0-9]{6,16}$/.test(phone)) return "Enter a valid delivery customer phone number";
  if (!address) return "Add the delivery address";
  return null;
}
