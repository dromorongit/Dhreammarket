-- Additive migration: ProductServiceLink (product <-> service) and bookings.sourceProductId.
-- Only adds a new table and a nullable column; no existing tables or columns are modified.

-- CreateTable
CREATE TABLE "product_service_links" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_service_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "product_service_links_productId_serviceId_key" ON "product_service_links"("productId", "serviceId");

-- CreateIndex
CREATE INDEX "product_service_links_productId_idx" ON "product_service_links"("productId");

-- CreateIndex
CREATE INDEX "product_service_links_serviceId_idx" ON "product_service_links"("serviceId");

-- AddForeignKey
ALTER TABLE "product_service_links" ADD CONSTRAINT "product_service_links_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "product_service_links" ADD CONSTRAINT "product_service_links_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddColumn
ALTER TABLE "bookings" ADD COLUMN "sourceProductId" TEXT;
