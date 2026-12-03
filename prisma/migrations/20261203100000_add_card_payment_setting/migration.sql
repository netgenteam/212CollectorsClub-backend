-- Admin switch of the card rail (Stripe) in «Métodos de pago». Singleton (id = 1), seeded OFF:
-- Stripe stays hidden from checkout until an admin turns it on (STRIPE_ENABLED still applies on top).
--
-- ROLLBACK (manual):
--   DROP TABLE "Card_Payment_Settings";

-- CreateTable
CREATE TABLE "Card_Payment_Settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "stripeEnabled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedByAdminId" UUID,

    CONSTRAINT "Card_Payment_Settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Card_Payment_Settings_singleton" CHECK ("id" = 1)
);

-- Seed: the single row, OFF (idempotent).
INSERT INTO "Card_Payment_Settings" ("id", "stripeEnabled", "version", "updatedAt")
VALUES (1, false, 1, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
