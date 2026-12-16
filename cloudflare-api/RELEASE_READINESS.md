# BIZsuit release readiness — 16 December 2026

## Verified
- Cloudflare API checks run #99 on `main` passed after updating the workflow actions to Node 24-compatible releases.
- Cloudflare API checks run #98 passed after the attendance duplicate-shift and payroll deduction validation changes.
- Backend Tests run #22 and Frontend TypeScript run #48 are the latest successful runs visible in Actions at this review.
- The Worker package currently runs dependency audit, TypeScript typecheck, local D1 migration execution, and Vitest unit tests in CI.

## Release blockers — do not cut over production yet
1. The mobile app is still configured for the existing FastAPI API contract. `frontend/src/store/prefs.ts` defaults to `http://10.0.2.2:8000/api/v1` on native builds and same-origin `/api/v1` on web. Do not change `EXPO_PUBLIC_API_URL` to the Worker until route parity and authentication are complete.
2. The Worker currently mounts catalog, inventory, orders, customers, staff operations, and reports routes. It does not yet provide the complete existing authentication lifecycle (login, registration, refresh, password reset, business switching), platform/admin APIs, public QR ordering, full KOT/table flows, offline sync, or OCR/email workflows.
3. The existing frontend API client still calls the FastAPI contract (for example `/crm/customers`, legacy reports query names, and existing auth endpoints). The Worker route shapes and response envelopes are not yet proven compatible with those screens.
4. The D1 schema and routes still need a complete ORM/Alembic reconciliation and route-level integration tests against a fresh D1 database. A passing migration/typecheck/unit-test workflow is not proof of application-level compatibility.
5. Backend Tests #22 and Frontend TypeScript #48 predate the latest CI workflow action updates. Re-run them after the next corresponding backend/frontend source changes and before release.

## Safe next sequence
1. Keep the current FastAPI production API unchanged.
2. Complete the Worker auth/session lifecycle and schema reconciliation.
3. Add contract tests comparing every Worker route with the frontend API client.
4. Add cross-tenant tests for every route and transactional tests for payments, stock, orders, and offline sync.
5. Deploy a staging Worker, configure real D1/KV/secrets and allowed origins, then run end-to-end mobile tests.
6. Only after staging passes, plan backup, data migration, rollback, and API URL cutover.

**Release decision:** Not production-ready for Cloudflare cutover yet. The existing FastAPI application remains the production backend until all release gates above pass.
