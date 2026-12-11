> **Current build status — 2026-12-11**
>
> This note overrides older feature descriptions below where they conflict with the current build:
> - Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
> - Card payment selection records a method/reference; it does not establish a live card-gateway integration.
> - Menu Scan / photo OCR remains a separate workflow and was not removed by the tax/payment changes. End-to-end device testing is still required.
> - Default timezone is `Asia/Colombo` (overridable through `TIMEZONE`).
>

# Table Management (Restaurant POS)

## 1. Overview
Dine-in restaurants see their floor at a glance, open bills on tables, keep adding rounds, and settle when guests leave. A table can carry **several bills** (two parties, or one bill per guest). What happens to a running bill in detail (item kitchen status, cancel, on the house, split, merge) is in [017](./017_Running_Bills_And_Floor.md).

## 2. Key capabilities
* **Running bills:** tap a table to open its bill and add rounds; each round goes to the kitchen as a new KOT.
* **Several bills per table:** "Bill 2" or a guest's name (`bill_label`); opening a second bill is an explicit action.
* **Transfer, split, merge:** move a bill to another table, move items to another bill, merge bills.
* **Assigned waiter:** a table can have an assigned waiter; every bill records who took it and who settled it.
* **QR ordering:** each table has a QR code for customers to order on their own bill ([011](./011_Online_Store.md)).
* **Removing a table** switches it off (`is_active`); it is never erased.

## 3. How to use

### A. Opening a bill
1. Open **Tables** and tap a free table.

### B. Adding a round
2. Add items and send them. Only the new items go to the kitchen, as a new KOT; the bill total updates.

### C. Settling
1. Tap the table → the bill → **Pay**. Split payments and cash change are supported; discounts and offers apply before the first payment.
2. When the bill is fully paid it becomes completed (invoice number, stock, loyalty). The table becomes free when its last open bill is closed.

## 4. Under the hood


```mermaid
sequenceDiagram
    actor Waiter
    participant App
    participant API as FastAPI
    participant DB as PostgreSQL (RLS)

    Waiter->>App: tap Table 4 (free)
    App->>API: POST /orders {order_type DINE_IN, table_id, items, send_to_kitchen}
    API-->>App: bill with code
    Waiter->>App: add 2 rotis
    App->>API: POST /orders/{id}/items
    API->>DB: new lines + KOT 2, re-price the bill
    Waiter->>App: Pay
    App->>API: POST /orders/{id}/pay {payments}
    API->>DB: payment, status completed, invoice no., stock, loyalty
    API->>DB: table free if no other open bill
    API-->>App: receipt data
```

Bill states: [06_order_lifecycle](../diagrams/mermaid/06_order_lifecycle.mmd) · draw.io: [`BIZsuit_Order_Flow.drawio`](../diagrams/BIZsuit_Order_Flow.drawio).

**API:** `GET/POST /tables`, `PUT /tables/{id}`, `DELETE /tables/{id}` (switch off), `POST /orders` (`table_id`, `new_bill`, `bill_label`), `POST /orders/{id}/items`, `POST /orders/{id}/transfer`, `PUT /orders/{id}/details` (label, guests), `POST /orders/{id}/pay`.

**Tests:** `backend/tests/integration/test_floor.py`, `test_orders.py`.
