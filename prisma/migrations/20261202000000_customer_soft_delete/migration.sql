-- Soft-delete customers so historical sales and invoices retain their relation.
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Customer_shopId_deletedAt_idx" ON "Customer"("shopId", "deletedAt");
