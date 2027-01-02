-- Add nullable timestamps for once-only booking cron delivery.
-- reminderSentAt: stamps when a 24h customer reminder was last sent.
-- stuckNudgeAt: stamps when a stuck nudge was last sent.
-- Additive only: no existing data is modified or deleted.

-- AddColumn
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "stuckNudgeAt" timestamp(3) without time zone;
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "reminderSentAt" timestamp(3) without time zone;
