> **Current deployment note — 18 December 2026**
>
> Cloudflare staging is now the active remote review environment: Workers/Hono + D1 + KV. GitHub Actions run #30 (ID `50217961548`) passed the staging end-to-end workflow and produced Android APK and AAB artifacts. This is a staging review build only; PostgreSQL-to-D1 production data migration, reconciliation, backup/restore and production cutover remain incomplete.
>
> The legacy FastAPI/PostgreSQL/Redis stack remains in the repository for local development/reference and must not be removed until the production migration and rollback are verified.

# Changelog

## 18 December 2026 — Cloudflare staging and Android review build

- Verified the Cloudflare staging Worker and D1-backed API through the staging end-to-end workflow.
- Verified registration/login, catalog operations, order workflows, cash payment/invoice flow, KV media operations and tenant-scoped media isolation in staging.
- Updated the Android build workflow to compile against Android API 37.
- GitHub Actions run #30 (`50217961548`) completed successfully and produced `bizsuit-2.0.0.apk` and `bizsuit-2.0.0.aab`.
- Confirmed that the generated Android artifacts target staging; this is not a production release or proof of production data migration.

## Existing documented behaviour

- Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
- Card payment selection records a method/reference; it does not establish a live card-gateway integration.
- Public QR orders use counter-payment in the current documented flow.
- Menu Scan / photo OCR remains a separate workflow; end-to-end device testing is required.
- Default timezone is `Asia/Colombo` (overridable through `TIMEZONE` in the legacy backend configuration).

## Unreleased

### Tax-free billing and counter-only public QR payments
- Disabled tax calculation for newly priced orders in the backend and frontend preview.
- Preserved historical tax/payment records and database schema for compatibility.
- This does not implement local VAT/tax compliance or a live payment gateway.

All notable changes to BIZsuit are documented in versioned files under [`changelog/`](./changelog).

## Versioning Policy

BIZsuit follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (`MAJOR.MINOR.PATCH`):
- **MAJOR**: incompatible API changes or breaking database changes.
- **MINOR**: backwards-compatible features.
- **PATCH**: backwards-compatible fixes.

The root [`VERSION`](./VERSION) file is the single source of truth for the codebase version.

## Release Index

- **[v2.0.0](./changelog/v2.0.0.md)** — Current major application line; see current deployment note above.
- **[v1.0.0](./changelog/v1.0.0.md)** — Feature scaffolding (many features were mocked; superseded by 2.0.0).
- **[v0.1.0](./changelog/v0.1.0.md)** — Scaffolding, architecture specs, and development environment setup.
