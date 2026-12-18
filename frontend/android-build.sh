#!/usr/bin/env bash
# Builds BIZsuit for Android inside Docker. Output: /out/bizsuit-<version>.apk and .aab
#
# Signing: a release keystore is created on first run and kept in the "android_keystore" Docker volume.
# BACK IT UP (docker compose --profile android run --rm android-build backup-keystore) — every future
# update must be signed with the same key or phones will refuse to install it.
set -euo pipefail

SRC=/workspace/src
APP=/workspace/app
KEYDIR=/keystore
OUT=/out

if [[ "${1:-}" == "backup-keystore" ]]; then
  cp "$KEYDIR/release.jks" "$KEYDIR/keystore.properties" "$OUT/" && echo "Keystore copied to ./dist — store it somewhere safe and private."
  exit 0
fi

# A release APK must never silently ship with the Android-emulator-only localhost URL.
API_URL="${EXPO_PUBLIC_API_URL:-}"
API_URL="${API_URL%/}"
if [[ -z "$API_URL" ]]; then
  echo "ERROR: APK_API_URL is missing. Set it in the repository-root .env before building."
  echo "Example: APK_API_URL=https://your-real-domain.example/api/v1"
  exit 1
fi
if [[ ! "$API_URL" =~ ^https?://[^/]+/api/v1$ ]]; then
  echo "ERROR: APK_API_URL must be an absolute http(s) URL ending in /api/v1."
  echo "Received: $API_URL"
  exit 1
fi
if [[ "$API_URL" =~ ^https?://(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.0\.2\.2)(:|/) ]]; then
  echo "ERROR: $API_URL is a local/emulator address and will not work on Sir's phone."
  echo "Use a reachable HTTPS API domain, or the PC's LAN IP when both devices share Wi-Fi."
  exit 1
fi
HEALTH_URL="${API_URL%/api/v1}/health"
echo "==> Checking the configured BIZsuit API: $HEALTH_URL"
HEALTH_JSON=$(curl -fsS --max-time 15 "$HEALTH_URL") || {
  echo "ERROR: BIZsuit API health check failed. Confirm the staging Worker is deployed and its D1 database is healthy."
  exit 1
}
python3 - "$HEALTH_JSON" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    raise SystemExit("ERROR: API /health did not return valid JSON.")
if data.get("status") != "ok" or data.get("database") != "ok":
    raise SystemExit("ERROR: BIZsuit API or its database is unhealthy.")
if data.get("runtime") == "cloudflare-workers":
    if data.get("service") != "bizsuit":
        raise SystemExit("ERROR: Unexpected Cloudflare Worker health response.")
    print("    Cloudflare Worker healthy · D1 database", data["database"])
else:
    if data.get("checks", {}).get("database") != "ok" or not data.get("version"):
        raise SystemExit("ERROR: FastAPI health response is missing a healthy database or version.")
    print("    FastAPI healthy · version", data["version"], "· database", data["checks"]["database"])
PY

echo "==> Copying sources"
rm -rf "$APP" && mkdir -p "$APP"
(cd "$SRC" && tar --exclude=node_modules --exclude=android --exclude=ios --exclude=.expo --exclude=dist -cf - .) | (cd "$APP" && tar -xf -)
cd "$APP"

echo "==> Installing JS dependencies"
npm ci --no-audit --no-fund

echo "==> Preparing signing key"
mkdir -p "$KEYDIR"
# CI runners are ephemeral: never silently create a different signing key on every APK build.
if [[ -n "${ANDROID_KEYSTORE_BASE64:-}" ]]; then
  : "${ANDROID_KEYSTORE_PASSWORD:?ANDROID_KEYSTORE_PASSWORD is required with ANDROID_KEYSTORE_BASE64}"
  : "${ANDROID_KEY_ALIAS:?ANDROID_KEY_ALIAS is required with ANDROID_KEYSTORE_BASE64}"
  : "${ANDROID_KEY_PASSWORD:?ANDROID_KEY_PASSWORD is required with ANDROID_KEYSTORE_BASE64}"
  printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$KEYDIR/release.jks"
  printf 'storePassword=%s\\nkeyPassword=%s\\nkeyAlias=%s\\n' "$ANDROID_KEYSTORE_PASSWORD" "$ANDROID_KEY_PASSWORD" "$ANDROID_KEY_ALIAS" > "$KEYDIR/keystore.properties"
  chmod 600 "$KEYDIR/release.jks" "$KEYDIR/keystore.properties"
elif [[ "${CI:-}" == "true" ]]; then
  echo "ERROR: CI release builds require a persistent signing keystore. Configure ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD GitHub Actions secrets."
  exit 1
fi
if [[ ! -f "$KEYDIR/release.jks" ]]; then
  PASS=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)
  keytool -genkeypair -v -keystore "$KEYDIR/release.jks" -alias bizsuit -keyalg RSA -keysize 4096 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" -dname "CN=BIZsuit, OU=POS, O=BIZsuit, C=LK" > /dev/null
  printf 'storePassword=%s\nkeyPassword=%s\nkeyAlias=bizsuit\n' "$PASS" "$PASS" > "$KEYDIR/keystore.properties"
  chmod 600 "$KEYDIR/release.jks" "$KEYDIR/keystore.properties"
  echo "    Created a new release keystore (back it up!)"
fi
# shellcheck disable=SC1090
source <(sed 's/^/export KS_/' "$KEYDIR/keystore.properties")

echo "==> Generating native Android project (expo prebuild)"
npx expo prebuild --platform android --clean --no-install

echo "==> Configuring release signing"
python3 - "$KEYDIR/release.jks" <<'PY'
import re, sys, os
path = "android/app/build.gradle"
src = open(path).read()
release = f'''
        release {{
            storeFile file("{sys.argv[1]}")
            storePassword System.getenv("KS_storePassword")
            keyAlias System.getenv("KS_keyAlias")
            keyPassword System.getenv("KS_keyPassword")
        }}'''
if "signingConfigs.release" not in src:
    src = re.sub(r"(signingConfigs\s*\{)", r"\1" + release, src, count=1)
    # Point the release build type at the release key (Expo templates default it to the debug key)
    src = re.sub(r"(release\s*\{[^{}]*?)signingConfig\s+signingConfigs\.debug", r"\1signingConfig signingConfigs.release", src, count=1, flags=re.S)
open(path, "w").write(src)
PY
grep -q "signingConfig signingConfigs.release" android/app/build.gradle || { echo "Could not configure release signing"; exit 1; }

VERSION=$(node -p "require('./app.json').expo.version")
CODE="${APP_VERSION_CODE:-1}"
sed -i "s/versionCode [0-9]*/versionCode $CODE/" android/app/build.gradle

echo "==> Building release APK + AAB (this takes a while the first time)"
cd android
./gradlew --no-daemon assembleRelease bundleRelease -PreactNativeArchitectures=arm64-v8a,armeabi-v7a,x86_64
cd ..

mkdir -p "$OUT"
APK=android/app/build/outputs/apk/release/app-release.apk
AAB=android/app/build/outputs/bundle/release/app-release.aab
cp "$APK" "$OUT/bizsuit-$VERSION.apk"
cp "$AAB" "$OUT/bizsuit-$VERSION.aab"

echo "==> Checking 16 KB page-size alignment (required by Google Play)"
if zipalign -c -P 16 -v 4 "$OUT/bizsuit-$VERSION.apk" > /tmp/align.log 2>&1; then
  echo "    16 KB alignment: OK"
else
  echo "    WARNING: 16 KB alignment check failed — see below"; tail -20 /tmp/align.log
fi

echo
echo "Done:"
echo "  $OUT/bizsuit-$VERSION.apk  -> share and install on Android phones/tablets"
echo "  $OUT/bizsuit-$VERSION.aab  -> upload to Google Play Console"
