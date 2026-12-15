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