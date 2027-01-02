-- Additive: record the payment method on booking_payments so offline
-- (walk-in / WhatsApp) payments can be tagged and excluded from platform
-- payouts and Paystack refund flows. Nullable so existing rows are unaffected.

ALTER TABLE "booking_payments" ADD COLUMN IF NOT EXISTS "method" TEXT;
