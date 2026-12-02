-- Story 23.1 (AD-112): new manual payment rails. Only adds enum values: PostgreSQL does not allow
-- a value added in a transaction to be used in the same one, so nothing uses them here.
--
-- ROLLBACK: values added to "PaymentRail" cannot be removed (they are harmless; noted in the runbook).

-- AlterEnum
ALTER TYPE "PaymentRail" ADD VALUE IF NOT EXISTS 'BINANCE_PAY';
ALTER TYPE "PaymentRail" ADD VALUE IF NOT EXISTS 'BINANCE_ONCHAIN';
