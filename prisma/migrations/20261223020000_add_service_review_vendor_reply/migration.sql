-- Additive migration: ServiceReview vendor reply fields.
-- Only adds nullable columns to service_reviews; no existing tables or columns are modified.

-- AddColumn
ALTER TABLE "service_reviews" ADD COLUMN "vendorReply" TEXT;

-- AddColumn
ALTER TABLE "service_reviews" ADD COLUMN "vendorRepliedAt" TIMESTAMP(3);

-- AddColumn
ALTER TABLE "service_reviews" ADD COLUMN "vendorRepliedBy" TEXT;
