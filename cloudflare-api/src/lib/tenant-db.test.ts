import { describe, expect, it, vi } from "vitest";
import { selectTenantChildren, selectTenantRows } from "./tenant-db";

const TENANT = "11111111-1111-4111-8111-111111111111";

function fakeDb(results: unknown[] = []) {
  const all = vi.fn(async () => ({ results, success: true }));
  const bind = vi.fn(() => ({ all }));
  const prepare = vi.fn(() => ({ bind }));
  return { db: { prepare } as never, prepare, bind, all };
}

describe("tenant-scoped D1 reads", () => {
  it("always binds the authenticated tenant before caller filters", async () => {
    const mock = fakeDb([{ id: "a" }]);
    const rows = await selectTenantRows(mock.db, "products", ["id", "name"], TENANT, [
      { column: "is_active", value: 1 },
    ]);
    expect(rows).toEqual([{ id: "a" }]);
    expect(mock.prepare).toHaveBeenCalledWith(
      'SELECT "id", "name" FROM "products" WHERE "tenant_id" = ? AND "is_active" IS ?',
    );
    expect(mock.bind).toHaveBeenCalledWith(TENANT, 1);
  });

  it("rejects malformed tenant identifiers before querying", async () => {
    const mock = fakeDb();
    await expect(selectTenantRows(mock.db, "products", ["id"], "tenant-from-client"))
      .rejects.toThrow("Invalid authenticated tenant id");
    expect(mock.prepare).not.toHaveBeenCalled();
  });

  it("rejects unsafe SQL identifiers", async () => {
    const mock = fakeDb();
    await expect(selectTenantRows(mock.db, "products; DROP TABLE users", ["id"], TENANT))
      .rejects.toThrow("Invalid SQL identifier");
    expect(mock.prepare).not.toHaveBeenCalled();
  });

  it("does not allow callers to override the tenant predicate", async () => {
    const mock = fakeDb();
    await expect(selectTenantRows(mock.db, "products", ["id"], TENANT, [
      { column: "tenant_id", value: "another-tenant" },
    ])).rejects.toThrow("tenant_id filter is controlled");
    expect(mock.prepare).not.toHaveBeenCalled();
  });

  it("scopes child rows through the tenant-owned parent", async () => {
    const mock = fakeDb([{ id: "item-1" }]);
    const rows = await selectTenantChildren(
      mock.db, "order_items", ["id", "order_id"], "orders", "order_id", "id", TENANT, "order-1",
    );
    expect(rows).toEqual([{ id: "item-1" }]);
    expect(mock.prepare).toHaveBeenCalledWith(expect.stringContaining('WHERE p."tenant_id" = ? AND p."id" = ?'));
    expect(mock.bind).toHaveBeenCalledWith(TENANT, "order-1");
  });
});
