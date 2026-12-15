/**
 * Tenant-scoped D1 read helpers.
 *
 * Callers must pass tenantId from a verified access-token/session principal,
 * never from request input. Identifiers are restricted to SQL identifier syntax;
 * all values are bound parameters. Child tables without tenant_id must use
 * selectTenantChildren so ownership is proven through the parent row.
 */
export interface D1ReadDatabase {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
    };
  };
}

export interface TenantFilter {
  column: string;
  value: string | number | null;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function identifier(value: string): string {
  if (!IDENTIFIER.test(value)) {
    throw new Error("Invalid SQL identifier");
  }
  return `"${value}"`;
}

function assertTenantId(tenantId: string): void {
  // Tenant IDs in the source system are UUIDs. Reject malformed values early.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error("Invalid authenticated tenant id");
  }
}

/** Select rows from a table that owns an explicit tenant_id column. */
export async function selectTenantRows<T>(
  db: D1ReadDatabase,
  table: string,
  columns: readonly string[],
  tenantId: string,
  filters: readonly TenantFilter[] = [],
): Promise<T[]> {
  assertTenantId(tenantId);
  if (columns.length === 0) throw new Error("At least one selected column is required");

  const selected = columns.map(identifier).join(", ");
  const clauses = ['"tenant_id" = ?'];
  const values: unknown[] = [tenantId];

  for (const filter of filters) {
    if (filter.column === "tenant_id") {
      throw new Error("tenant_id filter is controlled by the authenticated principal");
    }
    clauses.push(`${identifier(filter.column)} IS ?`);
    values.push(filter.value);
  }

  const sql = `SELECT ${selected} FROM ${identifier(table)} WHERE ${clauses.join(" AND ")}`;
  const result = await db.prepare(sql).bind(...values).all<T>();
  return result.results;
}

/**
 * Select child rows whose tenant ownership is inherited through a parent.
 * Example: order_items -> orders. Both child and parent join keys are fixed
 * identifiers; the tenant predicate is applied to the parent in SQL.
 */
export async function selectTenantChildren<T>(
  db: D1ReadDatabase,
  childTable: string,
  childColumns: readonly string[],
  parentTable: string,
  childParentKey: string,
  parentPrimaryKey: string,
  tenantId: string,
  parentId?: string,
): Promise<T[]> {
  assertTenantId(tenantId);
  if (childColumns.length === 0) throw new Error("At least one selected column is required");
  const selected = childColumns.map((column) => `c.${identifier(column)}`).join(", ");
  const clauses = [`p."tenant_id" = ?`];
  const values: unknown[] = [tenantId];
  if (parentId !== undefined) {
    clauses.push(`p.${identifier(parentPrimaryKey)} = ?`);
    values.push(parentId);
  }
  const sql = `SELECT ${selected} FROM ${identifier(childTable)} c
    INNER JOIN ${identifier(parentTable)} p
      ON c.${identifier(childParentKey)} = p.${identifier(parentPrimaryKey)}
    WHERE ${clauses.join(" AND ")}`;
  const result = await db.prepare(sql).bind(...values).all<T>();
  return result.results;
}
