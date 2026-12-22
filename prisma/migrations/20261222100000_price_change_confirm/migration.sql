-- Price changes can now be ticked off on the dashboard once the shelf labels
-- are done. Until then they stay on the dashboard (for up to 30 days).
ALTER TABLE "PriceChange" ADD COLUMN "confirmedAt" TIMESTAMP(3);
ALTER TABLE "PriceChange" ADD COLUMN "confirmedByName" TEXT;

CREATE INDEX "PriceChange_organizationId_confirmedAt_idx" ON "PriceChange"("organizationId", "confirmedAt");

-- Changes older than 7 days had already left the dashboard under the old rule.
-- Mark them done so they do not come back after this update.
UPDATE "PriceChange"
SET "confirmedAt" = "createdAt" + INTERVAL '7 days'
WHERE "createdAt" < NOW() - INTERVAL '7 days';
