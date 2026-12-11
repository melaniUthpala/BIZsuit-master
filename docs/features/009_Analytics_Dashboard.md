> **Current build status — 2026-12-11**
>
> This note overrides older feature descriptions below where they conflict with the current build:
> - Historical tax fields, migrations, tax models and previously issued invoice snapshots are retained for compatibility and historical records. Their presence does not mean tax is active for new bills.
> - Card payment selection records a method/reference; it does not establish a live card-gateway integration.
> - Menu Scan / photo OCR remains a separate workflow and was not removed by the tax/payment changes. End-to-end device testing is still required.
> - Default timezone is `Asia/Colombo` (overridable through `TIMEZONE`).
>

# Analytics & Reporting

## 1. Overview
The Analytics module transforms raw transaction data into actionable business intelligence. It provides owners and managers with a high-level overview of business health, as well as granular reports necessary for accounting and optimization.

## 2. Key Capabilities
* **Real-Time Dashboards:** Instantly view today's total sales, order volume, and average order value.
* **Best Sellers Identification:** Automatically ranks products by sales volume and revenue generated.
* **Trend Analysis:** Visual charts comparing sales across different days, weeks, or months to identify peak operational hours.
* **Exportable Reports:** CSV export of reports from the Reports screen (generated on the device). PDF reports and emailing an accountant are not built.

## 3. How to Use

### A. The Daily Snapshot
1. Open **Reports**.
2. The default view shows "Today's Performance".
3. You will see summary cards for **Gross Revenue**, **Total Orders**, and **Active Tables** (if applicable).

### B. Analyzing Product Performance
1. Scroll down on the Reports screen to the **Top Items** section.
2. The list displays the most frequently sold items for the selected time period.
3. This data helps you make informed purchasing decisions and adjust menu/catalog pricing.

### C. Deep Dive Reports (not built yet)
1. Tap the **Generate Report** button (often found in the top right).
3. Choose a custom date range.
4. The system will compile the data and offer a download link or an option to email the report directly to an accountant.

## 4. Under the Hood (Data Flow)

Reports are SQL aggregations over the tenant's own rows (RLS), run on request. Cancelled bills, void and removed lines, and archived bills are excluded. There is no separate analytics database, queue or PDF generator.

```mermaid
flowchart LR
    subgraph DB["PostgreSQL (tenant session, RLS)"]
        o[("orders<br/>completed, not archived")]
        i[("order_items<br/>kitchen_status not void / removed")]
        p[("payments")]
        l[("inventory_logs")]
    end
    subgraph API["/api/v1/reports"]
        sum["/summary<br/>sales, tax, payment methods,<br/>by channel with commission and net"]
        items["/items<br/>best sellers"]
        staff["/staff and /me<br/>orders, sales, covers, settled, cancellations"]
        waste["/wastage"]
    end
    o --> sum
    p --> sum
    i --> items
    o --> staff
    l --> waste
    API --> ui["Reports screen<br/>(date range with time zone offset)"]
```

**Permissions:** `/summary` needs `reports.view` and the `reports` module; items, wastage and staff need the `advanced_reports` module (staff also `staff.view`); `/reports/me` needs `reports.view_own` so staff see their own numbers.
