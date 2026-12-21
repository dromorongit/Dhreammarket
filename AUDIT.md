# Dhream Market — Seller Tools Audit

**Scope:** seller-facing features (catalogue/stock, order inbox, payment links, status/delivery, digital receipts, reports, customer records, low-stock alerts, daily summary).
**Rule:** "Done" = UI + API + database all connected. A screen alone = Partial. No code was changed.

---

## 1. Product catalogue and stock management

**Status: Done**

**Evidence**
- UI: `app/dashboard/vendor/products/page.client.tsx`, `app/dashboard/vendor/products/[id]/`, `app/dashboard/vendor/products/new/`, `app/dashboard/vendor/products/costs/`
- API: `app/api/vendor/products/`, `app/api/products/`
- DB: `prisma/schema.prisma` — `Product` (`stock`, `reservedQuantity`, `lowStockThreshold`, `lowStockAlertedAt`, `costPrice`), `ProductVariant` (`stock`, `reservedQuantity`, `costPrice`), `ProductImage`, `ProductCategory`, `Brand`
- Stock consumption: `lib/stock-reservation.ts` (`reserveStock`, `releaseStock`, `consumeManualSaleStock`); manual-order API consumes stock inside a transaction (`app/api/vendor/manual-orders/route.ts:393`)

**What's left**
- No vendor-facing "publish/unpublish" toggle beyond `Product.availabilityType` (`IN_STOCK`/`PREORDER`/`BACKORDER`) and `Store.canSellProducts`.
- Bulk import/export of catalogue not present.

**Mocked data / placeholders / TODOs**
- None found in the catalogue/stock code paths.

---

## 2. One order inbox (marketplace + manually added WhatsApp/Instagram/Facebook/call orders)

**Status: Done**

**Evidence**
- UI: `app/dashboard/vendor/orders/page.client.tsx`, `app/dashboard/vendor/orders/[id]/`
- API: `app/api/vendor/orders/route.ts` — lists orders where `paymentStatus = 'PAID'` OR `source = 'MANUAL'`, scoped to the vendor's `productIds`, with `channel` filter (`WHATSAPP`, `INSTAGRAM`, `FACEBOOK`, `CALL`, `WALK_IN`, `OTHER`) and `toDispatch` (`status = 'PROCESSING'`) filter. Counts unpaid and to-dispatch on page 1.
- DB: `Order.source` (`OrderSource.ONLINE`/`MANUAL`), `Order.channel` (`SaleChannel` enum incl. WhatsApp/Instagram/Facebook/Call/Walk-in/Other), `Order.vendorCustomerId`, `VendorCustomer` (per-store customer records keyed by phone)
- Manual order creation: `app/api/vendor/manual-orders/route.ts` (creates `Order` with `source: 'MANUAL'`, channel, customer upsert into `VendorCustomer`, receipt token)
- Legacy customer-facing `app/api/orders/route.ts` is deprecated (returns 410).

**What's left**
- No dedicated "inbox" screen separate from the orders list; the orders list doubles as the inbox (acceptable).
- No real-time (WebSocket/SSE) new-order push — polling via the API only.

**Mocked data / placeholders / TODOs**
- None.

---

## 3. Payment links, incl. mobile money

**Status: Done**

**Evidence**
- UI: `app/receipt/[token]/PayNowButton.tsx`, `app/receipt/[token]/page.tsx` (shows Pay Now when unpaid)
- API: `app/api/receipt/[token]/pay/route.ts` (rate-limited per IP and per token, gated by `PAYLINK_ENABLED`), `lib/manual-order-paylink.ts` (`ensurePayLinkForOrder`)
- DB: `Order.payToken`, `Order.paymentLinkExpiresAt`, `Order.paymentLinkRevokedAt`, `Order.receiptToken`, `Payment.authorizationUrl`, `Payment.paystackRef`
- Provider: `lib/paystack.ts` `initializePaystackPayment` with `channels: ['mobile_money', 'card']`

