# Cloudflare Migration — Demo Readiness (15 December 2026)

## Current verified state

The `cloudflare-migration` branch contains an isolated Cloudflare Workers API foundation. The latest branch commit at the time this document was written is:

- Commit: `f41e8e484988ce98982455a258fa9b9b6a5d0ff5`
- Pull request: [#19 — Cloudflare migration](https://github.com/melaniUthpala/BIZsuit-master/pull/19)
- Latest GitHub Actions run for that commit: `49643309269`
- Result: **success**

The workflow checks the Worker package's production dependency audit, TypeScript typecheck, and automated tests. A green CI run proves those checks pass; it does not prove that the full application has been migrated or deployed.

## Implemented and tested foundation

- Hono-based Cloudflare Worker entry point with health endpoint, CORS allowlist, trace IDs, security headers, and structured error handling.
- D1 health/degraded-state handling.
- Tenant-scoped D1 query helpers for direct tenant tables and child rows scoped through their parent.
- Exact decimal arithmetic helpers that avoid JavaScript floating-point money calculations.
- Web Crypto HS256 JWT sign/verify primitives with strict algorithm handling, claim validation, access/refresh token separation, and token-pair tests.
- D1-backed business-session validation against session, global-user, tenant, and membership state.
- Owner-scoped session revocation helper.
- Automated tests for health behavior, tenant isolation predicates, decimal arithmetic, JWT validation, session validation, and revocation.

These are foundational modules. They are not yet a complete, route-integrated authentication or POS API.

## Not yet migrated — do not present as complete

- Login, registration, refresh, password reset, business switching, platform-admin authentication, and Hono auth middleware integration.
- Full parity for the existing FastAPI API routers and mobile API contract.
- Complete ORM-to-D1 schema reconciliation and production D1 migrations. The initial SQL migration is intentionally a placeholder; do not apply it to production.
- POS order lifecycle, payments, stock movements, discounts/loyalty, KOT, attendance, leave, payroll, reporting, and offline sync endpoints.
- OCR processing. The existing Python OCR stack and Sinhala language assets cannot be assumed to run unchanged inside Workers.
- Production data migration, live Cloudflare resource creation, secrets, custom domains, deployment, and mobile API URL switch.

## Safe demonstration plan

1. Open the [Cloudflare migration pull request](https://github.com/melaniUthpala/BIZsuit-master/pull/19) and show the isolated branch and change summary.
2. Open the [latest successful CI run](https://github.com/melaniUthpala/BIZsuit-master/actions/runs/49643309269) and show the green checks.
3. In the repository, open `cloudflare-api/src/index.ts` for the Worker entry point.
4. Show the focused implementation and tests:
   - `cloudflare-api/src/lib/tenant-db.ts` and `tenant-db.test.ts`
   - `cloudflare-api/src/lib/jwt.ts` and `jwt.test.ts`
   - `cloudflare-api/src/lib/auth-session.ts` and `auth-session.test.ts`
   - `cloudflare-api/src/lib/decimal.ts` and `decimal.test.ts`
5. Explain that this is the tested migration foundation and that API parity, schema conversion, and deployment are the next milestones.

## Important safety boundary

Keep this work on `cloudflare-migration` until the schema, routes, security checks, and migration tests are complete. Do not merge to `main`, deploy a placeholder schema, change the mobile production API URL, or point production traffic at the Worker yet. PostgreSQL-to-D1 conversion is not a direct database copy, and D1 must enforce tenant isolation explicitly because PostgreSQL row-level security does not carry over automatically.

## Local verification commands

From `cloudflare-api/`:

```bash
npm ci
npm run typecheck
npm test
npm audit --omit=dev --audit-level=high
```

A local Worker preview can be started with `npm run dev` only after the required local D1/KV/R2 bindings are configured. A successful local preview is not a production deployment.
