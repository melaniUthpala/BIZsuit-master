# Build and share the BIZsuit Android APK

When this verified batch is merged to `main`, the **Build Android APK** workflow runs automatically. It performs the staging backend deployment and end-to-end smoke tests first, then builds the APK only if those checks pass. You can also run it manually from Actions. The APK uses the Cloudflare staging Worker; it does not depend on your PC, local Docker backend, or Tailscale Funnel staying online.

## One-click GitHub Actions build

1. Open the repository's **Actions** tab.
2. Select **Build Android APK**.
3. Choose **Run workflow**. Keep the default API URL:
   `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`.
4. Keep `version_code=2` for this next build.
5. Run the workflow and wait. It first:
   - checks Worker TypeScript and unit tests;
   - provisions the isolated staging R2 bucket;
   - applies only pending migrations to staging D1;
   - deploys the staging Worker and configures its JWT secret;
   - verifies Worker and D1 health;
   - tests registration, catalog/product creation, order creation, item add/remove, cash payment, order list/detail, R2 upload/download/delete, cross-tenant R2 isolation, and staging test-account cleanup.
6. Only after all staging checks pass, the Android job builds the signed APK and AAB.
7. Open the completed run and download the `bizsuit-android-2` artifact. Extract the `.apk` and share it privately with Sir.

## Required GitHub Actions secrets

The staging deployment job requires:
- `CLOUDFLARE_API_TOKEN` with Workers Scripts, D1, KV and R2 permissions;
- `CLOUDFLARE_ACCOUNT_ID`;
- `BIZSUIT_JWT_SECRET` (at least 32 characters).

For live password-reset email delivery in staging, also configure:
- `RESEND_API_KEY`;
- `EMAIL_FROM` (a sender address verified with Resend).

If the two email secrets are absent, the workflow warns and the rest of the staging smoke tests and APK build may continue, but password-reset email delivery will remain disabled in staging. Unit tests cover the reset route validation and fail-closed behavior; they do not prove live email delivery.

## Staging boundary

- This review APK points to the isolated staging Worker and staging D1 database, not production.
- Use dedicated staging/demo accounts and data only.
- Do not give Sir production credentials or real customer data in staging.
- Do not switch production clients to Cloudflare until PostgreSQL-to-D1 business-data migration, complete API contract tests, cross-tenant security checks, R2 and password-reset tests, backups and rollback rehearsal are signed off.

## Android signing

The GitHub-hosted workflow creates a temporary release signing key for this one-off review build. The private keystore is deliberately **not uploaded as a public-repository artifact**. If a later APK must install over this review build, configure a persistent signing keystore through protected GitHub Actions secrets before building that update. Otherwise Android may require uninstalling the old review APK before installing a newly signed one.

## Local Docker build

The repository retains `frontend/android-build.sh` for local Docker builds. A local Docker volume can preserve a signing key between builds on that same machine. The local build script accepts a healthy FastAPI or Cloudflare Worker API and checks its `/health` endpoint before building.
