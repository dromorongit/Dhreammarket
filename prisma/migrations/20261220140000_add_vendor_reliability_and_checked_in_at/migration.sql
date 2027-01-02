-- Additive migration: vendor_reliability snapshot table and bookings.checkedInAt.
-- No existing tables or columns are modified.
ALTER TABLE "bookings" ADD COLUMN "checkedInAt" timestamp(3);

CREATE TABLE "vendor_reliability" (
  "id" text NOT NULL,
  "storeId" text NOT NULL,
  "acceptanceRate" double precision NOT NULL DEFAULT 0,
  "onTimeRate" double precision NOT NULL DEFAULT 0,
  "completionRate" double precision NOT NULL DEFAULT 0,
  "noShowRate" double precision NOT NULL DEFAULT 0,
  "cancellationRate" double precision NOT NULL DEFAULT 0,
  "medianResponseMins" double precision NOT NULL DEFAULT 0,
  "repeatClientRate" double precision NOT NULL DEFAULT 0,
  "sampleSize" integer NOT NULL DEFAULT 0,
  "updatedAt" timestamp(3) NOT NULL DEFAULT now(),

  CONSTRAINT "vendor_reliability_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vendor_reliability_storeId_key" ON "vendor_reliability"("storeId");

ALTER TABLE "vendor_reliability"
  ADD CONSTRAINT "vendor_reliability_storeId_fkey"
  FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE;
