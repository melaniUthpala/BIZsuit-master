> **Audit status update — 18 Dec 2026:** The source inspection below is a historical audit of an earlier supplied source snapshot. It must not be read as a live verification of the current main-branch code or current staging behaviour. The current documented billing behaviour is tax-free for new bills and public QR ordering is counter-payment; payment method selection is not proof of a live gateway. Re-audit current source before making claims about GST/UPI controls, currency defaults or region-specific demo fixtures.

---

# Regional features and payment workflow audit

This note records what was found in the supplied BIZSUIT source ZIP. It is an inspection note, not a claim that every workflow has passed runtime testing.

## 1. Currency

- `backend/app/models/business.py` defines `BusinessSettings.currency_symbol` with a default of `Rs.`.
- The model has a per-business currency-symbol field.
- The existence of that field does not by itself prove that every screen, report, receipt and setting flow supports changing currency. Verify the complete UI/API persistence flow before promising a finished multi-currency feature.
- `frontend/src/lib/print/receipt.ts` formats currency values and includes Indian-style digit grouping. This should be checked before claiming that number formatting is fully locale-aware.

## 2. Timezone

- `backend/app/core/config.py` defaults the application `TIMEZONE` to `Asia/Kolkata`.
- `docker-compose.yml` and `docker-compose.prod.yml` pass a `TIMEZONE` environment variable to the backend.
- This is currently an application-level default, not proof of a per-business timezone selector.
- `Asia/Kolkata` and `Asia/Colombo` currently share UTC+05:30, but they are different timezone identifiers. Do not change this setting without checking business-day boundaries, reports, scheduled jobs and stored timestamps.

## 3. Tax / GST

- The code includes GST-specific concepts such as GSTIN validation, GST registration status, GST tax classes, CGST/SGST splits and GST-specific demo seed data.
- `backend/app/core/gstin.py` validates the Indian 15-character GSTIN format and Indian state codes.
- This is not a generic tax engine for every country. Renaming GST labels to VAT would not make the tax calculations or registration validation valid for another jurisdiction.
- If multi-country tax support is required, implement country-specific tax profiles and validation rules as a separate, tested feature. Keep the existing GST workflow intact until a replacement is designed and tested.

## 4. Payment workflows

### POS payment sheet

`frontend/src/features/pos/PaymentSheet.tsx` offers `CASH`, `UPI`, `CARD`, `OTHER` and `CREDIT` methods.

- Cash has a received-amount field and change calculation.
- Card accepts an optional reference field whose placeholder asks for the last four digits.
- The selected method, amount and optional reference are passed to the POS confirmation callback.
- The inspected POS flow records a payment method; no live card processor / bank gateway integration was identified in the supplied source.
- Therefore, the Card option should be described as manual payment recording unless a separately configured and verified provider integration is added.

### QR table ordering

`backend/app/models/business.py` describes `qr_payment_mode` as `counter`, `upi` or `both`.

`frontend/src/features/public/store/TableOrderTracker.tsx` shows:
- a “Pay at the counter” choice, with instructions to show the bill to the cashier or waiter;
- a UPI flow that opens a UPI payment link and lets the customer submit a payment claim/reference for staff confirmation.

The counter choice is not itself a card transaction. It means the customer pays staff at the counter or to the waiter. The inspected flow does not show a payment gateway charging a card.

### UPI

- The receipt helper builds `upi://pay` URLs with `cu=INR`.
- The table-order flow refers to UPI apps and UTR references.
- UPI is a region-specific payment rail. It is not LankaQR or a generic international QR payment integration.
- Keep this feature labelled as UPI and enable it only for businesses that can use it. Do not relabel it as another country's payment method without implementing and testing that provider's actual protocol.

## 5. Demo data

The seeders include India-specific example businesses, Indian addresses and phone numbers, GSTINs, UPI IDs, Indian product/barcode examples, and aggregator examples such as Swiggy, Zomato and ONDC.

These are development/demo fixtures, not proof that those external services are connected to a live account. The cloud-kitchen seeder creates example orders and channel records in the local database.

If the demo data is to be made region-neutral, change the seed fixtures as a coordinated set:
- business names, addresses and contact numbers;
- product names and sample prices;
- GSTIN / FSSAI values and GST tax classes;
- UPI IDs and QR-payment defaults;
- aggregator channel examples and seeded orders;
- tests and screenshots that expect the existing fixtures.

Do not simply replace words in the seed files: the GST, UPI and channel data are linked to application behaviour and tests.

## 6. What was deliberately not changed

No backend code, database schema, migration, payment implementation, currency default, timezone default or demo seeder was changed by this audit overlay. These changes can affect existing APK behaviour, seeded databases and tests. They need a separate implementation plan and test run.

## 7. Recommended next implementation stages

1. Add an explicit payment-mode label in the UI so staff can distinguish manual Card recording from a real gateway payment.
2. Decide whether UPI should remain as an optional region-specific integration or whether another payment provider is required.
3. Design business-level currency and timezone settings end-to-end, including persistence, reports, receipts and day-boundary calculations.
4. Treat tax support as country-specific profiles. Keep GST-specific validation for businesses that use GST.
5. Create a separate neutral demo dataset only after deciding which tax and payment scenarios the demo must demonstrate.
6. Run backend tests, frontend tests, migration checks and an end-to-end APK test before replacing the APK already shared.

## 8. Source and contribution history

The supplied source comparison identified Tallyko as the known upstream reference. Keep applicable upstream copyright/licence notices and accurately distinguish inherited code from BIZSUIT-specific changes. This audit does not remove or alter those notices.
