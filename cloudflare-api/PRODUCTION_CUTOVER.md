# Production cutover plan

**Status: NOT APPROVED / NOT COMPLETED — 18 December 2026**

The current Cloudflare Worker is a staging deployment. The successful staging APK/AAB build does not authorize production traffic or data migration.

## Current staging reference

- Worker: `bizsuit-api-staging`
- API: `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`
- Relational store: staging D1 database `bizsuit-staging-db`
- Staging media/cache implementation: KV
- Verified build: GitHub Actions run #30, ID `50217961548`

Keep production resources separate. Do not reuse staging secrets, D1 database or KV namespace for production.

## Preconditions

- [ ] Complete and review ORM/Alembic/D1 schema reconciliation.
- [ ] Produce a repeatable PostgreSQL export → D1 import pipeline.
- [ ] Validate tenant row counts, relationships, exact monetary totals, stock, loyalty, attendance and payroll.
- [ ] Verify that all required API routes and mobile contracts are covered.
- [ ] Decide and document handling of legacy password hashes and session invalidation.
- [ ] Configure production email and any external provider integrations; prove delivery with controlled tests.
- [ ] Establish production D1/KV resources, secrets, monitoring, retention and access policies.
- [ ] Take a production backup and verify a restore into an isolated environment.
- [ ] Rehearse rollback to the existing FastAPI/PostgreSQL deployment.
- [ ] Obtain written business-owner approval.

## Cutover sequence (only after approval)

1. Freeze schema changes and take a verified PostgreSQL backup/snapshot.
2. Export and import data using the reviewed migration tool.
3. Reconcile all counts, tenant boundaries and financial/inventory/payroll totals.
4. Run production smoke tests against the isolated candidate.
5. Apply the approved mobile/API endpoint change in a controlled release.
6. Monitor errors, latency, authentication, order/payment integrity and tenant isolation.
7. If acceptance criteria fail, execute the rehearsed rollback and reconcile any writes made during the cutover window.

## Rollback principles

- Preserve the original PostgreSQL database and FastAPI deployment until the rollback window is formally closed.
- Never perform a destructive migration without a verified restorable backup.
- Define how writes made after cutover are captured and reconciled before attempting rollback.
- Record operator, timestamp, commit, migration version, backup identifier and validation results.

## Media storage note

The verified staging workflow uses KV for modest tenant-scoped media operations. Older design documents mention R2 as a possible future storage target. Do not claim R2 is provisioned or part of the current staging path unless its binding, bucket, permissions, copy process and restore procedure have been independently verified.
