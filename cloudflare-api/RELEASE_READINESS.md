# BIZsuit release readiness

**Last verified: 18 December 2026**

## Release classification

<badge>Staging review build — not production</badge>

GitHub Actions run #30 (`50217961548`) passed the current staging end-to-end workflow and generated Android APK and AAB artifacts. The artifacts target the Cloudflare staging API.

## Verified release pipeline

- Cloudflare staging Worker/Hono API and D1 schema deployment.
- Staging end-to-end checks for authentication, catalog, orders, cash payment/invoice and KV media.
- Cross-tenant media isolation checks.
- Android build using Android API 37.
- APK and AAB artifact generation.

## Required before production

- [ ] Complete ORM-to-Alembic-to-D1 schema reconciliation.
- [ ] Implement and verify PostgreSQL snapshot export and D1 import.
- [ ] Reconcile per-tenant row counts and financial, inventory, loyalty, attendance and payroll totals.
- [ ] Verify backup integrity and rehearse restore.
- [ ] Rehearse rollback to the existing backend.
- [ ] Complete mobile/API contract tests for all production-used workflows.
- [ ] Configure and test production email/provider integrations.
- [ ] Verify production secrets, access controls, observability and incident procedures.
- [ ] Provision production Cloudflare resources separately from staging.
- [ ] Obtain business-owner approval and schedule a controlled API endpoint cutover.

## Release rules

1. Keep staging and production databases, KV namespaces, credentials and API URLs separate.
2. Do not copy real production data into staging.
3. Do not remove the FastAPI/PostgreSQL backend until migration and rollback are proven.
4. Do not label the current APK/AAB as a production release.
5. Record the workflow run, commit, artifact checksum and test evidence for each release candidate.

## Current evidence

- Workflow: https://github.com/melaniUthpala/BIZsuit-master/actions/runs/50217961548
- API: `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`
- Android build guide: [`../docs/ANDROID_APK_BUILD.md`](../docs/ANDROID_APK_BUILD.md)
