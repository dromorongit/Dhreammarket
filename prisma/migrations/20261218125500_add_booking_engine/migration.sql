-- CreateEnum
CREATE TYPE "DisputeStatus" AS ENUM ('OPEN', 'UNDER_REVIEW', 'RESOLVED_CUSTOMER', 'RESOLVED_VENDOR', 'RESOLVED_SPLIT', 'CLOSED');

CREATE TYPE "LocationType" AS ENUM ('AT_VENDOR', 'AT_CUSTOMER', 'ONLINE');

CREATE TYPE "BookingMode" AS ENUM ('INSTANT', 'REQUEST');

CREATE TYPE "BookingSource" AS ENUM ('ONLINE', 'WALK_IN', 'WHATSAPP');

CREATE TYPE "BookingStatus" AS ENUM ('PENDING', 'CONFIRMED', 'RESCHEDULED', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'DISPUTED', 'REFUNDED');

CREATE TYPE "BookingSlotStatus" AS ENUM ('AVAILABLE', 'FULLY_BOOKED', 'CANCELLED', 'PAST');

CREATE TYPE "ActorType" AS ENUM ('CUSTOMER', 'VENDOR', 'ADMIN', 'SYSTEM');

CREATE TYPE "PaymentType" AS ENUM ('DEPOSIT', 'BALANCE', 'REFUND');

-- Add HELD to existing PayoutStatus enum
ALTER TYPE "PayoutStatus" ADD VALUE IF NOT EXISTS 'HELD';

-- Add booking notification types
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BOOKING_CREATED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BOOKING_CONFIRMED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BOOKING_CANCELLED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BOOKING_COMPLETED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BOOKING_REMINDER';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SLOT_AVAILABLE';

-- CreateTable: booking_slots
CREATE TABLE "booking_slots" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "bookedCount" INTEGER NOT NULL DEFAULT 0,
    "price" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'GHS',
    "status" "BookingSlotStatus" NOT NULL DEFAULT 'AVAILABLE',
    "recurrenceRule" TEXT,
    "recurrenceEndAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_slots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "booking_slots_booked_count_check" CHECK ("bookedCount" >= 0 AND "bookedCount" <= "capacity")
);

CREATE INDEX "booking_slots_serviceId_startAt_idx" ON "booking_slots"("serviceId", "startAt");
CREATE INDEX "booking_slots_vendorId_startAt_idx" ON "booking_slots"("vendorId", "startAt");
CREATE INDEX "booking_slots_storeId_startAt_idx" ON "booking_slots"("storeId", "startAt");
CREATE INDEX "booking_slots_status_startAt_idx" ON "booking_slots"("status", "startAt");

-- CreateTable: bookings
CREATE TABLE "bookings" (
    "id" TEXT NOT NULL,
    "slotId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "customerId" TEXT,
    "vendorId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'GHS',
    "status" "BookingStatus" NOT NULL DEFAULT 'PENDING',
    "source" "BookingSource" NOT NULL DEFAULT 'ONLINE',
    "confirmedAt" TIMESTAMP(3),
    "rescheduledAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "noShowAt" TIMESTAMP(3),
    "disputedAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "guestName" TEXT,
    "guestPhone" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "servicePrice" DECIMAL(12,2) NOT NULL,
    "travelFee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "depositAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "balanceDue" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "policySnapshot" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bookings_customer_or_guest_check" CHECK (
        ("customerId" IS NOT NULL) OR ("guestName" IS NOT NULL AND "guestPhone" IS NOT NULL)
    )
);

CREATE INDEX "bookings_slotId_idx" ON "bookings"("slotId");
CREATE INDEX "bookings_customerId_createdAt_idx" ON "bookings"("customerId", "createdAt");
CREATE INDEX "bookings_vendorId_createdAt_idx" ON "bookings"("vendorId", "createdAt");
CREATE INDEX "bookings_storeId_createdAt_idx" ON "bookings"("storeId", "createdAt");
CREATE INDEX "bookings_status_createdAt_idx" ON "bookings"("status", "createdAt");

-- CreateTable: availability_rules
CREATE TABLE "availability_rules" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "availability_rules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "availability_rules_serviceId_idx" ON "availability_rules"("serviceId");
CREATE UNIQUE INDEX "availability_rules_serviceId_dayOfWeek_startTime_endTime_key" ON "availability_rules"("serviceId", "dayOfWeek", "startTime", "endTime");

