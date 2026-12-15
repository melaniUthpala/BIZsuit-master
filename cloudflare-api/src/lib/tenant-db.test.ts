import { describe, expect, it, vi } from "vitest";
import { deleteTenantRow, insertTenantRow, selectTenantChildren, selectTenantRows, updateTenantRow } from "./tenant-db";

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


describe("tenant-scoped D1 writes", () => {
  function fakeWriteDb(changes = 1) {
    const run = vi.fn(async () => ({ success: true, meta: { changes } }));
    const bind = vi.fn(() => ({ run }));
    const prepare = vi.fn(() => ({ bind }));
    return { db: { prepare } as never, prepare, bind, run };
  }

  it("inserts with the authenticated tenant, ignoring a supplied tenant_id", async () => {
    const mock = fakeWriteDb();
    const ok = await insertTenantRow(mock.db, "products", {
      id: "p1", name: "Tea", tenant_id: "99999999-9999-4999-8999-999999999999",
    }, TENANT);
    expect(ok).toBe(true);
    expect(mock.prepare).toHaveBeenCalledWith(
      'INSERT INTO "products" ("id", "name", "tenant_id") VALUES (?, ?, ?)',
    );
    expect(mock.bind).toHaveBeenCalledWith("p1", "Tea", TENANT);
  });

  it("never permits an update to change the row primary key", async () => {
    const mock = fakeWriteDb();
    await updateTenantRow(mock.db, "products", "p1", { id: "attacker-chosen-id", name: "Coffee" }, TENANT);
    expect(mock.prepare).toHaveBeenCalledWith(
      'UPDATE "products" SET "name" = ? WHERE "id" = ? AND "tenant_id" = ?',
    );
    expect(mock.bind).toHaveBeenCalledWith("Coffee", "p1", TENANT);
  });

  it("updates with both row id and authenticated tenant predicates", async () => {
    const mock = fakeWriteDb();
    await updateTenantRow(mock.db, "products", "p1", { name: "Coffee", tenant_id: "other" }, TENANT);
    expect(mock.prepare).toHaveBeenCalledWith(
      'UPDATE "products" SET "name" = ? WHERE "id" = ? AND "tenant_id" = ?',
    );
    expect(mock.bind).toHaveBeenCalledWith("Coffee", "p1", TENANT);
  });

  it("allows tenant-scoped order status transitions", async () => {
    const mock = fakeWriteDb();
    await updateTenantRow(mock.db, "orders", "o1", { status: "cancelled" }, TENANT);
    expect(mock.prepare).toHaveBeenCalledWith(
      'UPDATE "orders" SET "status" = ? WHERE "id" = ? AND "tenant_id" = ?',
    );
  });

  it.each(["audit_logs", "product_versions"])("blocks updates to %s", async (table) => {
    const mock = fakeWriteDb();
    await expect(updateTenantRow(mock.db, table, "r1", { note: "change" }, TENANT))
      .rejects.toThrow("cannot be updated");
    expect(mock.prepare).not.toHaveBeenCalled();
  });

  it.each(["orders", "payments", "kots", "customers", "products", "product_categories", "inventory_logs", "tables", "audit_logs", "product_versions"])(
    "blocks deletion of protected table %s", async (table) => {
      const mock = fakeWriteDb();
      await expect(deleteTenantRow(mock.db, table, "r1", TENANT)).rejects.toThrow("cannot be deleted");
      expect(mock.prepare).not.toHaveBeenCalled();
    },
  );

  it("deletes a normal row only within the authenticated tenant", async () => {
    const mock = fakeWriteDb();
    await deleteTenantRow(mock.db, "offers", "offer-1", TENANT);
    expect(mock.prepare).toHaveBeenCalledWith(
      'DELETE FROM "offers" WHERE "id" = ? AND "tenant_id" = ?',
    );
    expect(mock.bind).toHaveBeenCalledWith("offer-1", TENANT);
  });

  it("rejects malformed tenant ids before writing", async () => {
    const mock = fakeWriteDb();
    await expect(insertTenantRow(mock.db, "products", { name: "Tea" }, "not-a-uuid"))
      .rejects.toThrow("Invalid authenticated tenant id");
    expect(mock.prepare).not.toHaveBeenCalled();
  });
});
