-- Add low-stock alert support for product variants
-- Adds lowStockAlertedAt column to product_variants table.

ALTER TABLE "product_variants" ADD COLUMN "lowStockAlertedAt" TIMESTAMP(3);