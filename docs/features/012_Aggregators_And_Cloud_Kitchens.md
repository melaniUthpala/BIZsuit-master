> **Current build status — 2026-12-11**
>
> This note overrides older feature descriptions below where they conflict with the current build:
> - Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
> - Card payment selection records a method/reference; it does not establish a live card-gateway integration.
> - Menu Scan / photo OCR remains a separate workflow and was not removed by the tax/payment changes. End-to-end device testing is still required.
> - Default timezone is `Asia/Colombo` (overridable through `TIMEZONE`).
>


## For the business owner


**How orders get in**

**Per-channel settings** (Settings → Sales channels): turn a channel on/off, commission % (for net-payout reports), menu mark-up % (aggregator prices are often higher than counter prices — applied automatically), auto-accept.


**Cloud kitchens:** create brands (Settings → Brands), e.g. "Biryani Box" and "Wrap Republic" from the same kitchen. Tag menu items and orders with a brand; the kitchen display shows which brand each ticket belongs to.

## For the developer

<!-- diagram: 15_aggregator_orders -->
```mermaid
flowchart TB
    subgraph In["How the order gets in"]
        direction LR
        manual["Manual entry in Billing<br/>channel + aggregator order id<br/>payment AGGREGATOR"]
        hook["Webhook<br/>POST /integrations/{channel}/orders/{tenant_id}<br/>X-BIZsuit-Signature = hex HMAC-SHA256(secret, body)"]
    end

    subgraph Guard["Webhook checks"]
        direction TB
        lim["Rate limit per business,<br/>256 KB body limit"]
        sig{"Signature matches<br/>(constant-time)?"}
        match["Match items: product id,<br/>then SKU / barcode, then exact name"]
        unk["422 with the unmatched items"]
        lim --> sig
        sig -- "no" --> r401(["401 rejected"])
        sig -- "yes" --> match
        match -- "unmatched" --> unk
    end

    dup{"(tenant, channel, external_order_id)<br/>already exists?"}
    same(["Return the existing order<br/>(never billed twice)"])

    subgraph Price["Per-channel menu (services/channel_menu.py)"]
        direction TB
        mk["else channel mark-up %<br/>(sales_channels.price_adjust_pct), rounded to the rupee"]
        hid["hidden on this channel: refused"]
    end

    st{"auto_accept on<br/>the channel?"}
    placed["status placed<br/>Online orders inbox"]
    open["status open<br/>KOT to the kitchen"]
    rep["Reports by channel:<br/>amount, commission_pct, net"]

    manual --> dup
    hook --> lim
    match -- "all matched" --> dup
    dup -- "yes" --> same
    dup -- "no" --> create
    create --> Price
    create --> st
    st -- "no (webhook)" --> placed
    st -- "yes, or staff entry" --> open
    placed -- "staff accept" --> open
    open --> rep
```

*Diagram source: [`15_aggregator_orders.mmd`](../diagrams/mermaid/15_aggregator_orders.mmd) · [SVG](../diagrams/rendered/15_aggregator_orders.svg)*
<!-- /diagram -->


- Tables: `sales_channels` (per tenant: code, enabled, commission_pct, price_adjust_pct, external_store_id, webhook_secret, auto_accept), `brands`; `orders.channel`, `orders.external_order_id`, `orders.brand_id`, `orders.commission_amount`. Defaults are created at signup (`settings_service.DEFAULT_CHANNELS`).
- Manual entry: `POST /api/v1/orders` with `channel`, `external_order_id`, `payments: [{method: "AGGREGATOR", ...}]`. `(tenant, channel, external_order_id)` is de-duplicated in `order_service.create_order`.
- Webhook: `POST /api/v1/integrations/{channel}/orders/{tenant_id}`, header `X-BIZsuit-Signature: hex(HMAC_SHA256(webhook_secret, raw_body))`. Body:
  ```json
  {"external_order_id": "ZO-77", "order_type": "DELIVERY", "customer_name": "Neha", "customer_phone": "9876543210",
   "delivery_address": "…", "notes": "…", "prepaid": true,
   "items": [{"sku": "CB-01", "quantity": 2}, {"name": "Butter Naan", "quantity": 4}, {"product_id": "<uuid>", "quantity": 1}]}
  ```
  Items match by product id, then SKU/barcode, then exact name; unmatched items → 422 with the list. Orders arrive as `placed` (or `open` with auto-accept); prepaid orders get an `AGGREGATOR` payment. Rate limited per tenant; 256 KB body limit; constant-time signature comparison; secrets rotate via `POST /api/v1/channels/{code}/rotate-secret` (owner).
- Reports: `GET /api/v1/reports/summary` → `by_channel[] {orders, amount, commission, net}`.
- Tests: `backend/tests/integration/test_orders.py::test_manual_aggregator_order_with_commission`, `test_public_and_integrations.py::test_aggregator_webhook`.
