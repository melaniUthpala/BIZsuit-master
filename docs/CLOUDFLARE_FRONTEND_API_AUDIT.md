# Cloudflare frontend API compatibility audit

This is a route-coverage checklist, not a statement that the Worker is already a drop-in replacement for FastAPI.

## Implemented in Cloudflare Worker

| Frontend API family | Worker coverage |
|---|---|
| Authentication | Login/session lifecycle and password reset routes exist; verify full profile/business switching/session management contract separately |
| Catalog | Categories, products, barcode, bulk operations |
| Orders | Core order, payment, kitchen and item actions |
| Inventory | Stock, low-stock and adjustment APIs |
| Customers / CRM | Customer CRUD and loyalty |
| Tables | Table CRUD and assignment |
| Kitchen | KDS ticket operations |
| Offers | Offer CRUD/evaluation and offline redemption |
| Public ordering | Public menu, QR table lookup and online order submission |
| Offline sync | Pull/push with tenant-scoped snapshots |
| Reports | Summary, items, staff and wastage |
| Staff operations | Attendance, leave and payroll self-service |
| Admin/access | Staff CRUD, roles, permissions, audit, modules and settings routes added in the parity batch |\n| Sales channels / brands | Tenant-scoped channel list/menu/update/secret rotation and brand CRUD added in the channel parity batch |\n| Owner requests | Business-owner request list/create added; platform-side inbox/resolve remains outstanding |
| Customer email | Template CRUD, preview, test send and delivery logs added in the parity batch |
| Private media | Tenant-scoped authenticated R2 upload/download/delete routes added; R2 binding must be provisioned |

## Not yet drop-in complete / requires separate implementation or verification

- Platform console (frontend/src/api/platform.ts) and platform-super-admin APIs.
- Owner watch and owner request lifecycle (frontend/src/api/owner.ts).
- Full tax-class, preset, scheduled-rate and bulk tax assignment APIs (frontend/src/api/taxes.ts).
- Platform-side owner-request inbox and resolution workflow.\n- Full platform console and super-admin API family.
- Subscription/payment requests, plan changes, platform offers and renewal flows.
- AI menu extraction (/ai/menu/extract).
- Profile photo, change password, account deletion, multi-business list/switch/create and all session endpoints must be compared with the current Worker auth routes.
- Automated transactional/campaign email events; this batch implements template management and manual test-send only.
- Existing object/media migration and references embedded in product/customer/profile records.
- Any endpoints outside the audited frontend API modules.

## Required release gate

Before changing a production API URL, run a route-by-route contract test for every API method called by the frontend, including request/response shape, permissions, tenant isolation, error codes, pagination, date/timezone handling and offline retry/idempotency. A route existing is not sufficient proof of compatibility.
