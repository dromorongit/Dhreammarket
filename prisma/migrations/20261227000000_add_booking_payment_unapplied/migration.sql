-- Additive migration: flag a booking payment whose money cannot apply to the
-- booking (a duplicate charge on a confirmed booking, a late charge, or a
-- wrong amount/currency). Such a payment is settled PAID but marked unapplied
-- so refund policy, cancel flows, owed-detection and payouts ignore it.
--
-- unapplied defaults to false; no existing data is modified or deleted.

-- AddColumn
ALTER TABLE "booking_payments" ADD COLUMN "unapplied" BOOLEAN NOT NULL DEFAULT false;
