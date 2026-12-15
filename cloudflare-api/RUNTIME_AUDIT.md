# API Runtime and Middleware Audit

Source: backend/app/main.py on main.

## Global API routing
- All 23 imported API routers are mounted under the common prefix `/api/v1`.
- The health endpoint is `/health` (outside the API prefix).
- Development-only OpenAPI docs are exposed at `/docs`; production disables docs and Redoc.

## Runtime behavior to preserve
- Startup validates production configuration.
- Startup may launch an email worker and subscription scheduler as asyncio background tasks, controlled by EMAIL_WORKER_ENABLED and JOB_SCHEDULER_ENABLED; shutdown signals and waits for tasks.
- The health endpoint checks PostgreSQL and Redis separately. In the Worker design, readiness must check D1; cache degradation should not incorrectly mark the relational database unavailable.
- Middleware assigns/accepts X-Trace-ID, returns it in response headers, logs requests, and sets X-Content-Type-Options, X-Frame-Options, and Referrer-Policy.
- GZip middleware compresses responses of at least 1024 bytes.
- CORS origins are configuration-driven; allowed methods are GET, POST, PUT, DELETE, PATCH, OPTIONS; allowed headers include Authorization, Content-Type, X-Trace-ID, X-BIZsuit-Signature; exposes X-Trace-ID, X-Total-Count, X-Counts.
- Error responses use a structured success:false/error object. Validation errors include a field and details; unhandled errors include a trace ID.

## Worker implementation notes
- Mount route groups under `/api/v1` to avoid breaking the mobile app's existing URL contract.
- Implement trace IDs and security headers in Hono middleware; preserve client-visible error shape where feasible.
- Configure CORS from an explicit allowlist rather than wildcard credentials. The current Worker scaffold's wildcard CORS is only a temporary development default and must be tightened before production.
- Replace asyncio email and subscription background tasks with Cloudflare-native scheduled/queued work. Do not start long-running work after returning a Worker response.
- Keep `/health` separate from `/api/v1`; check D1 with a minimal query and report optional service degradation distinctly.
- Reproduce gzip only if platform behavior or client needs require it; verify response behavior with actual mobile requests.

This is a runtime inventory. It does not claim that any of these middleware or route behaviors have been ported yet.

## Direct authentication, session and offline-sync source review

Source files read directly from main: `backend/app/core/security.py`, `backend/app/core/tenant.py`, `backend/app/api/auth.py`, `backend/app/services/auth_service.py`, `backend/app/services/sessions.py`, and `backend/app/api/sync.py`. The order API/service source was also inspected for transaction behavior.

### Authentication contract to preserve
- Login supports email or phone and verifies bcrypt password hashes (password bytes are truncated to bcrypt's 72-byte limit). A constant-time-ish dummy bcrypt check is used for unknown/inactive accounts.
- Global login identity is separate from tenant membership. One global user can have memberships in multiple businesses; login currently selects the earliest active membership, while explicit business switching issues a session for a selected membership.
- Business access tokens include user id, tenant id, role, staff membership id, device session id and tenant session version. Refresh tokens are separate and have a refresh type.
- Business requests re-check tenant config, session version, Redis revocation cache and subscription lock. Platform admin requests re-check the current global user's active/platform role on every request.
- Existing passwords use bcrypt; replacing this with an incompatible hash would lock out current users. Plan a compatible verifier or tested rehash-on-login.
- Registration creates the vendor, global user, tenant membership, tenant config, main location, business settings, default sales channels, roles, tax classes, trial subscription and device session as one logical workflow.
- Password reset currently uses a 6-digit code in Redis with a 10-minute TTL and email delivery. D1/Worker design must provide atomic single-use consumption and avoid revealing whether an account exists.

### Session revocation finding

The current Redis fast revocation check explicitly fails open if Redis is unavailable; whole-business session_version is a second line of defence, but individual-device revocation depends on Redis for immediate access-token rejection (refresh still checks the database session row). The proposed Worker design must not reproduce this fail-open behavior: authoritative revocation state must be checked in D1 or an equivalent strongly coordinated mechanism, with KV only as a disposable accelerator.

### Tenant context finding

Current tenant DB selection is derived from tenant_id in a verified token and the global TenantConfig record. PostgreSQL then applies SET LOCAL ROLE and app.current_tenant_id on every transaction. D1 has no equivalent RLS/session role, so every repository query and mutation must explicitly bind authenticated tenant_id; route input must never override it.

### Offline sync and POS integrity
- Sync pull uses each row's updated_at cursor with a five-second overlap, returning settings, channels, categories, products/variants, tables, brands, customers and the full tax-class/rate set.
- Sync push accepts up to 200 orders per request, requires client-generated order IDs, and processes each order in a nested transaction so one bad order does not roll back the rest. It is designed for safe retries/idempotency.
- Offline bills are not retroactively auto-discounted when synced; payment permissions are checked before accepting payments in a pushed order.
- POS settlement uses Decimal arithmetic in Python, records payments, calculates cash change, finalizes invoice numbering, releases tables, deducts stock exactly once, records offer redemptions, updates loyalty balances and queues customer emails.
- Order item removal is a void/remove status transition, not a physical delete. Cancellation returns stock and reverses redemption/loyalty effects. These behaviors must be preserved in transactional D1/Worker logic.
- The API serializes many monetary values as JSON numbers for mobile compatibility. Internally the Worker must retain exact decimal representation and only format/serialize at the API boundary.

### Migration implications

The Worker must not treat KV as authoritative for one-time reset codes, payment/stock state, counters, tenant status, or individual session revocation. Use D1 transactions and, where concurrent coordination cannot be safely handled by D1 alone, evaluate Durable Objects. Every sync write must remain idempotent and tenant-scoped. The current source review is not a completed implementation or API-parity test.
