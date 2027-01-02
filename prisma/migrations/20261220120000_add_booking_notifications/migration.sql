-- Add booking_notifications idempotency ledger and new booking notification types.
-- Additive migration: no existing tables or columns are modified or removed.

ALTER TYPE "NotificationType" ADD VALUE 'BOOKING_DECLINED';
ALTER TYPE "NotificationType" ADD VALUE 'BOOKING_RESCHEDULED';
ALTER TYPE "NotificationType" ADD VALUE 'REFUND_COMPLETED';
ALTER TYPE "NotificationType" ADD VALUE 'DISPUTE_OPENED';
ALTER TYPE "NotificationType" ADD VALUE 'DISPUTE_RESOLVED';

CREATE TABLE "booking_notifications" (
  "id" text NOT NULL,
  "bookingId" text NOT NULL,
  "type" "NotificationType" NOT NULL,
  "recipientUserId" text NOT NULL,
  "dedupeKey" text NOT NULL DEFAULT '',
  "createdAt" timestamp(3) NOT NULL DEFAULT now(),

  CONSTRAINT "booking_notifications_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "booking_notifications_bookingId_idx" ON "booking_notifications"("bookingId");
CREATE INDEX "booking_notifications_recipientUserId_idx" ON "booking_notifications"("recipientUserId");
CREATE UNIQUE INDEX "booking_notifications_bookingId_type_recipientUserId_dedupeKey_key" ON "booking_notifications"("bookingId", "type", "recipientUserId", "dedupeKey");

ALTER TABLE "booking_notifications"
  ADD CONSTRAINT "booking_notifications_bookingId_fkey"
  FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE CASCADE;
