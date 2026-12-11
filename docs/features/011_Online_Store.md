> **Current build status — 2026-12-11**
>
> This note overrides older feature descriptions below where they conflict with the current build:
> - Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
> - Card payment selection records a method/reference; it does not establish a live card-gateway integration.
> - Menu Scan / photo OCR remains a separate workflow and was not removed by the tax/payment changes. End-to-end device testing is still required.
> - Default timezone is `Asia/Colombo` (overridable through `TIMEZONE`).
>

# Online Store & QR Menus

## 1. Overview
In the modern commerce era, an omnichannel presence is essential. BIZsuit automatically provisions a public-facing online storefront for every registered tenant. For restaurants, this acts as a QR-code digital menu for dine-in ordering, or a delivery portal. For retail stores, it functions as an e-commerce storefront. Best of all, it shares the exact same database as the POS, meaning inventory and catalog updates sync instantly.

## 2. Key Capabilities
* **Zero-Setup Storefront:** Every business has a store page at `/store/{tenantId}`; the owner switches it on in Settings (`store_enabled`).
* **Unified Menu and Stock:** The store reads the same menu (with ONLINE / QR channel prices and availability). Online bills deduct stock like counter bills when they complete; an item switched off or hidden on the channel disappears from the store.
* **QR Code Ordering:** Restaurants can print QR codes placed on physical tables. When scanned, customers can view the menu, select items, and place orders directly to the Kitchen (KDS).
* **Commission-Free:** Unlike food delivery aggregators, orders placed through the BIZsuit store are completely commission-free for the vendor.

## 3. How to Use

### A. Accessing the Store Link
1. Open **Settings → Business → Online ordering** and switch on the store and/or QR table ordering.
2. The screen shows your store link (`https://<your server>/store/<business id>`) with a QR code to print or share.
3. Table QR codes are printed from **Tables**.

### B. The Customer Experience (QR Menu / Dine-in)
1. A customer sits at Table 5 and scans the QR code on the table.
2. Their phone's browser opens the store link with `?table=<table id>`.
3. They browse the catalog, add a Burger and Fries to their cart, and tap **Place Order**.
4. The order appears in **Online orders** and on the table within seconds (the staff app polls every 5 s). Staff accept it, unless the QR channel auto-accepts.
5. The kitchen display then shows a new ticket for Table 5.

### C. Managing Online Orders
1. Online orders appear seamlessly within the main POS workflow.
2. In the **Tables** or **Kitchen** views, these orders are processed exactly like orders punched in manually by a waiter.
3. Once fulfilled, the order is settled via the standard billing checkout process.

## 3a. Table QR ordering (current behaviour)


**Customer flow.**
1. Scan the table code to view the menu and available QR prices.
2. Add items and place the order with the requested customer details.
3. Track order status while staff accept and prepare the order.
4. Pay the bill at the counter or to the waiter through the normal POS settlement workflow.


## 4. Under the Hood (Data Flow)

The store and QR pages are routes of the same Expo web app (`frontend/src/app/store/[tenantId].tsx`), served by Caddy like every other page. They call the public API, which needs no login and uses `get_public_tenant_db` (RLS scoped to the `tenant_id` in the path). Staff screens (Online orders, Tables, Kitchen) poll every 5 s; there are no push notifications or WebSockets.

<!-- diagram: 09_qr_table_ordering drawio=BIZsuit_QR_Table_Ordering -->
```mermaid
sequenceDiagram
    autonumber
    actor G as Customer (phone browser)
    participant P as /store/{tenantId}?table={id}
    participant API as FastAPI /public (no login)
    participant S as Staff app (Online orders / Tables)
    participant K as Kitchen display

    G->>P: scan table QR
    P->>API: GET /public/{tenant}/menu?channel=QR
    API-->>P: QR-channel menu and prices, payment options
    P->>API: POST /public/{tenant}/orders {table_id, phone, items, payment}
    Note over API: rate limit per customer phone,<br/>high per-IP ceiling (shop Wi-Fi)
    alt this phone already has an open bill on the table
        API->>API: add items to that bill (new KOT)<br/>Redis key makes a retry safe
    else first order
        API->>API: new bill on the table, label = first name
    end
    API-->>P: bill (status placed, or open if auto-accept)

    loop app polls every 5 s
        S->>API: GET /orders (placed)
    end
    S->>API: POST /orders/{id}/accept
    API-->>K: KOT appears (kitchen polls every 5 s)
    K->>API: items preparing, ready, served
    P->>API: GET /public/{tenant}/orders/{id} (track)

    alt pay at the counter
        G->>S: pays cash / card
        S->>API: POST /orders/{id}/pay
        alt money received
        else not received
            API-->>P: claim cleared, pay again or at the counter
        end
    end
```

*Diagram source: [`09_qr_table_ordering.mmd`](../diagrams/mermaid/09_qr_table_ordering.mmd) · [SVG](../diagrams/rendered/09_qr_table_ordering.svg) · draw.io: [`BIZsuit_QR_Table_Ordering.drawio`](../diagrams/BIZsuit_QR_Table_Ordering.drawio)*
<!-- /diagram -->

Public orders from the **online store** follow the same path without a table: they arrive as `placed` in Online orders (or `open` when the ONLINE channel auto-accepts), and the customer tracks them on the same page. When the business's subscription is locked, the public pages stop taking orders (402).
