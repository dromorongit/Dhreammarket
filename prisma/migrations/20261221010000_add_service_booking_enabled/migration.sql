-- Additive migration: service.bookingEnabled opt-in flag.
-- No existing tables or columns are modified.
ALTER TABLE "services" ADD COLUMN "bookingEnabled" boolean NOT NULL DEFAULT false;
