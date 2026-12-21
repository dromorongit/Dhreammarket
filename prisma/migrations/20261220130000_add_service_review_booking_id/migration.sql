-- Additive migration: link ServiceReview to a Booking via nullable, unique bookingId.
-- No existing tables or columns are modified.
ALTER TABLE "service_reviews" ADD COLUMN "bookingId" text;

ALTER TABLE "service_reviews"
  ADD CONSTRAINT "service_reviews_booking_id_key" UNIQUE ("bookingId");

ALTER TABLE "service_reviews"
  ADD CONSTRAINT "service_reviews_booking_id_fkey"
  FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE SET NULL;
