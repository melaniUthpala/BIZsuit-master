# ORM vs Alembic Reconciliation — Findings

**Status:** Partial, evidence-based reconciliation. This is not yet a complete D1 schema specification.

## Confirmed differences found in inspected files

The current SQLAlchemy model definitions and initial table-creation revisions are not identical. D1 must represent the final model state after all later revisions, not copy the initial revision verbatim.

| Table | Current model fields not present in inspected initial create revision | Later revision / handling |
|---|---|---|
| global_users | profile_photo | revision 0063 |
| tenant_configs | status_reason, plan_key, feature_overrides, limit_overrides, admin_notes, paid_until, session_version, lapsed_at | revisions 0025 and 0045; plan_key FK points to plans |
| business_settings | gst_registration, default_tax_class_id, qr_payment_mode, ops_thresholds | revisions 0029, 0042, 0060, 0062 |
| users | location_id | revision 0028 |
| products | tax_class_id, channel_prices | revisions 0041 and 0055 |
| tables | assigned_staff_id | revision 0030 |
| customers | marketing_opt_in | revision 0034 |
| orders | waiter_id, settled_by, offer_id, offer_name, bill_type, supply_type, offer_discount, bill_label, guests, archived_at, archived_reason, payment_claim | revisions 0033, 0044, 0052, 0057, 0061 |
| order_items | tax_components, hsn_sac, kitchen_status, status_at, void_reason, voided_by, comp_reason, comp_value | revisions 0043 and 0050 |
| plans | billing_options | revision 0046 |
| product_versions | full table absent from original initial set | revision 0056 |
| attendance_records | new table | revision 0064 |
| leave_requests | new table | revision 0065 |
| payroll_entries | new table | revision 0066 |

The table above is based on direct inspection of model modules and the relevant migration inventory; individual migration bodies still need final verification before schema generation.

## Confirmed relationship / tenant-scope concerns

- The original PostgreSQL design uses child RLS for product_variants, order_items, payments and tax_class_rates. The proposed shared-D1 design must add explicit tenant_id to these rows and use composite tenant-aware foreign keys or equivalent validated writes.
- KOTs are tenant-scoped in the original schema and reference orders. D1 must ensure KOT tenant_id and order tenant_id agree.
- OfferRedemption is tenant-scoped and references offer, order and customer; D1 must enforce same-tenant references.
- Global tables and tenant-owned tables must remain distinct: tax_presets and tax_preset_rates are platform-level; tax_classes and tax_class_rates are business-specific.
- The current model uses UUID primary keys and PostgreSQL UUID columns. D1 should store canonical UUID strings consistently.
- Decimal monetary fields include multiple precisions/scales (e.g. Numeric(10,2), Numeric(12,2), Numeric(5,2)); one generic floating-point mapping is unsafe.

## Critical follow-up checks

1. Inspect every remaining revision body, especially 0024–0025, 0028–0030, 0033–0034, 0041–0046, 0048–0055, 0057–0063 and 0067.
2. Verify all foreign keys, uniqueness, indexes, server defaults, nullable flags and on-delete behavior against final models.
3. Resolve fields present in models but potentially missing from Alembic history, and vice versa, before writing SQL.
4. Determine exact money storage and rounding semantics per currency.
5. Generate schema only after this reconciliation and run it against disposable local D1.

## Safety

No production data was read or changed. No schema migration was applied. The existing backend files remain untouched; this audit is documentation on the cloudflare-migration branch only.


## Additional migration bodies directly inspected (0024–0059)

The following details are confirmed from the actual Alembic upgrade bodies, not just revision names:

