-- Packs and wholesale lots.
-- A product can now be sold three ways: by the unit, as a wholesale lot
-- (wholesaleMinQty units together) and as a pack (packQty units together).

ALTER TABLE "Product" ADD COLUMN "packQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD COLUMN "packPriceKobo" INTEGER NOT NULL DEFAULT 0;

-- Wholesale price used to be PER UNIT once the customer bought at least
-- wholesaleMinQty. It is now the price of the whole lot. Convert so every
-- existing product charges exactly the same for one full lot as before.
UPDATE "Product"
SET "wholesalePriceKobo" = "wholesalePriceKobo" * GREATEST("wholesaleMinQty", 1)
WHERE "wholesalePriceKobo" > 0;

-- Tell every till to download the catalogue again (prices changed meaning).
UPDATE "Organization" SET "catalogVersion" = "catalogVersion" + 1;
UPDATE "Product" p SET "version" = o."catalogVersion"
FROM "Organization" o WHERE p."organizationId" = o.id;

ALTER TABLE "SaleItem" ADD COLUMN "sellUnit" TEXT NOT NULL DEFAULT 'UNIT';
ALTER TABLE "SaleItem" ADD COLUMN "sellQty" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "SaleItem" ADD COLUMN "sellSize" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "SaleItem" ADD COLUMN "sellPriceKobo" INTEGER NOT NULL DEFAULT 0;
