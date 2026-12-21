-- Additive migration: booking dispute evidence uploads.
-- Creates a new table only; no existing tables or columns are modified.
CREATE TABLE IF NOT EXISTS "booking_dispute_evidence" (
  "id"            text NOT NULL PRIMARY KEY,
  "disputeId"     text NOT NULL,
  "uploadedById"  text NOT NULL,
  "url"           text NOT NULL,
  "fileName"      text,
  "mimeType"      text,
  "sizeBytes"     integer,
  "createdAt"     timestamp with time zone NOT NULL DEFAULT now(),

  CONSTRAINT "booking_dispute_evidence_disputeId_fkey"
    FOREIGN KEY ("disputeId") REFERENCES "booking_disputes"("id") ON DELETE CASCADE,
  CONSTRAINT "booking_dispute_evidence_uploadedById_fkey"
    FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "booking_dispute_evidence_disputeId_idx" ON "booking_dispute_evidence"("disputeId");
CREATE INDEX IF NOT EXISTS "booking_dispute_evidence_uploadedById_idx" ON "booking_dispute_evidence"("uploadedById");
