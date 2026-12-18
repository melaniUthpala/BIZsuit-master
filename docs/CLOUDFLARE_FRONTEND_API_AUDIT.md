# Cloudflare frontend API compatibility audit

This document records implemented route families and the remaining release gates. A route being mounted is not proof that its request/response contract matches every frontend call.

## Worker route families currently mounted

| Frontend API family | Worker module | Status |
|---|---|---|
| Authentication and sessions | `auth-lifecycle.ts`, `password-reset.ts` | Core login/register/refresh/logout, profile, businesses, password change/reset and session routes exist; contract tests still needed for all flows |
| Catalog and AI menu scan | `catalog.ts`, `ai-menu.ts` | Core product/category, barcode, bulk and menu extraction routes exist |
| Orders and item actions | `orders.ts` | Core order/payment/item/floor workflows exist; full payload parity must be contract-tested |
| Inventory | `inventory.ts` | Stock, logs, low-stock and adjustments exist |
| CRM | `customers.ts` | Customer CRUD, lookup and loyalty routes exist |
| Tables and kitchen | `tables.ts`, `kitchen.ts` | Table and KDS routes exist |
| Offers and public ordering | `offers.ts`, `public.ts` | Offer, public menu, QR and online-order routes exist |
| Offline sync and reports | `sync.ts`, `reports.ts` | Pull/push and report routes exist |
| Staff operations and access | `staff-ops.ts`, `admin-parity.ts` | Staff, attendance, leave, payroll, roles, permissions, settings and audit routes exist |
| Taxes | `taxes.ts` | Tax classes, presets, rate schedules and assignment routes exist |
| Channels and owner requests | `channel-owner-parity.ts`, `owner-watch.ts` | Channel/brand and owner watch/request routes exist; platform-side request resolution remains a separate gate |
| Platform console | `platform-parity.ts` | Platform route module exists; every screen/action still needs response/permission parity tests |
| Email | `email-parity.ts` | Template management, preview, test send and logs exist; automatic event-triggered email parity remains outstanding |
| Integrations and subscriptions | `integrations.ts`, `subscription.ts` | Route modules exist; complete platform/owner lifecycle contract tests remain outstanding |
| Private media | `media.ts` | Authenticated tenant-scoped R2 upload/download/delete API; staging and production bindings are declared, staging bucket is provisioned by the staging workflow |

## R2 image storage

- Staging uses the isolated bucket `bizsuit-media-staging`; the staging workflow creates it before deploying the staging Worker.
- Production config declares `bizsuit-media`, but that bucket must be provisioned and verified before any production Worker deploy.
- Uploads accept JPEG, PNG and WEBP only, enforce a 10 MB limit, verify file signatures, and namespace objects by tenant.
- Frontend upload helper: `frontend/src/api/media.ts`. Existing profile-photo fields still use their legacy data-URL contract; migrating those records and UI consumers to R2 is not part of this infrastructure binding alone.

## Password reset

- Forgot-password and reset-password endpoints are mounted under `/api/v1/auth`.
- OTPs are HMAC-hashed, short-lived, single-use and rate-limited; password reset revokes active sessions.
- Email delivery requires `RESEND_API_KEY` and `EMAIL_FROM` Worker secrets.
- Unit tests cover input validation and fail-closed configuration. A real staging email-delivery/reset round trip is still required.

## Remaining release gates

1. Generate a complete frontend API method/path inventory and compare every call against the Worker route method/path, including request and response schemas.
2. Add automated contract tests for registration, login, refresh, logout, profile/business switching, all CRUD workflows, payments, reports, taxes, subscriptions, platform console, owner requests, integrations and public ordering.
3. Verify cross-tenant isolation for every read/write route, including R2 object access, and test role/permission denials.
4. Run staging end-to-end tests using dedicated staging tenants and accounts: registration, login, catalog, order, payment, inventory, customer, kitchen, offline sync, R2 upload/download/delete, forgot-password email and reset.
5. Reconcile PostgreSQL and D1 schema plus business data (tenant, product, customer, order, payment, inventory and staff totals). Schema migrations do not copy PostgreSQL records.
6. Take restorable PostgreSQL and D1 backups and rehearse rollback before any production cutover.

Do not switch production clients to Cloudflare until every gate above is evidenced and the business owner approves the cutover.