- **0024:** `global_users.platform_role` is added as nullable string.
- **0025:** `tenant_configs.status_reason`, `plan_key`, `feature_overrides`, `limit_overrides`, and `admin_notes` are added. `plan_key` has an FK to `plans.key`.
- **0028:** `users.location_id` is nullable UUID with FK to `locations.id`.
- **0029:** `business_settings.disabled_modules` JSON, `email_enabled` boolean (server default true, non-null), `email_sender_name`, and `email_reply_to` are added.
- **0030:** `tables.assigned_staff_id` is nullable UUID with FK to `users.id`.
- **0033:** `orders.waiter_id`, `settled_by`, and `offer_id` are nullable UUIDs with FKs to users/offers; `offer_name` is nullable; `bill_type` defaults to `tax_invoice`; `supply_type` defaults to `intra`.
- **0034:** `customers.marketing_opt_in` is non-null boolean default false.
- **0041–0043:** products gain nullable `tax_class_id` FK; business settings gain non-null `gst_registration` default `regular` and nullable `default_tax_class_id` FK; order items gain nullable JSON `tax_components` and nullable `hsn_sac`.
- **0044:** `orders.offer_discount` is non-null Numeric(10,2), default 0.
- **0045:** tenant configs gain `paid_until`, `session_version` (non-null default 1), and `lapsed_at`. This revision also performs data backfills: copies latest subscription end dates, creates 30-day trial subscription rows for qualifying existing tenants, and sets missing paid_until values. This is not a schema-only migration and must not be replayed blindly against production data.
- **0046:** plans gain nullable JSON `billing_options`.
- **0048:** creates global `subscription_requests` with UUID PK, vendor FK, plan-key FK, numeric(10,2) amount, status default pending, timestamps and vendor index.
- **0049:** creates global `platform_settings`, keyed by string `key`, with nullable JSON value and updated_at default now().
- **0050:** order items gain kitchen/void/comp fields. It also backfills kitchen_status and status_at from related KOT records.
- **0051:** creates `user_sessions` with global-user FK ON DELETE CASCADE; nullable tenant_id/staff_id; kind default business; device/IP/session timestamps/revocation fields; indexes on tenant_id and user_id.
- **0052:** orders gain nullable `bill_label` and `guests`.
- **0053:** grants the tenant DB role SELECT on global GST preset tables and shifts selected effective_from timestamps by 5h30m to implement India-midnight behavior. The timezone rule must be replaced with tenant-configured timezone semantics; do not copy the India-specific offset into a multi-country Worker.
- **0054:** data migration adds `kitchen.update` to built-in cashier and waiter role permission JSON where missing.
- **0055:** products gain nullable JSON `channel_prices`.
- **0057:** orders gain nullable archive timestamp and reason.
- **0058:** creates global `owner_requests` with vendor FK and vendor index; includes JSON order_ids, status default pending, and request/handling metadata.
- **0059:** revokes DELETE on orders, payments, KOTs, customers, products, product_categories, inventory_logs and tables from the normal app DB role; also revokes UPDATE and DELETE on audit_logs and product_versions. This is an important business-record immutability policy and needs explicit equivalent authorization/append-only enforcement in the Worker layer.

### Newly identified schema detail to reconcile

The earlier field inventory omitted `global_users.platform_role` and `business_settings.disabled_modules/email_enabled/email_sender_name/email_reply_to`. These are now confirmed additions from 0024 and 0029 and must be included in the final model-vs-migration comparison. The earlier table describing model fields should therefore be treated as incomplete until the final ORM files are reconciled line by line.

### Remaining migration bodies

Revisions 0060–0067 still require direct body inspection in this pass. Revisions 0026–0027, 0031–0032, 0035–0040, and 0047 were previously inventoried but their full bodies and constraints must also be included in the final schema audit.


## Additional verified revisions (0026–0027, 0031–0032, 0060–0063, 0067)

- **0026 roles:** tenant-owned roles table with UUID PK, key/name, optional description, JSON permissions, system-role flag default false, created/updated timestamps, tenant_id, unique (tenant_id, key), tenant index and PostgreSQL RLS.
- **0027 audit_logs:** tenant-owned audit log with actor, action, entity, summary, JSON details and created_at; indexes (tenant_id, created_at) and tenant_id; PostgreSQL RLS. Revision 0059 later makes this append-only for the normal app role.
- **0031 offers:** tenant-owned offers table with discount/benefit settings, optional free product FK, JSON targeting filters, schedule windows, activation/priority/use limits, notification flag, creator and timestamps; unique (tenant_id, code), tenant index and RLS. Numeric benefit, max-discount and minimum-order values use Numeric(10,2).
- **0032 offer_redemptions:** tenant-owned redemption rows with offer/order/customer FKs, discount amount Numeric(10,2) default 0, created_at, unique order_id, indexes on (offer_id, customer_id) and tenant_id, plus RLS. D1 must additionally enforce that offer, order and customer all belong to the same authenticated tenant.
- **0060:** business_settings.qr_payment_mode is non-null string default 'both'.
- **0061:** orders.payment_claim is nullable JSON.
- **0062:** business_settings.ops_thresholds is nullable JSON.
- **0063:** global_users.profile_photo is nullable text.
- **0067:** updates existing built-in cashier, waiter and kitchen role permission JSON to include staff.self. This is a data migration, not a new column.

