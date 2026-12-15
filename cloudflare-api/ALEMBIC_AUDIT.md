# Alembic Audit for Cloudflare D1 Port

Source: backend/alembic/versions on main. The directory contains 67 revision files, 0001–0067. This audit is a migration inventory, not a generated D1 schema. The original PostgreSQL database and main branch are not modified.

## Initial table creation revisions

| Revision | Table(s) |
|---|---|
| 0001 | PostgreSQL tenant app role / grants |
| 0002 | global_vendors |
| 0003 | tenant_configs |
| 0004 | subscriptions |
| 0005 | global_users |
| 0006 | locations |
| 0007 | users (tenant staff) |
| 0008 | business_settings |
| 0009 | tenant_counters |
| 0010 | brands |
| 0011 | sales_channels |
| 0012 | product_categories |
| 0013 | products |
| 0014 | product_variants |
| 0015 | tables |
| 0016 | customers |
| 0017 | orders |
| 0018 | kots |
| 0019 | order_items |
| 0020 | payments |
| 0021 | inventory_logs |
| 0022 | plans |
| 0023 | platform_audit_logs |
| 0026 | roles |
| 0027 | audit_logs |
| 0031 | offers |
| 0032 | offer_redemptions |
| 0035 | email_templates |
| 0036 | email_logs |
| 0037 | tax_presets |
| 0038 | tax_preset_rates |
| 0039 | tax_classes |
| 0040 | tax_class_rates |
| 0047 | subscription_offers |
| 0048 | subscription_requests |
| 0049 | platform_settings |
| 0051 | user_sessions |
| 0056 | product_versions |
| 0058 | owner_requests |
| 0064 | attendance_records |
| 0065 | leave_requests |
| 0066 | payroll_entries |

## Alterations and data/permission revisions

| Revision | Change |
|---|---|
| 0024 | Add global_users.platform_role |
| 0025 | Add tenant config status/plan/feature/limit/admin override fields; remove older fields |
| 0028 | Add staff users.location_id |
| 0029 | Add business module and email settings |
| 0030 | Add tables.assigned_staff_id |
| 0033 | Add order waiter/settlement/offer and bill tax fields |
| 0034 | Add customers.marketing_opt_in |
| 0041 | Add products.tax_class_id |
| 0042 | Add business GST registration and default tax class settings |
| 0043 | Add order item tax snapshot fields tax_components and hsn_sac |
| 0044 | Add orders.offer_discount |
| 0045 | Add tenant subscription lock/session fields and backfill paid_until/subscriptions |
| 0046 | Add plans.billing_options |
| 0050 | Add kitchen status, void, and complimentary item fields |
| 0052 | Add orders.bill_label and guests |
| 0053 | PostgreSQL grants and India-midnight date/time adjustments for tax preset rates |
| 0054 | PostgreSQL role permission changes for kitchen status updates |
| 0055 | Add products.channel_prices |
| 0057 | Add order archive fields |
| 0059 | PostgreSQL REVOKE rules preventing app-role deletes/updates on protected records |
| 0060 | Add business_settings.qr_payment_mode |
| 0061 | Add orders.payment_claim |
| 0062 | Add business_settings.ops_thresholds |
| 0063 | Add global_users.profile_photo |
| 0067 | Add staff.self to built-in cashier, waiter, and kitchen role permissions |

## D1 porting hazards

- PostgreSQL UUID values need a consistent D1 representation (normally TEXT with validated UUID strings).
- Numeric money fields should use integer minor units or a rigorously consistent decimal-text strategy; do not silently use binary floating point for totals, payroll, tax, or payments.
- JSON columns need explicit JSON validation/serialization. PostgreSQL JSON operators, casts, and defaults are not portable as-is.
- PostgreSQL RLS and the bizsuit_app role/grants do not exist in D1. Enforce tenant ownership in shared repository helpers and every child-record query; add cross-tenant denial tests.
- PostgreSQL-specific SQL appears in role setup, tax date backfills, role grants/revokes, subscription backfills, and permissions updates. Translate semantics, not just syntax.
- order_items and payments inherit tenant scope through orders. KOTs also reference orders. Validate the tenant-owned parent for every child read/write.
- tenant_configs.db_url and per-tenant PostgreSQL databases represent a separate-database tenancy model. Decide explicitly whether D1 uses one shared database with tenant_id or another isolation boundary; do not assume a direct equivalent.
- Revision 0059 encodes append-only / no-delete protections. Preserve equivalent business-history guarantees in API authorization and database constraints/triggers where supported.
- Revision 0045 performs real subscription data backfills and creates trial subscriptions. A schema-only D1 migration must not accidentally run these data mutations against production data.
- Tax presets are platform/global data while tax classes are tenant-owned; preserve the distinction.
- Migration 0053's India-specific timezone assumptions and GST semantics must be reconciled with the product's intended multi-country configuration before porting tax behavior.

## Remaining verification before schema is authored

- Compare every final SQLAlchemy model column, type, default, nullable flag, index, unique constraint, FK, and relationship against the cumulative Alembic history.
- Inspect all migration file bodies for unparsed constraints and data transformations, including the full 0067 permission mutation.
- Inventory API routers, Pydantic schemas, permission checks, scheduled/background jobs, and mobile API calls.
- Decide and document UUID, money, timestamps/timezones, JSON, foreign-key, tenant partitioning, and migration-version conventions for D1.
- Build D1 schema in small reviewable migrations and run it against a disposable local D1 database before any staging deployment.