-- Additive migration: shared refund claim lock table.
-- Used by all refund paths (admin refund route, dispute resolve route,
-- refundBooking transition route) to serialize concurrent refund attempts
-- and to survive partial failures with retry-safe intent storage.
-- Only adds a new table; no existing tables or columns are modified.

-- CreateTable
CREATE TABLE "booking_refund_claims" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "bookingId" TEXT NOT NULL UNIQUE,
    "claimToken" TEXT UNIQUE,
    "claimedAt" TIMESTAMP(3),
    "intent" JSONB,
    "progress" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "booking_refund_claims_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
