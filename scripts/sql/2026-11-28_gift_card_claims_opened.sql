-- Gift card claim links — track whether the customer opened the link (2026-11-28).
ALTER TABLE "GiftCardClaim" ADD COLUMN IF NOT EXISTS "openedAt" TIMESTAMP(3);
ALTER TABLE "GiftCardClaim" ADD COLUMN IF NOT EXISTS "openCount" INTEGER NOT NULL DEFAULT 0;