**What's left**
- Pay links are manual-order only (`source === 'MANUAL'`); online checkout payments go through `/api/checkout` (Paystack initialize + verify) but online orders do not surface a pay-link flow from the receipt page.
- `PAYLINK_ENABLED` defaults to `true` in `.env.example` but is `""`/unset in a fresh deploy unless set.

**Mocked data / placeholders / TODOs**
- `lib/paystack.ts:432` — `retryPaystackRefundWithCustomerDetails` explicitly "Kept unwired: there is no admin endpoint that submits corrected bank details yet."

---

## 4. Order status and delivery booking

**Status: Partial**

**Evidence**
- UI: `app/dashboard/vendor/fulfillment/page.client.tsx`, `components/OrderTimeline.tsx`
- API: `app/api/orders/[orderId]/events/`, `items/`, `messages/`
- DB: `Order.status` (`OrderStatus`), `Order.fulfillmentStatus` (`OrderFulfillmentStatus`), `Order.slaDeadline`, `Order.slaPolicyDispatchDays`, `Order.deliveryConfirmedSource`, `FulfillmentEvent`, `OrderItem.shippedAt/deliveredAt/deliveryConfirmedAt/deliveryConfirmedBy`
- Delivery confirmation logic: `lib/delivery.ts` (`effectiveConfirmation`, auto-confirm after `PlatformPolicy.autoConfirmDeliveryDays`)
- Cron: `app/api/cron/overdue-orders/` (SLA breach notification), `app/api/cron/release-expired-reservations/`

**What's left**
- "Delivery booking" (courier/rider slot selection, tracking, carrier integration) is not present — only statuses and fulfillment events exist. Delivery cost is a stored field (`Order.deliveryCost`) but no booking/courier assignment API or UI.
- `delivery.ts` auto-confirm is a pure helper; no evidence of a scheduled job that flips items to DELIVERED.

**Mocked data / placeholders / TODOs**
- None found.

---

## 5. Digital receipts

**Status: Done** (manual orders only)

**Evidence**
- UI: `app/receipt/[token]/page.tsx` (public, token-gated receipt page with print styles, store logo/contact, item table, totals)
- API: `app/api/receipt/[token]/pay/route.ts`, `lib/receipts.ts` (`getReceiptByToken`)
- DB: `Order.receiptToken` (`@unique`), generated by `lib/manual-orders.ts` `generateReceiptToken()` (32 hex chars / 128 bits)
- Receipt link returned on manual-order creation and included in vendor order list (`receiptUrl`)

**What's left**
- Receipts exist only for `source: 'MANUAL'` orders (`lib/receipts.ts:52` filters `source: 'MANUAL'`; `app/api/receipt/[token]/pay/route.ts:34` same). Online marketplace orders have no digital receipt path.
- No receipt reissue/download history, no branded receipt templates per store beyond logo/contact.

**Mocked data / placeholders / TODOs**
- None.

---

## 6. Sales, fees, refunds, payouts, delivery costs and profit reports

**Status: Done**

**Evidence**
- UI: `app/dashboard/vendor/sales/page.client.tsx`, `app/dashboard/vendor/earnings/page.client.tsx`
- API: `app/api/vendor/sales-summary/route.ts` (streaming accumulator, 500-order pages, 50k order cap, receivables all-time, refunds), `app/api/vendor/payouts/route.ts` (CRUD + status transitions + audit log)
- DB: `Refund`, `ReturnRequest`, `ReturnRequestEvent`, `VendorPayout`, `VendorPayoutItem`, `VendorBalanceAdjustment`, `OrderItem.costPriceSnapshot`, `Order.deliveryCost`, `OrderItem.shippedAt/deliveredAt`, `PlatformPolicy` (payout hold days, refund window)
- Money logic: `lib/sales-summary.ts` (revenue/COGS/profit, receivables, refunds, cost coverage, estimated flags), `lib/revenue.ts` (commission/platform fee/processor fee apportionment), `lib/vendor-sales-data.ts` (store-scoped loader), `lib/ledger/` (payout eligibility)
- Payout methods: `VendorPayoutMethod` (`MOBILE_MONEY`/`BANK_ACCOUNT`, `details` JSON)

