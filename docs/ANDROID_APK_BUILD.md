# Build and share the BIZsuit Android APK

This repository already contains a signed Android release build pipeline. It uses the existing FastAPI + PostgreSQL backend contract; the Cloudflare Worker is **not** the mobile app's production API yet.

## 1. Configure a reachable API first

The APK cannot use `localhost`, `10.0.2.2`, or a developer's private emulator address. Set the real API URL in the repository-root `.env` file:

```dotenv
APK_API_URL=https://YOUR-REAL-BIZSUIT-API-DOMAIN/api/v1
APP_VERSION_CODE=1
```

Replace the example with the actual deployed BIZsuit API URL. Before building, open `https://YOUR-REAL-BIZSUIT-API-DOMAIN/health` and confirm the response reports `status: "ok"`, `checks.database: "ok"`, and a version. The Android build script performs this check itself and stops if the API is unreachable, the database is unhealthy, or the URL points to the incomplete Cloudflare Worker.

For a same-Wi-Fi demonstration only, the URL may use the host PC's LAN address, for example `http://192.168.1.20:8000/api/v1`. The Android phone and API host must remain on the same network. Do not use this LAN option if Sir will install the APK somewhere else. On Windows, run `ipconfig` and use the **IPv4 Address** under the active Wi-Fi/Ethernet adapter (not the Docker virtual adapter); make sure Windows Firewall allows inbound TCP port 8000. Example: `APK_API_URL=http://192.168.1.20:8000/api/v1`.

## 2. Build the APK on Windows / macOS / Linux

Install Docker Desktop (Windows users should enable the WSL 2 engine), open PowerShell/Terminal in the repository root, and run:

```powershell
docker compose --profile android build android-build
docker compose --profile android run --rm android-build
```

The build creates:

- `dist/bizsuit-2.0.0.apk` — install this on Android and share it with Sir.
- `dist/bizsuit-2.0.0.aab` — Google Play upload artifact.

The first build downloads Android SDK packages and Gradle dependencies, so it takes longer. Later builds reuse the Docker Gradle cache and signing-key volumes.

## 3. Install and smoke-test before sending

1. Copy the APK to an Android phone and install it (allow installation from that file source when Android asks).
2. Open BIZsuit. On the login screen, expand **Server** and verify the server address is the intended API.
3. Tap **Test & save**. It must show a successful BIZsuit connection.
4. Sign in using an actual demo/business account that exists on that API, or register a dedicated demo business.
5. Test at least: sign-in, dashboard load, product list, create a test bill, record a test payment, reports, and sign-out. Use clearly marked demo data only.
6. If the app is for Sir's review, send the APK plus the demo login details through a private channel. Never send production credentials.

## 4. Protect the Android signing key

The first Docker build creates a release keystore in the persistent `android_keystore` volume. Back it up after the first successful build:

```powershell
docker compose --profile android run --rm android-build backup-keystore
```

This copies `release.jks` and `keystore.properties` into `dist/`. Store those two files securely and **do not send them with the APK or commit them to Git**. Future APK updates must use the same keystore or Android will refuse to install them over the previous version.

Increase `APP_VERSION_CODE` in the root `.env` for each later release.

## Release boundary

A successful APK build does not mean the Cloudflare migration is production-ready. Keep the mobile app on the verified FastAPI API until full Worker contract parity, schema/data migration, and staging sign-off are complete. The APK's API URL must point to a reachable, healthy FastAPI deployment with a working database.