The roles and audit_logs creation migrations include PostgreSQL role grants and RLS SQL. These database policies cannot be copied into D1; equivalent tenant authorization and append-only controls must be enforced in Worker code and tested.

## Audit coverage update

All 67 revision files have now been enumerated. Direct upgrade-body inspection has been performed for revisions 0024–0034, 0041–0046, 0048–0063, and 0067 in this pass. This does **not** yet mean the schema audit is complete: initial table-creation revisions, revisions 0035–0040 and 0047, and the final ORM definitions still need a complete column/constraint/index/default reconciliation before SQL generation.


## Newly inspected migration bodies (0035–0040, 0047, 0056, 0064–0066)

- **0035 email_templates:** tenant-owned UUID table; required key, subject, heading and body; optional button_text/button_url/accent_color; enabled defaults true; updated_at defaults now; unique (tenant_id, key), tenant index and RLS.
- **0036 email_logs:** tenant-owned UUID table; to_email, template_key, subject; status defaults queued; optional error/customer_id/order_id/offer_id/context/sent_at; created_at defaults now; indexes (tenant_id, created_at) and tenant_id; RLS. The inspected revision defines no FKs for the optional customer/order/offer identifiers, so do not invent them in D1.
- **0037 tax_presets:** global platform table keyed by string key; name required; optional hsn_sac/description; is_active defaults true; sort_order defaults 0; created_at/updated_at default now.
- **0038 tax_preset_rates:** global table with UUID id, preset_key FK to tax_presets.key, effective_from, required JSON components, total_rate Numeric(5,2), optional note, created_at; unique (preset_key, effective_from) and preset_key index.
- **0039 tax_classes:** tenant-owned UUID table; name/code required; optional hsn_sac/preset_key; follow_preset and is_active default true; timestamps; unique (tenant_id, code), tenant index and RLS. The inspected revision does not declare preset_key as an FK.
- **0040 tax_class_rates:** UUID id, tax_class_id FK to tax_classes, effective_from, JSON components, total_rate Numeric(5,2), optional note, source defaults manual, created_at; unique (tax_class_id, effective_from), tax_class_id index and child RLS through tax_classes.
- **0047 subscription_offers:** global table with UUID id; optional unique code; required name; optional description; discount_type defaults percent; discount_value Numeric(10,2) defaults 0; extra_days defaults 0; optional JSON plan_keys; min_months defaults 1; optional starts_at/ends_at/max_redemptions; redemptions defaults 0; new_businesses_only defaults false; show_to_owners and is_active default true; created_at/updated_at defaults now. No tenant_id is present in this revision.
- **0056 product_versions:** tenant-owned UUID table; product_id FK to products; version integer; required JSON snapshot and change; optional changed_by_staff_id and changed_by_name; created_at defaults now; unique (product_id, version), indexes on product_id and tenant_id, tenant RLS. Revision 0059 later revokes UPDATE/DELETE for the normal application DB role.
- **0064 attendance_records:** tenant-owned UUID table; staff_id FK users.id; work_date DATE; clock_in required datetime; optional clock_out; status varchar(20) defaults present; optional note; created_at defaults now; nullable updated_at; indexes tenant_id and (tenant_id, staff_id, work_date); tenant RLS.
- **0065 leave_requests:** tenant-owned UUID table; staff_id FK users.id; start_date/end_date; leave_type varchar(30) defaults annual; optional reason; status varchar(20) defaults pending; optional reviewer_staff_id, review_note, reviewed_at; timestamps; indexes tenant_id and (tenant_id, staff_id, start_date, end_date); tenant RLS. The inspected revision does not declare reviewer_staff_id as an FK.
- **0066 payroll_entries:** tenant-owned UUID table; staff_id FK users.id; period_start/end DATE; base_salary Numeric(12,2); overtime_hours Numeric(8,2); overtime_rate/bonus/deductions Numeric(12,2); numeric defaults are zero; currency varchar(8) defaults LKR; optional note; status varchar(20) defaults draft; optional paid_at; timestamps; unique (tenant_id, staff_id, period_start, period_end); indexes tenant_id and (tenant_id, period_start, period_end); tenant RLS.

