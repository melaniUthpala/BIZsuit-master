# Build and share the BIZsuit Android APK

The GitHub Actions Android build now targets the isolated Cloudflare staging Worker by default. The APK does not depend on a developer PC, Docker backend, or Tailscale Funnel remaining online.

## GitHub Actions build

1. Open the repository's **Actions** tab.
2. Select **Build Android APK**.
3. Choose **Run workflow**. The default API URL is `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`.
4. Keep `version_code=2` for this next build.
5. Wait for the workflow to finish successfully.
6. Open the completed run and download the `bizsuit-android-2` artifact. It contains the signed `.apk` and `.aab`.
7. Extract the APK and share that APK privately with Sir.

The workflow checks the staging Worker health endpoint before building. The build script accepts the Cloudflare Worker health response only when both `status=ok` and `database=ok`.

## Important staging boundary

- This build points to the staging Worker and staging D1 database, not the production database.
- Use a dedicated staging/demo account and demo records.
- The APK can be installed and used while your PC is off because the API runs on Cloudflare.
- Do not give Sir production credentials or real customer data in the staging environment.
- Do not switch the APK to a production Worker until PostgreSQL-to-D1 business-data migration, full route contract tests, cross-tenant security tests, R2 and password-reset staging tests, backups and rollback rehearsal are signed off.

## Android signing

The GitHub-hosted workflow creates a temporary release signing key for this one-off review build. The private keystore is deliberately **not uploaded as a public-repository artifact**. If a later APK must install over this review build, configure a persistent signing keystore through protected GitHub Actions secrets before building that update. Otherwise Android may require uninstalling the old review APK before installing a newly signed one.

## Local Docker build

The repository also retains `frontend/android-build.sh` for local Docker builds. A local Docker volume can preserve the signing key between builds on that same machine. The local build script checks the selected API's `/health` endpoint before it builds.
