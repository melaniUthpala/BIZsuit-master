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
