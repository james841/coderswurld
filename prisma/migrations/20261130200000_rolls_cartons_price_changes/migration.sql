-- Rolls and cartons (sold like packs), and a record of every price change.

ALTER TABLE "Product" ADD COLUMN "rollQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD COLUMN "rollPriceKobo" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD COLUMN "cartonQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD COLUMN "cartonPriceKobo" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD COLUMN "priceChangedAt" TIMESTAMP(3);

CREATE TABLE "PriceChange" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "oldKobo" INTEGER NOT NULL,
    "newKobo" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'EDIT',
    "userName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PriceChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PriceChange_organizationId_createdAt_idx" ON "PriceChange"("organizationId", "createdAt");
CREATE INDEX "PriceChange_productId_idx" ON "PriceChange"("productId");
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tills download the catalogue again to get the new fields.
UPDATE "Organization" SET "catalogVersion" = "catalogVersion" + 1;
UPDATE "Product" p SET "version" = o."catalogVersion"
FROM "Organization" o WHERE p."organizationId" = o.id;
