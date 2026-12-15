# BIZSUIT

**BIZSUIT** is a Point of Sale (POS) and Business Management application designed to support retail and hospitality business operations.

The application combines a mobile frontend, a backend API, database storage and supporting services to manage business activities through one system.

## Project Overview

BIZSUIT provides a centralized application for managing common business operations, including:

- POS billing and order management.
- Product and category management.
- Restaurant tables and order workflows.
- Inventory management.
- Customer records.
- Staff access and management.
- Business reports.

## Technologies Used

| Technology | Purpose |
|---|---|
| React Native | Mobile application development |
| Expo | Mobile app development and build tooling |
| TypeScript | Frontend programming language |
| Python | Backend development |
| FastAPI | Backend API framework |
| PostgreSQL | Database and persistent data storage |
| Redis | Supporting cache service |
| Docker | Running backend services and development environment |

## System Architecture

BIZSUIT uses a frontend and backend architecture.

**Frontend – Mobile Application**

The mobile application is developed using React Native, Expo and TypeScript. It provides the user interface for accessing business features and communicating with the backend.

**Backend – API**

The backend is developed using Python and FastAPI. It handles API requests from the mobile application and processes application operations.

**Database – PostgreSQL**

PostgreSQL is used to store application data and maintain persistent business records.

**Cache – Redis**

Redis provides a supporting cache service for the backend.

**Docker – Service Management**

Docker Compose is used to run and manage the backend, database and supporting services in the development environment.

## How the Application Works

The general application flow is:

1. The user interacts with the mobile application.
2. The mobile application communicates with the backend through API requests.
3. The backend processes the requested operation.
4. Relevant data is stored in or retrieved from PostgreSQL.
5. The backend returns the response to the mobile application.
6. The application displays the result to the user.

## Main Application Modules

### POS and Billing
Supports point-of-sale billing, order totals, discounts, rounding and payment-method recording.

### Products and Categories
Provides product and category management for business operations.

### Orders and Tables
Supports order management and restaurant-related table workflows.

### Inventory
Provides inventory-related management features.

### Customers and Staff
Includes customer records and staff access-related functionality.

### Reports
Provides business reporting features available in the application.

## Billing and Payment Behaviour

- **BIZSUIT billing is tax-free:** new bills never add GST, VAT, or another tax amount.
- Item prices, discounts and rounding determine the amount due.
- Legacy tax settings, tax classes, and previously issued invoice snapshots are retained for historical compatibility only; they do not affect new bills.
- Public QR orders are counter-payment only.
- Cash, Card, Other, Credit and configured aggregator payment recording options remain subject to the existing workflows.
- Recording a Card payment does not mean that a live bank payment gateway is connected.

## Regional Configuration

- Default timezone: `Asia/Colombo`
- The timezone can be changed through the `TIMEZONE` environment variable.
- The business model includes a currency-symbol setting that defaults to `Rs.`.

## Development Environment

The project uses Docker Compose to manage backend services.

The main services include:

- Backend API
- PostgreSQL database
- Redis cache
- Mailpit
- Web service

An Android build environment is also available through the Android Docker Compose profile.

## Development Connectivity

Tailscale is used in the development environment to provide connectivity between the mobile application and the backend running on the development machine.

The API address is configured through the frontend environment configuration.

## Important Notes and Limitations

- New bills are tax-free and do not calculate or collect Sri Lankan VAT, GST, or other taxes.
- Historical tax fields, migrations, tax-class metadata and invoice snapshots remain available for compatibility; they do not affect new bills.
- Tax-free billing is not a statement of tax compliance. Businesses must confirm their legal invoicing obligations before live use.
- Card payment recording does not establish a live card gateway integration.
- Menu Scan / photo OCR is a separate workflow. End-to-end device testing is required.
- The application should undergo backend testing, frontend checks and Android device testing before live business deployment.

## Project Purpose

BIZSUIT is developed as a business management application that brings POS operations and related business workflows together in a single mobile-based system.