-- CreateTable: blocked_dates
CREATE TABLE "blocked_dates" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT,
    "isRecurring" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blocked_dates_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "blocked_dates_serviceId_date_idx" ON "blocked_dates"("serviceId", "date");

-- CreateTable: booking_status_history
CREATE TABLE "booking_status_history" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "status" "BookingStatus" NOT NULL,
    "changedBy" TEXT,
    "actorType" "ActorType" NOT NULL,
    "notes" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_status_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "booking_status_history_bookingId_idx" ON "booking_status_history"("bookingId");
CREATE INDEX "booking_status_history_createdAt_idx" ON "booking_status_history"("createdAt");

-- CreateTable: service_policies
CREATE TABLE "service_policies" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "depositPct" INTEGER NOT NULL DEFAULT 0,
    "cancelWindowHours" INTEGER NOT NULL DEFAULT 24,
    "cancelRefundPct" INTEGER NOT NULL DEFAULT 100,
    "lateCancelWindowHours" INTEGER NOT NULL DEFAULT 2,
    "lateCancelRefundPct" INTEGER NOT NULL DEFAULT 50,
    "noShowRefundPct" INTEGER NOT NULL DEFAULT 0,
    "providerNoShowRefundPct" INTEGER NOT NULL DEFAULT 100,
    "lateArrivalMins" INTEGER NOT NULL DEFAULT 15,
    "rescheduleWindowHours" INTEGER NOT NULL DEFAULT 24,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "service_policies_categoryId_key" ON "service_policies"("categoryId");

-- CreateTable: booking_disputes
CREATE TABLE "booking_disputes" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "status" "DisputeStatus" NOT NULL DEFAULT 'OPEN',
    "customerClaim" TEXT,
    "vendorResponse" TEXT,
    "adminNotes" TEXT,
    "resolution" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_disputes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "booking_disputes_bookingId_key" ON "booking_disputes"("bookingId");
CREATE INDEX "booking_disputes_status_idx" ON "booking_disputes"("status");

-- CreateTable: booking_payments
CREATE TABLE "booking_payments" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "type" "PaymentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'GHS',
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "reference" TEXT NOT NULL,
    "paystackRef" TEXT,
    "paystackRefundRef" TEXT,
    "authorizationUrl" TEXT,
    "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_payments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "booking_payments_reference_key" ON "booking_payments"("reference");
CREATE INDEX "booking_payments_bookingId_idx" ON "booking_payments"("bookingId");
CREATE INDEX "booking_payments_paystackRef_idx" ON "booking_payments"("paystackRef");
CREATE INDEX "booking_payments_paystackRefundRef_idx" ON "booking_payments"("paystackRefundRef");

-- Add columns to Service (nullable or with defaults)
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "durationMins" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "depositAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "locationType" "LocationType" NOT NULL DEFAULT 'AT_VENDOR';
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "serviceArea" TEXT;
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "travelFee" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "bufferMins" INTEGER NOT NULL DEFAULT 15;
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "bookingMode" "BookingMode" NOT NULL DEFAULT 'INSTANT';

-- Foreign Keys for new tables (ON DELETE RESTRICT)
ALTER TABLE "booking_slots" ADD CONSTRAINT "booking_slots_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "booking_slots" ADD CONSTRAINT "booking_slots_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "booking_slots" ADD CONSTRAINT "booking_slots_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bookings" ADD CONSTRAINT "bookings_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "booking_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "availability_rules" ADD CONSTRAINT "availability_rules_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "blocked_dates" ADD CONSTRAINT "blocked_dates_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "booking_status_history" ADD CONSTRAINT "booking_status_history_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- NO FK on changedBy (nullable, no FK)

ALTER TABLE "service_policies" ADD CONSTRAINT "service_policies_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "service_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "booking_disputes" ADD CONSTRAINT "booking_disputes_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Update VendorPayout: add bookingIds, paidBy (keep amount as DOUBLE PRECISION)
ALTER TABLE "vendor_payouts" ADD COLUMN IF NOT EXISTS "bookingIds" TEXT[] DEFAULT '{}';
ALTER TABLE "vendor_payouts" ADD COLUMN IF NOT EXISTS "paidBy" TEXT;