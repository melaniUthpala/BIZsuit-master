# Existing BIZsuit data model inventory

Source: `main` branch, `backend/app/models/__init__.py` and model modules. This inventory is a planning aid, not a generated D1 schema. Preserve the existing backend and database until a reviewed migration and backup/restore plan exists.

## Registered model groups

| Module | Tables / models |
|---|---|
| accounts.py | global_vendors, tenant_configs, subscriptions, global_users, user_sessions |
| business.py | locations, users (TenantUser), business_settings, tenant_counters, brands, sales_channels |
| catalog.py | product_categories, products, product_variants, product_versions |
| sales.py | tables, customers, orders, kots, order_items, payments |
| inventory.py | inventory_logs |
| access.py | roles, audit_logs |
| attendance.py | attendance_records |
| leave.py | leave_requests |
| payroll.py | payroll_entries |
| marketing.py | offers, offer_redemptions, email_templates, email_logs |
| platform.py | plans, platform_audit_logs, subscription_offers, subscription_requests, platform_settings, owner_requests |
| tax.py | tax_presets, tax_preset_rates, tax_classes, tax_class_rates |

The Python model registry currently imports 38 model classes. Confirm the final table count and every column against all model files and Alembic migration history before authoring SQL.

## Database behaviours that need explicit redesign

1. PostgreSQL UUID columns and UUID defaults must be mapped deliberately to D1-compatible identifiers (text UUIDs are a likely option); check every FK and API serializer.
2. PostgreSQL JSON and JSONB-like model fields need a consistent SQLite JSON representation and validation strategy.
3. PostgreSQL Numeric/Date/DateTime/Time values need a stable representation and conversion rules. Money must not silently lose precision; consider integer minor units or validated decimal strings.
4. PostgreSQL Row-Level Security is used by tenant-scoped tables and child-table policies. D1 does not provide PostgreSQL RLS. Every query/mutation must enforce tenant ownership in application code, preferably through a shared data-access layer and adversarial cross-tenant tests.
5. Several model classes are global/platform tables with no tenant_id. Keep platform data and tenant data access boundaries distinct.
6. Child tables use parent-based RLS metadata (for example product_variants -> products and payments -> orders). Their parent ownership checks must be enforced on every read and write.
7. PostgreSQL-only constructs, indexes, constraints, upserts, locking and transaction assumptions must be audited for SQLite/D1 equivalents.
8. TenantConfig currently supports a dedicated PostgreSQL database URL per tenant. D1 architecture needs a deliberate replacement; do not retain arbitrary per-tenant SQL connection URLs.
9. The existing app relies on Redis for rate limits, sessions/cache, and password-reset codes. KV and/or Durable Objects must be chosen according to consistency requirements; KV is eventually consistent and must not be used for correctness-critical locks or one-time code consumption without a stronger design.
10. Existing email worker, scheduler, local OCR (RapidOCR/Tesseract), HEIC processing and file upload flows need separate Cloudflare-compatible designs.

## Proposed migration order

1. Complete a full column/constraint/index/FK inventory and inspect every Alembic revision.
2. Define canonical D1 schema and migration scripts; test them against a disposable local D1 database.
3. Implement tenant-scoped repository helpers and security tests before porting business endpoints.
4. Port authentication/session lifecycle, then business setup and staff permissions.
5. Port catalog/inventory/orders/payments; verify offline sync and idempotency.
6. Port attendance, leave, payroll, tax, offers, reports and platform administration.
7. Port file uploads to R2 and replace background tasks with Queues/Cron where suitable.
8. Rework OCR separately; do not silently remove the menu-photo feature.
9. Run endpoint contract tests against the existing app and the Worker implementation.
10. Only after all tests pass, plan a one-time data export/import and mobile API URL cutover.

## Current verified status

- The Worker scaffold exists in this branch.
- The current main-branch model registry imports these model modules.
- Attendance, leave, payroll, tenant, auth, and health code inspected so far depend on the existing SQLAlchemy/PostgreSQL/Redis architecture.
- The full Alembic revision chain has not yet been inventoried.
- No production D1 tables or data have been created or migrated.
