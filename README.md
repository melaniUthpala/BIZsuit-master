# BIZSUIT

**BIZSUIT** is a multi-business POS and business operations application. The mobile client is built with React Native, Expo and TypeScript.

## Current deployment status (18 December 2026)

The repository contains two backend tracks:

- **Legacy/local backend:** Python, FastAPI, PostgreSQL and Redis, with Docker Compose used for local development and migration/reference work.
- **Cloud staging backend:** Cloudflare Workers with Hono, D1 for relational data and KV for the current staging media/cache implementation.

The Android review build currently targets the Cloudflare **staging** API. GitHub Actions run **#30** (run ID `50217961548`) completed successfully and produced both an APK and an Android App Bundle (AAB). This confirms the staging build pipeline, not production readiness.

Staging API base: `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`

## Verified staging scope

The successful staging end-to-end run covered registration/login, product and category operations, order creation and updates, cash payment/invoice flow, media upload/download/delete through KV, tenant isolation for media, and test-data cleanup.

The staging backend is hosted remotely. The developer's PC, local Docker services and Tailscale tunnel do not need to remain online for the deployed staging API or its APK to work.

## Important production boundary

**Do not treat the current APK or staging Worker as a production release.** The following remain release blockers:

- Complete and independently verify PostgreSQL-to-D1 schema and data migration.
- Reconcile all tenant records and financial, inventory, loyalty and payroll totals after migration.
- Prove production backup, restore and rollback procedures.
- Complete endpoint-by-endpoint mobile/API contract validation and remaining provider workflows.
- Configure and verify production secrets, email delivery and operational monitoring.
- Obtain business-owner approval before changing the production API endpoint.

The existing FastAPI/PostgreSQL stack must not be deleted until migration, reconciliation and rollback are proven.

## Main application areas

- POS billing, orders and payment-method recording
- Products, categories and inventory
- Restaurant tables, kitchen and public ordering
- Customers, staff, roles and business settings
- Reports, attendance, leave and payroll workflows
- Platform and subscription administration

Feature presence in the repository is not, by itself, proof that every workflow has passed end-to-end testing.

## Billing and payment notes

- New bills are tax-free in the current documented billing behaviour; historical tax fields and invoice snapshots remain for compatibility.
- Cash/Card/Other/Credit selections are payment recording workflows unless a separately configured and verified payment provider is used.
- Public QR ordering is currently documented as counter-payment only.
- Tax-free billing is not a statement of legal tax compliance. Businesses must confirm their local invoicing obligations before live use.

## Development and deployment

Use the Cloudflare Worker/D1/KV staging workflow for current remote staging tests and the GitHub Actions Android build workflow for review APK/AAB artifacts. The legacy Docker/FastAPI instructions elsewhere in this repository describe the local/legacy backend track; they are not the current staging deployment path.

For the current Android review workflow, see [Android APK build](./docs/ANDROID_APK_BUILD.md). For migration and production gating, see [Cloudflare migration and cutover](./docs/CLOUDFLARE_MIGRATION_AND_CUTOVER.md) and [production cutover](./cloudflare-api/PRODUCTION_CUTOVER.md).
