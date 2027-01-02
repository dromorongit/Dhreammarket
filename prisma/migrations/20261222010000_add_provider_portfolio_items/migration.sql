-- Additive migration: ProviderPortfolioItem.
-- Creates a new table only; no existing tables or columns are modified.
CREATE TABLE IF NOT EXISTS "provider_portfolio_items" (
  "id"            TEXT NOT NULL,
  "storeId"      TEXT NOT NULL,
  "serviceId"    TEXT,
  "imageUrl"     TEXT NOT NULL,
  "caption"       TEXT,
  "sortOrder"    INTEGER NOT NULL DEFAULT 0,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "provider_portfolio_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "provider_portfolio_items_store_id_idx"
  ON "provider_portfolio_items" ("storeId");

CREATE INDEX IF NOT EXISTS "provider_portfolio_items_store_id_sort_order_idx"
  ON "provider_portfolio_items" ("storeId", "sortOrder");

ALTER TABLE "provider_portfolio_items"
  ADD CONSTRAINT "provider_portfolio_items_store_id_fkey"
  FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "provider_portfolio_items"
  ADD CONSTRAINT "provider_portfolio_items_service_id_fkey"
  FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;