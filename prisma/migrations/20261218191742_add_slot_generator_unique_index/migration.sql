-- Add unique index for idempotent slot generation
-- This prevents duplicate slots for the same service at the same time
CREATE UNIQUE INDEX IF NOT EXISTS "booking_slots_serviceId_startAt_endAt_key" ON "booking_slots"("serviceId", "startAt", "endAt");
