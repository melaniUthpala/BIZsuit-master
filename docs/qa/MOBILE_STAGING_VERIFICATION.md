# BIZsuit mobile staging verification

Date: 18 December 2026

## Scope and release boundary

The review APK targets the isolated Cloudflare staging Worker and staging D1/KV resources. It is not a production release. Keep the legacy FastAPI/PostgreSQL/Redis source and production data intact until migration reconciliation, backups and rollback are signed off.

## Verification matrix

| Workflow | Required positive test | Required negative / recovery test | Evidence to retain |
|---|---|---|---|
| Authentication | Register, sign in, refresh session, switch business | Wrong password, expired session, unauthorized tenant access | API response + screen recording |
| Billing / invoice | Add 2+ products, verify each line extension and subtotal/total, cash payment, reopen invoice | Partial payment, discount, voided line, repeat submit | Saved order JSON and invoice screenshot |
| Delivery | Select Delivery, enter customer name, valid phone and address, save and reopen | Missing name, missing/invalid phone, blank address | Validation screenshot + order payload |
| Offline bill | Go offline, create a bill, force-close/reopen, restore network, sync once | Retry same queued ID and verify exactly one server order | Outbox before/after + server order ID |
| Kitchen | Send a kitchen-enabled bill, see KOT, move New → Preparing → Ready → Served | Poll error, permission denial, cancelled ticket | KOT API response and screen capture |
| Tables | Create table, open bill, see occupied, close bill, see free | Duplicate table number, delete occupied table | Table API response and screen capture |
| Menu photo import | Upload clear JPEG and PNG, review rows, edit price, import | Offline upload, unsupported/corrupt image, >10 MB image | Upload response, parsed rows, created products |
| Orders | Search, filter, open details, cancel permitted unpaid bill | Paid/closed bill cancellation and unauthorized role | API response + UI capture |

## Data integrity assertions

- Every bill's line total equals unit price multiplied by quantity, after item-level adjustments.
- Subtotal equals the sum of billable item lines; void/removed lines are excluded.
- Total equals subtotal minus discounts plus applicable tax; don't assume local preview is authoritative.
- A client-generated offline bill ID is idempotent: repeated sync must return the same order, not create another.
- A successfully synced bill that has kitchen-enabled items must create exactly one KOT and appear in Kitchen.
- A table remains occupied while any active bill remains on it; it becomes free only after the last active bill is closed.
- No tenant can read or mutate another tenant's tables, orders, KOTs, customers or media.

## Test execution rule

Run the frontend typecheck and test suite, Cloudflare Worker typecheck/tests, staging deployment health checks and expanded staging end-to-end suite before publishing a new APK. A passing APK build alone proves packaging, not all mobile workflows. Do not merge a red check or call the application production-ready without device-level verification of this matrix.
