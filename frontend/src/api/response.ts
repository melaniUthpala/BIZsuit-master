/** Strict adapters for the Cloudflare API's standard { success, items/item } envelopes. */
export function responseItems<T>(payload: unknown, endpoint: string): T[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError(`${endpoint} returned an invalid response envelope`);
  }
  const items = (payload as { items?: unknown }).items;
  if (!Array.isArray(items)) throw new TypeError(`${endpoint} response is missing its items array`);
  return items as T[];
}

export function responseItem<T>(payload: unknown, endpoint: string): T {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError(`${endpoint} returned an invalid response envelope`);
  }
  const item = (payload as { item?: unknown }).item;
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new TypeError(`${endpoint} response is missing its item object`);
  }
  return item as T;
}