**What's left**
- `PlatformPolicy.payoutMode` defaults to `REPORT_ONLY` — automatic payout disbursement is not wired (`app/api/cron/` has no payout disbursement route).
- Vendor payout creation is `requireSuperAdmin` (POST) / `requireAdmin` (PATCH) — vendors cannot request their own payout via API; only view them.
- No profit-and-loss export (CSV) endpoint found for the sales summary (the accumulator supports it but no export route was located).

**Mocked data / placeholders / TODOs**
- `lib/paystack.ts` refund retry unwired (see feature 3).
- `PAYOUT_LEDGER_MODE="compare"` default in `.env.example` — enforcement is opt-in.

---

## 7. Customer records and repeat orders

**Status: Done**

**Evidence**
- UI: `app/dashboard/vendor/customers/page.client.tsx`, `app/dashboard/vendor/quick-sale/page.client.tsx`
- API: `app/api/vendor/customers/`
- DB: `VendorCustomer` (`storeId`, `phone` unique per store, `name`, `email`, `firstChannel` sale channel, `tags`, `notes`, `orders`), `VendorCustomer.firstChannel`
- Repeat: `app/dashboard/vendor/quick-sale/repeat-prefill.ts` (+ test `repeat-prefill.test.ts`)

**What's left**
- No customer merge/deduplicate beyond phone uniqueness per store.
- No customer group/segmentation beyond `tags`.

**Mocked data / placeholders / TODOs**
- None.

---

## 8. Low-stock alerts and reorder reminders

**Status: Done** (alerts) / **Partial** (reorder reminders)

**Evidence**
- UI: `app/dashboard/vendor/restock/page.client.tsx`; notifications surface via `components/NotificationBell.tsx` (in-app). No dedicated low-stock dashboard screen found.
- API: `app/api/cron/low-stock-alerts/route.ts`
- DB: `Product.lowStockThreshold`, `Product.lowStockAlertedAt`; `RestockOrder` (`status`, `expectedArrivalDate`, `actualArrivalDate`), `PurchaseOrder` / `PurchaseOrderItem` / `Supplier` (reordering from suppliers)
- Logic: `lib/low-stock-alerts.ts` (atomic claim, skips products with variants, recovery clears alert when back above threshold, max 500/run, max 5 per vendor message)

**What's left**
- Alerts are in-app only (`createNotification` `LOW_STOCK`); no email/SMS channel for low stock.
- Alerts skip any product that has variants (variant stock tracked independently), so variant-based products never trigger a low-stock alert.
- Reorder reminders exist as restock/purchase-order records but there is no automated "time to reorder" nudge beyond the low-stock alert itself.

**Mocked data / placeholders / TODOs**
- None.

---

## 9. Daily summary (dashboard, WhatsApp or SMS)

**Status: Done** (dashboard + email) / **Partial** (WhatsApp or SMS)

**Evidence**
- UI: `app/dashboard/vendor/settings/page.client.tsx` (`notifyDailySummary`, `notificationChannels`), vendor dashboard overview
- API: `app/api/cron/daily-sales-summary/route.ts`
- DB: `VendorSettings.notifyDailySummary`, `VendorSettings.lastDailySummaryDate` (atomic per-day claim), `Notification` type `DAILY_SUMMARY`
- Logic: `lib/daily-summary.ts` (19:00 Accra, paid + manual orders scope, profit before other expenses, orders to dispatch, unpaid receivables, email via `sendVendorDailySummaryEmail`)

