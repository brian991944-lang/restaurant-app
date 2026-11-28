-- Gift card claim links — what `prisma db push` creates for GiftCardClaim (2026-11-28).
CREATE TABLE IF NOT EXISTS "GiftCardClaim" (
  "id"              TEXT NOT NULL,
  "token"           TEXT NOT NULL,
  "amountCents"     INTEGER NOT NULL,
  "toastCheck"      TEXT,
  "issuedByName"    TEXT NOT NULL,
  "firmaPath"       TEXT,
  "firmaBox"        TEXT,
  "confirmedAt"     TIMESTAMP(3),
  "confirmedByName" TEXT,
  "expiresAt"       TIMESTAMP(3) NOT NULL,
  "claimedAt"       TIMESTAMP(3),
  "giftCardId"      TEXT,
  "cancelledAt"     TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GiftCardClaim_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "GiftCardClaim_token_key" ON "GiftCardClaim"("token");
CREATE UNIQUE INDEX IF NOT EXISTS "GiftCardClaim_giftCardId_key" ON "GiftCardClaim"("giftCardId");
CREATE INDEX IF NOT EXISTS "GiftCardClaim_createdAt_idx" ON "GiftCardClaim"("createdAt");
DO $$ BEGIN
  ALTER TABLE "GiftCardClaim" ADD CONSTRAINT "GiftCardClaim_giftCardId_fkey"
    FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE "GiftCardClaim" ENABLE ROW LEVEL SECURITY;
