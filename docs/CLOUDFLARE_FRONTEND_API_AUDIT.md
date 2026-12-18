# Cloudflare frontend API compatibility audit

This audit is based on comparing the frontend API modules with the mounted Worker route modules. Route existence alone is not proof of full request/response, permission or tenant-isolation parity. Protected route middleware is now scoped to its own route family, and public login/register/password-reset routers are mounted before protected API modules so they are not intercepted by business-session guards.

## Route parity work in this batch

| Frontend API call | Worker route/module | State |
|---|---|---|
| `GET /orders` | `orders-compat.ts` | Frontend list response with `items` and `total`; supports common filters and pagination |
| `GET /orders/:id` | `orders-compat.ts` | Flattens Worker order/items/payments response into the frontend Order shape |
| `POST /orders` | `orders-compat.ts` | Adapts frontend `order_type`, resolves tenant default location and maps customer details |
| `POST /orders/:id/items` | `orders-compat.ts` | Adds tenant-owned product lines and updates totals/KOT |
| `DELETE /orders/:id/items/:itemId` | `orders-compat.ts` | Marks removed/voided lines instead of deleting bill history |
| `POST /orders/:id/pay` | `orders-compat.ts` | Accepts frontend multi-tender payments, maps methods and handles cash change; reuses Worker settlement route |
| `GET /orders/:id/offers`, `POST /orders/:id/offer` | `offers-compat.ts` | Evaluates and applies/removes offers on open bills |
| `POST /offers/:id/announce` | `offers-compat.ts` | Sends announcements only to customers with `marketing_opt_in=1`; requires email secrets |
| `GET /reports/me` | `reports-compat.ts` | Adds the staff self-performance response expected by the frontend |
| Private KV media | `media.ts`, `frontend/src/api/media.ts` | Authenticated tenant-scoped upload/download/delete and frontend upload helper |

## Other Worker route families

| Frontend API family | Worker module | State |
|---|---|---|
| Authentication and sessions | `auth-lifecycle.ts`, `password-reset.ts` | Core login/register/refresh/logout, profile, business switching, password change/reset and session routes exist; full contract tests still needed |
| Catalog and AI menu scan | `catalog.ts`, `ai-menu.ts` | Product/category, barcode, bulk and menu extraction routes exist |
| Inventory | `inventory.ts` | Stock, logs, low-stock and adjustments exist |
| CRM | `customers.ts` | Customer CRUD, lookup and loyalty routes exist |
| Tables and kitchen | `tables.ts`, `kitchen.ts` | Table and KDS routes exist |
| Public ordering and offline sync | `public.ts`, `sync.ts` | Public menu, QR ordering and pull/push routes exist |
| Staff operations and access | `staff-ops.ts`, `admin-parity.ts` | Staff, attendance, leave, payroll, roles, permissions, settings and audit routes exist |
| Reports | `reports.ts`, `reports-compat.ts` | Summary, item, staff and wastage reports plus self-performance endpoint |
| Taxes | `taxes.ts` | Tax classes, presets, rate schedules and assignment routes exist |
| Channels and owner requests | `channel-owner-parity.ts`, `owner-watch.ts`, `platform-parity.ts` | Channel/brand, owner watch/request and platform-side resolution routes exist |
| Platform console | `platform-parity.ts` | Business, plan, subscription, owner-request, audit, settings, sessions and platform tax routes exist |
| Email | `email-parity.ts` | Template management, preview, test send, offer announcement and logs exist; automatic event-triggered email parity remains outstanding |
| Integrations and subscriptions | `integrations.ts`, `subscription.ts` | Route modules exist; complete lifecycle and provider contract tests remain outstanding |

## KV-backed private image storage

- Uses the existing `CACHE` KV namespace; no R2 bucket or payment-card setup is required.
- Uploads accept JPEG, PNG and WEBP only, enforce a 10 MB limit, verify file signatures, and namespace objects by tenant.
- Binary data is base64-encoded for KV values and decoded on authenticated reads. KV is suitable for modest image workloads, not large media libraries; observe Cloudflare KV value-size and operation quotas.
- The generic frontend upload helper is available. Existing profile-photo fields still use their legacy data-URL contract; migrating those records and UI consumers remains outstanding.

## Password reset

- Forgot-password and reset-password endpoints are public under `/api/v1/auth`; the public reset router must be mounted before protected auth middleware.
- OTPs are HMAC-hashed, short-lived, single-use and rate-limited; password reset revokes active sessions.
- Email delivery requires `RESEND_API_KEY` and `EMAIL_FROM` Worker secrets.
- Unit tests cover input validation and fail-closed configuration. A real staging email-delivery/reset round trip is still required.

## Remaining release gates

1. Finish the full frontend API method/path inventory, including any calls hidden behind helper functions, and compare request/response schemas, pagination, permissions and error shapes.
2. Add end-to-end contract tests across registration, login, refresh, logout, profile/business switching, catalog, orders, payments, inventory, customers, kitchen, reports, taxes, subscriptions, platform console, owner requests, integrations and public ordering.
3. Verify cross-tenant isolation for every read/write route, including KV media object access, and test role/permission denials.
4. Run the isolated staging smoke workflow and extend it to catalog, order, payment, inventory, customer, kitchen, offline sync and password-reset email/reset flows.
5. Reconcile PostgreSQL and D1 schema plus business data (tenant, product, customer, order, payment, inventory and staff totals). Schema migrations do not copy PostgreSQL records.
6. Migrate legacy profile-photo/data-URL references to the private KV media API where appropriate.
7. Take restorable PostgreSQL and D1 backups and rehearse rollback before any production cutover.

Do not switch production clients to Cloudflare until every gate above is evidenced and the business owner approves the cutover.
