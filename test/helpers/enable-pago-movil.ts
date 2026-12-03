import 'dotenv/config';
import pg from 'pg';

/** Valid Pago Móvil collection data (passes `validatePaymentMethodData`). */
export const PAGO_MOVIL_TEST_DATA = {
  bankName: 'Banco de Prueba',
  bankCode: '0105',
  phone: '04121234567',
  holderIdDoc: 'V-12345678',
  holderName: 'Tienda 212 Test',
  instructions: 'Transferencia de prueba',
};

/**
 * Story 23.3: the hard-coded PLACEHOLDER account is gone, so a checkout only works when Pago Móvil
 * is configured and enabled (A120). Most e2e suites exercise checkout with `pago_movil`; this setup
 * file (e2e only, runs before each spec file, against the throw-away test database) configures it
 * directly in the DB. Suites that test (un)availability or write the config themselves (the
 * `payment-methods*` / `checkout-payment-methods` specs) reset it in their own `beforeAll`, which runs after.
 */
export async function enablePagoMovil(client: pg.Client): Promise<void> {
  await client.query(
    `UPDATE "Payment_Method_Configs"
        SET "enabled" = true, "data" = $1::jsonb, "version" = "version" + 1
      WHERE "method" = 'PAGO_MOVIL'`,
    [JSON.stringify(PAGO_MOVIL_TEST_DATA)],
  );
}

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await enablePagoMovil(client);
  } finally {
    await client.end();
  }
});

/**
 * The card rail admin switch is seeded OFF; most e2e suites check out by Stripe (fake client), so it
 * is turned ON here. Suites that test the switch itself set it in their own `beforeAll`.
 */
beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `UPDATE "Card_Payment_Settings" SET "stripeEnabled" = true, "version" = "version" + 1 WHERE "id" = 1`,
    );
  } finally {
    await client.end();
  }
});