### Important implications

- Email delivery records and email template configuration are tenant-scoped; actual sending still needs a queue-based design and provider decision.
- Tax preset library/rates and subscription offers are global platform data, while tax classes/rates are tenant data. Preserve this distinction.
- Product version snapshots and audit/business records require append-only controls in the Worker API, not just schema constraints.
- Payroll monetary precision is explicitly different from tax rate precision. Store exact decimal strings or scaled integers; never convert money through JavaScript floating point.
- Some optional ID-looking fields in the migration have no declared FK. The D1 schema should mirror verified constraints, and any additional integrity rule must be an explicit reviewed design decision.
- The final ORM model comparison is still outstanding; migration-body inspection alone is not sufficient to declare the schema complete.


## Direct ORM review: core, catalog, sales, access, marketing, platform and tax modules

The following modules were fetched and read directly from `backend/app/models`: base.py, accounts.py, business.py, catalog.py, sales.py, inventory.py, access.py, marketing.py, platform.py, tax.py, attendance.py, leave.py and payroll.py. The model inventory covers global account/session tables; tenant/business setup; catalog/variants/history; tables/customers/orders/KOT/order items/payments; inventory ledger; roles/audit; offers/redemptions/email; platform plans/requests/settings; tax presets/classes/rates; attendance/leave/payroll.

### Model-vs-migration discrepancy requiring an explicit decision

- **attendance_records.updated_at:** the 0064 migration declares this column nullable with no server default. The current AttendanceRecord ORM model uses the shared updated_at_column() helper, which is non-null with a server default and update behavior. This is a real schema drift; the D1 target must choose the intended final contract after checking actual application usage and existing database state. Do not silently assume either definition.
- **business_settings:** ORM contains additional legacy/business fields (gstin, fssai, upi_id, currency_symbol, prices_include_tax, default_tax_rate, invoice_prefix, receipt_footer, loyalty settings, store/QR settings, low_stock_default) alongside the later migration additions. These must be included when the initial migration is reconciled, not just the later-added columns.
- **sales and inventory:** ORM declares some relationships as ordinary foreign keys without tenant_id in the child table (product_variants, order_items, payments, tax_class_rates). In shared D1, parent-tenant validation is mandatory; consider composite keys to prevent cross-tenant references. InventoryLog carries tenant_id but order_id is intentionally not declared as an FK in the current model.
- **global vs tenant:** TaxPreset/TaxPresetRate, Plan, SubscriptionOffer, SubscriptionRequest, PlatformSetting, OwnerRequest and PlatformAuditLog are global platform data in the ORM; do not accidentally tenant-scope them. Business-owned TaxClass/TaxClassRate and all sales/catalog/workforce records remain tenant-scoped.
- **money:** model definitions use multiple exact scales (Numeric(5,2), (8,2), (10,2), (12,2)); D1/Worker code must preserve decimal precision and rounding without JS Number arithmetic.

### Review boundary

This was a direct ORM source review, not yet a complete line-by-line comparison against all 67 migration upgrade bodies and the runtime services. The initial table creation revisions and all field/index/default/constraint differences still need to be reconciled before generating D1 SQL. The existing Python source has not been edited.


## Initial table-creation migration review (0002–0023)

Direct upgrade bodies inspected for all initial revisions 0002 through 0023. These establish the baseline tables and relationships; later revisions add the fields documented above.

