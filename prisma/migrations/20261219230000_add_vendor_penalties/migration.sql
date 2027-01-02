-- Add vendor_penalties table to record penalties for vendor-initiated
-- cancellations and provider no-shows. Additive migration: no existing
-- tables or columns are modified.
CREATE TYPE "VendorPenaltyType" AS ENUM ('PROVIDER_NO_SHOW', 'VENDOR_CANCEL');

CREATE TYPE "VendorPenaltyStatus" AS ENUM ('ACTIVE', 'WAIVED');

CREATE TABLE "vendor_penalties" (
  "id" text NOT NULL,
  "storeId" text NOT NULL,
  "bookingId" text NOT NULL,
  "type" "VendorPenaltyType" NOT NULL,
  "status" "VendorPenaltyStatus" NOT NULL DEFAULT 'ACTIVE',
  "note" text,
  "createdAt" timestamp(3) NOT NULL DEFAULT now(),

  CONSTRAINT "vendor_penalties_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "vendor_penalties_storeId_idx" ON "vendor_penalties"("storeId");
CREATE INDEX "vendor_penalties_bookingId_idx" ON "vendor_penalties"("bookingId");
CREATE UNIQUE INDEX "vendor_penalties_bookingId_type_key" ON "vendor_penalties"("bookingId", "type");

ALTER TABLE "vendor_penalties"
  ADD CONSTRAINT "vendor_penalties_storeId_fkey"
  FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE;

ALTER TABLE "vendor_penalties"
  ADD CONSTRAINT "vendor_penalties_bookingId_fkey"
  FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE CASCADE;
