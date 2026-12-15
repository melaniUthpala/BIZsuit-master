# Authentication and session port design

Status: design findings only. No login endpoint is implemented by this document.

## Verified source behavior

Source reviewed on the migration branch:
- `backend/app/core/security.py`
- `backend/app/core/config.py`
- `backend/app/services/auth_service.py`
- `backend/app/services/sessions.py`

The existing service uses:
- JWT with configurable algorithm; the current default is HS256.
- Access token default lifetime: 12 hours.
- Refresh token lifetime: 30 days.
- Token claims include subject, tenant_id, role, staff_id, session id (sid), session version (sv), issued-at, expiry, token type and jti.
- Separate access and refresh token types are enforced.
- Existing password hashes are bcrypt. Password input is UTF-8 encoded and truncated to 72 bytes before bcrypt verification/hashing.
- Python bcrypt `gensalt()` default cost is used; existing hashes carry their cost in the bcrypt hash prefix.
- Global login identities are distinct from tenant memberships. One identity can have multiple business memberships. Login currently selects the earliest active membership; business switching creates a new device session for the selected membership.
- Refresh checks the global user, active membership, device session and tenant session version.
- Individual device revocation is persisted in UserSession and mirrored to Redis. Current access-token revocation cache check fails open when Redis is unavailable; the Cloudflare implementation must not copy that failure mode.
- Business-wide sign-out increments TenantConfig.session_version and revokes sessions.
- Platform accounts are distinct from business accounts and platform role/activity is rechecked on requests.

## Required Cloudflare implementation rules

1. Pin accepted JWT algorithms in code. Never accept an algorithm selected only from an untrusted token header. Verify issuer/audience if and when those values are formally introduced; do not invent claim values.
2. Keep access and refresh token type separation, expiry checks, jti, sid and sv semantics. Verify the existing mobile app's exact token contract before changing claim names or response payloads.
3. Preserve bcrypt hash compatibility for existing users. Do not silently switch to a different password hash or rehash all users without a tested migration path.
4. Measure bcrypt verification under the actual Workers CPU budget before choosing an implementation. Python bcrypt is not Worker-compatible, and a high-cost bcrypt verification may exceed a restrictive Worker CPU budget. Do not lower the bcrypt cost to make tests pass.
5. Any rehash-on-login path must verify the old hash first, use a documented compatible algorithm/cost, and update atomically. If existing bcrypt verification cannot safely fit Worker limits, use an explicitly approved migration/verification service or staged password-reset strategy; do not claim direct compatibility.
6. D1 must be authoritative for device session existence/revocation and tenant session version. KV may cache positive revocation hints but must never be the only source of truth. Fail closed if authoritative session state cannot be checked.
7. Resolve the active membership from D1 using the authenticated global user. Never trust tenant_id, role, staff_id or session version supplied by request body, query string or arbitrary headers.
8. Every business data query must include the authenticated tenant_id, including child rows. Use composite tenant-aware relationships where the schema permits.
9. Password reset codes must be single-use and consumed atomically. KV TTL alone does not prove single-use under concurrent requests; use a D1 conditional update/transaction or Durable Object coordination.
10. Keep login response fields and error behavior compatible with the mobile client. Add contract tests from the actual client API usage before switching its base URL.

## Implemented authentication primitives (not a complete auth service)

- Added Worker WebCrypto HS256 JWT signing and verification with a fixed accepted algorithm, signature validation, expiry/future-issued checks, token-type separation, and the source token claim names.
- Added access/refresh token pair issuance using the source defaults (12-hour access, 30-day refresh) and distinct jti values.
- Added tests for successful verification, tampering, expiry, future-issued tokens, weak secrets, access/refresh confusion, and token lifetimes.
- CI run 49642211163 for commit dc93d57346dc2fe0735b48679564b2bba7e755f0 passed typecheck and unit tests after correcting a TypeScript ArrayBuffer typing issue. A subsequent token-pair test addition is being verified separately.

### D1 session validation primitive

- Added `src/lib/auth-session.ts` to resolve a business access token against `user_sessions`, `global_users`, `tenant_configs`, and the tenant membership row in `users`.
- The lookup binds session ID, global user ID, tenant ID, and staff membership ID from verified JWT claims. It checks active global account, active membership, active tenant, non-revoked business session, unchanged tenant session version, and current role.
- Added ownership-checked single-device revocation using `WHERE id = ? AND user_id = ? AND revoked_at IS NULL`; callers cannot revoke another user's session.
- Unit tests cover successful resolution, missing/mismatched session, revoked sessions, inactive users/memberships, suspended tenant, session-version mismatch, role changes, database failure, and owned-session revocation.
- CI run 49643154788 for the initial D1 session validator commit passed install, production audit, typecheck, and unit tests. The subsequent revocation addition is awaiting its own CI result.
- These are reusable primitives only. They are not yet mounted as Hono middleware or connected to any route. Platform login, lapsed-subscription policy, and login/refresh endpoints remain separate work.

## Not yet implemented

- D1-backed login, registration, refresh rotation, logout, and business switch routes.
- Hono middleware integration for the session validator, platform-user validation, and subscription/lapsed policy.
- bcrypt verification or migration.
- Login, registration, refresh, logout and business-switch endpoints.
- D1 session tables and tenant-safe repository.
- Rate limiting and atomic password-reset consumption.
- Auth contract and cross-tenant isolation tests.

## Release gate

Do not point the mobile app at the Worker until the auth contract, session revocation, tenant isolation and all required route parity tests pass in staging. Existing Python backend remains the rollback path.
