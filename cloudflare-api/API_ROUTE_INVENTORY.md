# Backend API Route Inventory for Cloudflare Port

Source: backend/app/api/*.py on main. Paths below are router-local paths; retain each router's prefix from backend/app/main.py when implementing the final URL. This inventory records the route decorators, not request/response contracts or authorization semantics.

## Routes by module

### access.py
GET /access/me; GET /access/permissions; GET /roles; POST /roles; PUT /roles/{key}; POST /roles/{key}/reset; DELETE /roles/{key}; GET /audit

### admin.py
GET /settings; PUT /settings; GET /modules; PUT /modules; GET /channels; GET /channels/{code}/menu; PUT /channels/{code}; POST /channels/{code}/rotate-secret; GET /brands; POST /brands; PUT /brands/{brand_id}; GET /staff; POST /staff; PUT /staff/{staff_id}

### ai.py
POST /menu/extract; POST /upload-menu

### attendance.py
POST /punch-in; POST /punch-out

### auth.py
POST /register; POST /login; POST /refresh; GET /me; POST /delete-account; POST /forgot-password; POST /reset-password; GET /businesses; POST /switch-business; POST /businesses; PUT /profile-photo; POST /change-password; POST /logout; GET /sessions; DELETE /sessions/{session_id}

### catalog.py
GET /categories; POST /categories; PUT /categories/{category_id}; DELETE /categories/{category_id}; GET /products; GET /products/by-barcode/{code}; GET /products/{product_id}; POST /products; PUT /products/{product_id}; DELETE /products/{product_id}; POST /products/{product_id}/barcode; POST /bulk-import; GET /products/{product_id}/history; POST /products/{product_id}/history/{version}/restore; POST /products/bulk

### crm.py
GET /customers; GET /customers/lookup; POST /customers; PUT /customers/{customer_id}; GET /customers/{customer_id}

### email.py
GET /status; GET /templates; PUT /templates/{key}; DELETE /templates/{key}; POST /templates/{key}/preview; POST /templates/{key}/test; GET /logs

### integrations.py
POST /{channel}/orders/{tenant_id}

### inventory.py
GET /low-stock; GET /logs; POST /adjust; POST /receive

### kitchen.py
GET /tickets; PUT /tickets/{kot_id}/status; GET /kds/orders; PUT /kds/orders/{kot_id}/status

### leave.py
PATCH /{request_id}

### offers.py
PUT /{offer_id}; PUT /{offer_id}/active; POST /evaluate; POST /{offer_id}/announce

### orders.py
GET /{order_id}; POST /{order_id}/items; DELETE /{order_id}/items/{item_id}; POST /{order_id}/pay; GET /{order_id}/offers; POST /{order_id}/offer; POST /{order_id}/accept; POST /{order_id}/reject; POST /{order_id}/cancel; POST /{order_id}/transfer; PUT /{order_id}/customer; POST /{order_id}/items/status; POST /{order_id}/items/void; POST /{order_id}/items/comp; POST /{order_id}/items/move; POST /{order_id}/merge; PUT /{order_id}/details; POST /{order_id}/payment-claim/confirm; POST /{order_id}/payment-claim/reject

### owner.py
GET /watch; GET /watch/events; GET /requests; POST /requests

### payroll.py
PATCH /{entry_id}

### platform.py
GET /me; GET /overview; GET /businesses; GET /businesses/{business_id}; POST /businesses; PUT /businesses/{business_id}; POST /businesses/{business_id}/reset-owner-password; POST /businesses/{business_id}/subscriptions; POST /businesses/{business_id}/quote; GET /plans; POST /plans; GET /tax/presets; POST /tax/presets; POST /tax/presets/{key}/rates; GET /audit; POST /businesses/{business_id}/demo; POST /businesses/{business_id}/development; GET /subscription-offers; POST /subscription-offers; PUT /subscription-offers/{offer_id}; GET /subscription-requests; POST /subscription-requests/{request_id}/approve; POST /subscription-requests/{request_id}/reject; GET /businesses/{business_id}/sessions; POST /businesses/{business_id}/sign-out; POST /sessions/{session_id}/revoke; GET /settings; PUT /settings; GET /jobs; POST /jobs/subscription-check; GET /businesses/{business_id}/orders; POST /businesses/{business_id}/orders/archive; POST /businesses/{business_id}/orders/unarchive; POST /businesses/{business_id}/orders/delete; GET /owner-requests; POST /owner-requests/{request_id}/resolve

### public.py
GET /{tenant_id}/menu; GET /{tenant_id}/tables/{table_id}; POST /{tenant_id}/orders; POST /{tenant_id}/orders/{order_id}/payment-claim; GET /{tenant_id}/orders/{order_id}

### reports.py
GET /summary; GET /items; GET /wastage; GET /staff; GET /me

### subscription.py
POST /quote; POST /requests

### sync.py
POST /pull; POST /push

### tables.py
PUT /{table_id}; DELETE /{table_id}

### taxes.py
GET /presets; PUT /{class_id}; POST /{class_id}/rates; DELETE /{class_id}/rates/{rate_id}; POST /assign

## Porting priorities and cautions

- Authentication/session lifecycle, tenant switching, and platform/admin separation must be ported before business routes.
- Orders, payments, inventory adjustments, stock deduction, merge/transfer, and offline push require transaction/idempotency design; avoid parallel writes that can duplicate sales or stock movements.
- Public QR ordering and channel integrations are unauthenticated or externally authenticated surfaces; validate signatures, tenant IDs, table ownership, and rate limits explicitly.
- Staff self-service attendance/leave/payroll and role permissions need explicit authorization tests.
- Owner watch/events and platform jobs may rely on polling, streaming, or background schedulers; inspect their implementations before mapping to Worker requests, Durable Objects, Queues, or Cron.
- AI menu extraction and uploads depend on OCR/image libraries and need a separate runtime/service design; do not claim these are ported by the basic Worker.
- This list does not include HTTP methods, payload schemas, response shapes, dependencies, rate limits, or all route prefixes. Those require per-router source review before implementation.

## Cloudflare implementation mapping — 2026-12-17

The following route families have Worker implementations in the consolidated parity branch. This is a source-level inventory; it does not replace endpoint-by-endpoint frontend contract and staging tests.

| Backend family | Worker implementation |
|---|---|
| auth, business membership, sessions, password reset | `auth-lifecycle.ts`, `password-reset.ts`, auth/session libraries |
| access, roles, staff, audit, settings, modules | `admin-parity.ts`, `staff-ops.ts` |
| catalog, products, categories, barcode, bulk import, history | `catalog.ts` |
| CRM, inventory, orders/payments/KOT, tables, kitchen | `customers.ts`, `inventory.ts`, `orders.ts`, `tables.ts`, `kitchen.ts` |
| public QR ordering and offline sync | `public.ts`, `sync.ts` |
| reports | `reports.ts` |
| attendance, leave and payroll | `staff-ops.ts` |
| offers and tax classes | `offers.ts`, `taxes.ts` |
| channels, brands and owner requests | `channel-owner-parity.ts` |
| owner watch report and event timeline | `owner-watch.ts` (owner-role only) |
| email templates, preview, test send and logs | `email-parity.ts` |
| platform admin and subscription lifecycle | `platform-parity.ts`, `subscription.ts` |
| AI menu extraction and legacy upload alias | `ai-menu.ts` |
| private media | `media.ts` |

### Explicitly not complete
- Inbound `POST /integrations/{channel}/orders/{tenant_id}` is not ported. It needs HMAC verification, rate limiting, replay/idempotency handling and parity for order creation, stock deduction and prepaid settlement.
- Automated event-driven email delivery (receipts, welcome, loyalty, offer announcements and reminders) is not wired. Test-send is not proof of transactional delivery.
- Permanent platform-side bill deletion remains disabled until stock, loyalty, payment, KOT, customer and offer reversals are implemented and reconciled.
- The legacy `/ai/upload-menu` alias is present, but Worker AI currently accepts JPEG/PNG/WEBP; backend OCR also supports HEIC. HEIC parity remains open.
- The route inventory above is not evidence that every payload, status code, query filter, response shape or authorization rule is identical. Run the staging contract checklist before cutover.


### Aggregator integration
- `POST /api/v1/integrations/:channel/orders/:tenantId` — public HMAC-SHA256 signed inbound order intake for SWIGGY, ZOMATO, ONDC, MAGICPIN and OTHER. Requires configured tenant channel secret and KV rate-limit binding. Duplicate external order IDs are protected by a unique tenant/channel index. Unpaid orders only; prepaid settlement is explicitly rejected pending full billing parity.
