-- Additive migration: mark ServiceReview rows as verified purchases (linked to a completed, paid booking).
-- No existing tables or columns are modified.
ALTER TABLE "service_reviews" ADD COLUMN IF NOT EXISTS "isVerifiedPurchase" boolean NOT NULL DEFAULT false;
