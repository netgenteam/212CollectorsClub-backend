-- Story 23.1 (AD-112, FR-162/165/166): configurable manual payment methods. Additive: existing rows are
-- not touched (new columns are nullable).
--
-- ROLLBACK (manual):
--   DROP INDEX "Proof_Of_Payments_referenceKey_idx";
--   ALTER TABLE "Proof_Of_Payments" DROP COLUMN "reference", DROP COLUMN "referenceKey";
--   ALTER TABLE "Orders" DROP COLUMN "paymentSnapshot";
--   DROP TABLE "Payment_Method_Wallets", "Payment_Method_Configs";
--   DROP TYPE "ManualPaymentMethod";
-- (the PaymentRail values of the previous migration stay.)

-- CreateEnum
CREATE TYPE "ManualPaymentMethod" AS ENUM ('PAGO_MOVIL', 'BINANCE_PAY', 'BINANCE_ONCHAIN');

-- CreateTable
CREATE TABLE "Payment_Method_Configs" (
    "method" "ManualPaymentMethod" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "data" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedByAdminId" UUID,

    CONSTRAINT "Payment_Method_Configs_pkey" PRIMARY KEY ("method")
);

-- CreateTable
CREATE TABLE "Payment_Method_Wallets" (
    "id" UUID NOT NULL,
    "asset" VARCHAR(10) NOT NULL,
    "network" VARCHAR(12) NOT NULL,
    "address" VARCHAR(128) NOT NULL,
    "memo" VARCHAR(64),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Payment_Method_Wallets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Payment_Method_Wallets_asset_network_key" ON "Payment_Method_Wallets"("asset", "network");

-- AlterTable
ALTER TABLE "Orders" ADD COLUMN "paymentSnapshot" JSONB;

-- AlterTable
ALTER TABLE "Proof_Of_Payments" ADD COLUMN "reference" VARCHAR(100),
ADD COLUMN "referenceKey" VARCHAR(110);

-- CreateIndex
CREATE INDEX "Proof_Of_Payments_referenceKey_idx" ON "Proof_Of_Payments"("referenceKey");

-- Seed: exactly one disabled, empty row per method (idempotent).
INSERT INTO "Payment_Method_Configs" ("method", "enabled", "data", "version", "updatedAt")
VALUES ('PAGO_MOVIL', false, '{}', 1, CURRENT_TIMESTAMP),
       ('BINANCE_PAY', false, '{}', 1, CURRENT_TIMESTAMP),
       ('BINANCE_ONCHAIN', false, '{}', 1, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
