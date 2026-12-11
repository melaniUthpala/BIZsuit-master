> **Current build status — 2026-12-11**
>
> This note overrides older feature descriptions below where they conflict with the current build:
> - Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
> - Card payment selection records a method/reference; it does not establish a live card-gateway integration.
> - Menu Scan / photo OCR remains a separate workflow and was not removed by the tax/payment changes. End-to-end device testing is still required.
> - Default timezone is `Asia/Colombo` (overridable through `TIMEZONE`).
>

# BIZSUIT

BIZSUIT is a point-of-sale and business-management application for retail and hospitality workflows. The repository includes an Expo / React Native frontend, a Python FastAPI backend, PostgreSQL persistence and Redis supporting services.

## Main areas
- POS billing and payment-method recording.
- Products, categories and catalog management.
- Orders, tables and restaurant workflows.
- Inventory, customer records, staff access and reports.

## Current billing/payment behaviour
- New bills are calculated without tax. Item prices, discounts and rounding determine the amount due.
- Existing historical tax snapshots remain stored and readable; this update does not rewrite old invoices.
- Public QR orders are counter-payment only.
- Cash, Card, Other, Credit and configured aggregator recording options remain subject to the existing workflows. Recording Card as a payment method does not itself prove a live bank gateway is connected.

## Architecture
- Frontend: Expo / React Native / TypeScript.
- Backend: Python FastAPI.
- Database: PostgreSQL.
- Supporting cache: Redis.
- Local orchestration: Docker Compose.

## Regional configuration
The default timezone is `Asia/Colombo` and can be overridden with `TIMEZONE`. The business model contains a currency-symbol setting defaulting to `Rs.`.

## Important limitations
- This update disables tax calculation for newly priced orders; it does not implement Sri Lankan VAT or tax compliance.
- Historical tax columns, migrations and old invoice snapshots are retained for database compatibility and audit history.
- Legacy tax administration code and schema fields remain in the repository but do not determine new order totals.
- Legacy payment records may still contain older payment methods so historical orders remain readable.
- Run backend tests, frontend checks and an Android build before using this package for a live business.
