-- Returned receipts: who returned it and when.
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3);
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "voidedById" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "voidedByName" TEXT;

-- The shop's own selling units (Bag, Crate, ...) on each product.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "extraUnits" JSONB NOT NULL DEFAULT '[]';

-- The name of that unit on each sale line, for receipts.
ALTER TABLE "SaleItem" ADD COLUMN IF NOT EXISTS "sellName" TEXT;
