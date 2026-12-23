-- Additive migration: Booking.customerAddress for at-customer services.
-- Creates a new column only; no existing tables or columns are modified.
ALTER TABLE "bookings" ADD COLUMN "customerAddress" TEXT;