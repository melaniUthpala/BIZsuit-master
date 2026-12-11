# Billing and Pricing

## Current behaviour

- New bills use configured product prices and order quantities.
- The current billing calculation does not add a separate tax amount.
- Discounts, offers, loyalty redemption and rounding are handled by the pricing workflow.
- The backend calculates order totals and returns them to the frontend.
- POS payment methods are the methods currently exposed by the payment screen.
- Public QR table orders are paid at the counter.

## Payment recording

- Cash payments support received-amount entry and change calculation.
- Card selections are manual payment records; they do not imply a live bank or card gateway.

## Verification

Run backend tests, frontend checks and end-to-end device tests before treating every workflow as production-ready.