- **Global/control plane:** global_vendors (UUID id, name, plan_type, optional business_type, created_at); tenant_configs (vendor_id PK/FK to global_vendors, nullable db_url, required status); subscriptions (UUID id, vendor_id FK, JSON entitlement snapshot, start/end dates); global_users (UUID id, unique indexed email, unique indexed nullable phone, optional full_name, password_hash, active default true, created_at); plans (string key PK, name, description, monthly Numeric(10,2), JSON features/limits, active/sort defaults, timestamps); platform_audit_logs (UUID id, optional actor/target tenant, action, JSON details, created_at, target_tenant_id index).
- **Tenant setup:** locations (UUID id, name/address, tenant_id, tenant index/RLS); users (UUID id, username/full_name/role/password_hash/active/created_at, tenant_id, tenant index/RLS); business_settings (tenant_id PK, business identity/receipt/tax/loyalty/store/QR fields, updated_at, tenant RLS); tenant_counters (composite PK tenant_id + name, integer value, tenant RLS); brands (UUID id, name/active/timestamps/tenant_id, tenant index/RLS); sales_channels (UUID id, code/name/enabled, commission/price adjustment Numeric(5,2), external store/webhook/auto_accept, tenant_id, unique tenant+code, tenant index/RLS).
- **Catalog:** product_categories (UUID id, name, sort_order, active, updated_at, tenant_id, tenant index/RLS); products (UUID id, optional category/brand FKs, name/description, base/cost Numeric(10,2), optional tax_rate Numeric(5,2), barcode/SKU/unit/is_veg/print_to_kitchen/stock fields, timestamps, tenant_id, barcode and tenant indexes, RLS); product_variants (UUID id, product FK, variant_name, price_modifier Numeric(10,2), sort_order/active; child RLS through product).
- **Sales:** tables (UUID id, required location FK, table_number, optional section, capacity, status, optional current_order_id, active/updated_at, tenant_id, tenant index/RLS); customers (UUID id, name/phone, optional email/notes, points, total_spent Numeric(12,2), visits, last_visit_at, timestamps, tenant_id, tenant and tenant+phone indexes, RLS); orders (UUID id, required location FK, optional table/customer/brand FKs, code/invoice/token/type/channel/status/payment status, customer/delivery/notes fields, Numeric(10,2) totals, loyalty/stock/cancel/creator fields, timestamps, tenant_id, unique tenant+code, tenant+created index, RLS); KOTs (UUID id, order FK, optional kot_no, status/timestamps, tenant_id, tenant index/RLS); order_items (UUID id, order/product FKs, optional variant/KOT FKs, line snapshot/quantity/price/tax/subtotal/notes, created_at, order index, child RLS through order); payments (UUID id, order FK, method, Numeric(10,2) amount, reference, created_at, order index, child RLS through order).
- **Inventory:** inventory_logs (UUID id, product/location FKs, quantity_change, reason/note, optional unit_cost Numeric(10,2) and order_id, created_at, tenant_id, tenant index/RLS). The migration does not declare order_id as a foreign key.

### Baseline ORM/migration drift already visible

- **global_users:** ORM declares unique email and phone (phone nullable) and later profile_photo/platform_role fields. The migration initially creates unique indexes for both email and phone, matching the ORM intent.
- **business_settings:** baseline migration contains the legacy business fields; later migrations add disabled_modules/email configuration, GST registration/default class, QR payment mode and ops thresholds. ORM also defines these fields. This table must be built from the complete final definition.
- **users:** revision 0028 later adds nullable location_id; ORM includes it.
- **products:** revision 0041 adds tax_class_id and 0055 adds channel_prices; ORM includes both.
- **tables:** revision 0030 adds assigned_staff_id; ORM includes it.
- **customers:** revision 0034 adds marketing_opt_in; ORM includes it.
- **orders/order_items:** later revisions add the bill, offer, payment claim, archive and kitchen/void/comp fields. ORM includes these later fields.
- **orders.status / users.role / customers.points / products.print_to_kitchen and products.is_active:** initial migrations mark some as NOT NULL without server defaults, while ORM uses Python-side defaults for several. Worker inserts must set these explicitly rather than relying on SQLite defaults.
- **product_variants, order_items, payments:** initial migrations use parent-based RLS, not their own tenant_id. D1 must add tenant_id and enforce same-tenant parent/child relationships.

This inspection covers the initial create bodies but does not yet prove full parity: revisions 0024–0067 and the final ORM need a single table-by-table reconciliation matrix, including constraints/indexes/defaults and service-level assumptions. The D1 SQL remains intentionally ungenerated.