**What's left**
- WhatsApp and SMS delivery are NOT implemented — `daily-summary.ts:1` comment states "in-app only"; notification channels are stored as JSON but no WhatsApp/SMS provider integration exists.
- Cron must be triggered externally (Vercel cron / `CRON_SECRET`); no self-hosted scheduler in repo.

**Mocked data / placeholders / TODOs**
- None.

---

# Security findings

## Seller data isolation — Done, with minor gaps

- Vendor order API scopes every query to the authenticated vendor's store (`productIds` from `store.products`, then `items: { some: { productId: { in: productIds } } }`) — `app/api/vendor/orders/route.ts:123`.
- Manual-order creation validates `product.storeId === store.id` before writing — `app/api/vendor/manual-orders/route.ts:222`.
- Vendor payouts: VENDOR role scoped to `where.storeId = store.id`; ADMIN/SUPER_ADMIN can list all or filter by `vendorId` — `app/api/vendor/payouts/route.ts:39-52`.
- Receipts are public by token (`source: 'MANUAL'` only) but the token is 128-bit random and the select list excludes cost price/delivery cost — `lib/receipts.ts:49-90`.
- Gap: no vendor-scoped middleware at the route level; isolation is per-handler. A new vendor route added without a store-scoped `where` would leak data.

## Payment webhook verification — Done (defense-in-depth gap)

- `app/api/webhook/paystack/route.ts:25-37` verifies Paystack HMAC-SHA512 over the raw body with `crypto.timingSafeEqual` — but **only for refund events**.
- Order and manual-order events rely on each handler verifying its own signature, and both do: `lib/webhooks/order-webhook-handler.ts:18-38`, `lib/webhooks/manual-order-webhook-handler.ts:14-27`.
- Risk: a future handler added to the dispatcher prefix table that does not verify the signature would be executed unsigned, because the dispatcher does not blanket-verify non-refund events.

## Exposed secrets — Partial

- `.env` exists locally but is gitignored (`.gitignore` includes `.env*`); it is **not** in the repository. Contents could not be verified without reading local secrets (not done).
- `.env.example` is committed with `PAYSTACK_SECRET_KEY=""`, `CRON_SECRET=""`, `BREVO_API_KEY=""` — placeholders that must be set before deploy; unset `CRON_SECRET` leaves cron endpoints unprotected if auth relies on it.
- `.env.example` does **not** include `JWT_SECRET`, though `README.md` and `lib/auth-middleware.ts` require it.
- `NEXT_PUBLIC_*` values (`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_PAYLINK_ENABLED`) are browser-exposed by design.

## Other
- `Order.idempotencyKey` + advisory lock (`pg_advisory_xact_lock`) protects manual-order double creation — `app/api/vendor/manual-orders/route.ts:295`.
- Refund idempotency: `Refund.idempotencyKey` `@unique` — `prisma/schema.prisma:2699`.

---

# Prioritised task list (smallest useful steps first)

1. **Set `JWT_SECRET`, `PAYSTACK_SECRET_KEY`, `CRON_SECRET` in production `.env`** (currently missing/empty placeholders; `.env` is gitignored so it never reaches the repo).
2. **Add blanket webhook signature verification at the dispatcher** (`app/api/webhook/paystack/route.ts`) for all events, so a new handler cannot be added unsigned (defense in depth).
3. **Wire WhatsApp/SMS delivery for daily summary** (`lib/daily-summary.ts`) — currently in-app + email only.
4. **Extend digital receipts to online orders** — `lib/receipts.ts` and `app/api/receipt/[token]/pay/route.ts` filter `source: 'MANUAL'`.
5. **Add low-stock alert email channel** — `lib/low-stock-alerts.ts` is in-app only and skips products with variants.
6. **Add vendor payout-request endpoint** — payout creation is admin-only; vendors cannot request a payout.
7. **Implement delivery booking/courier assignment** — only statuses/fulfillment events exist today.
8. **Add sales-report CSV export** — accumulator exists; no export route.
