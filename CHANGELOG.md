> **Current build status — 2026-12-11**
>
> This note overrides older feature descriptions below where they conflict with the current build:
> - Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
> - Card payment selection records a method/reference; it does not establish a live card-gateway integration.
> - Menu Scan / photo OCR remains a separate workflow and was not removed by the tax/payment changes. End-to-end device testing is still required.
> - Default timezone is `Asia/Colombo` (overridable through `TIMEZONE`).
>

# Changelog

## 2026-12-11 — Documentation alignment — current tax/payment behaviour
- Aligned current feature documentation with tax-free new-order pricing and counter-only public QR payment.
- Documented preserved historical schema and invoice snapshots, Colombo timezone, and Menu Scan status.


## Unreleased

### 2026-12-11 — Tax-free billing and counter-only public QR payments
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

- **[v1.0.0 (2026-07-12)](./changelog/v1.0.0.md)** — Feature scaffolding (many features were mocked; superseded by 2.0.0).
- **[v0.1.0 (2026-07-12)](./changelog/v0.1.0.md)** — Scaffolding, architecture specs, and development environment setup.
