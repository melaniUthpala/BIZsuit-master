# Build and share the BIZsuit Android APK

The **Build Android APK** GitHub Actions workflow runs automatically when relevant Cloudflare API or frontend changes are merged to `main`. It deploys and verifies the isolated staging backend first, then builds the APK only if the staging smoke tests pass. You can also run the workflow manually from the Actions tab.

## What the workflow does

1. Checks Cloudflare Worker TypeScript, unit tests and the staging smoke script.
2. Uses the existing isolated staging KV namespace for private media; no R2 bucket provisioning is needed.
3. Applies only pending migrations to staging D1.
4. Deploys the staging Worker and configures its JWT secret.
5. Verifies Worker and D1 health.
6. Tests registration, catalog/product creation, order creation, item add/remove, cash payment, order list/detail, KV-backed image upload/download/delete, cross-tenant media isolation and staging test-account cleanup.
7. Builds the signed Android APK and AAB only after those tests pass.

After the workflow finishes successfully, open the run and download the `bizsuit-android-N` artifact (where N is the automatically incremented Android version code). Extract the `.apk` and share it privately with Sir.

## Required GitHub Actions secrets

The staging deployment job requires:
- `CLOUDFLARE_API_TOKEN` with Workers Scripts, D1 and KV permissions;
- `CLOUDFLARE_ACCOUNT_ID`;
- `BIZSUIT_JWT_SECRET` (at least 32 characters).

For live password-reset email delivery in staging, also configure:
- `RESEND_API_KEY`;
- `EMAIL_FROM` (a sender address verified with Resend).

If the two email secrets are absent, the workflow warns and the rest of the staging smoke tests and APK build may continue, but password-reset email delivery remains disabled in staging. Unit tests cover reset-route validation and fail-closed behavior; they do not prove live email delivery.

## Staging boundary

- The review APK points to the isolated staging Worker and staging D1 database, not production.
- Use dedicated staging/demo accounts and data only.
- The APK works while your PC is off because the API runs on Cloudflare.
- Do not give Sir production credentials or real customer data in staging.
- Do not switch production clients to Cloudflare until PostgreSQL-to-D1 business-data migration, complete API contract tests, cross-tenant security checks, R2 and password-reset tests, backups and rollback rehearsal are signed off.

## Android signing

The GitHub-hosted workflow creates a temporary release signing key for this one-off review build. The private keystore is deliberately **not uploaded as a public-repository artifact**. If a later APK must install over this review build, configure a persistent signing keystore through protected GitHub Actions secrets before building that update. Otherwise Android may require uninstalling the old review APK before installing a newly signed one.

## Local Docker build

The repository retains `frontend/android-build.sh` for local Docker builds. A local Docker volume can preserve a signing key between builds on that same machine. The local build script accepts a healthy FastAPI or Cloudflare Worker API and checks its `/health` endpoint before building.
