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
