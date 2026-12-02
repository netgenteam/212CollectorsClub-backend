/**
 * Story 23.1 (AD-112..114): migration seed + PaymentMethodsService against the throw-away database.
 */
import { Test, TestingModule } from '@nestjs/testing';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PaymentMethodsService } from './../src/payment-methods/payment-methods.service.js';
import type { ManualPaymentMethodKey } from './../src/payment-methods/payment-catalog.js';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const evm = (c: string) => `0x${c.repeat(40)}`;
const tron = `T${B58.slice(0, 33)}`;
const PM = {
  bankName: 'Banesco',
  bankCode: '0134',
  phone: '04121234567',
  holderIdDoc: 'V-12345678',
  holderName: 'Juan Perez',
};

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    const r = (
      e as { getResponse?: () => { errorCode?: string } }
    ).getResponse?.();
    return r?.errorCode ?? `ERR:${String(e)}`;
  }
  return 'OK';
};
const detailsOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (
      e as { getResponse: () => { details?: Record<string, unknown> } }
    ).getResponse().details;
  }
  return undefined;
};

describe('Payment methods (23.1)', () => {
  let mod: TestingModule;
  let prisma: PrismaService;
  let svc: PaymentMethodsService;

  const reset = async () => {
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
  };
  const ver = async (m: ManualPaymentMethodKey) => (await svc.get(m)).version;

  beforeAll(async () => {
    mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await mod.init();
    prisma = mod.get(PrismaService);
    svc = mod.get(PaymentMethodsService);
    await reset();
  });
  afterEach(reset);
  afterAll(async () => {
    await reset();
    await mod.close();
  });

  it('seed: exactly 3 disabled empty rows; re-running the INSERT does not duplicate', async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Payment_Method_Configs" ("method","enabled","data","version","updatedAt")
       VALUES ('PAGO_MOVIL', false, '{}', 1, now()), ('BINANCE_PAY', false, '{}', 1, now()),
              ('BINANCE_ONCHAIN', false, '{}', 1, now()) ON CONFLICT DO NOTHING`,
    );
    const rows = await prisma.paymentMethodConfig.findMany();
    expect(rows).toHaveLength(3);
    const all = await svc.getAll();
    expect(all.map((r) => r.method)).toEqual([
      'PAGO_MOVIL',
      'BINANCE_PAY',
      'BINANCE_ONCHAIN',
    ]);
    expect(all.every((r) => !r.enabled && r.version === 1)).toBe(true);
    expect(all[0].wallets).toBeUndefined();
    expect(all[2].wallets).toEqual([]);
  });

  it('UNIQUE(asset, network) and new columns exist', async () => {
    await prisma.paymentMethodWallet.create({
      data: { asset: 'USDT', network: 'ERC20', address: evm('a'), position: 0 },
    });
    await expect(
      prisma.paymentMethodWallet.create({
        data: {
          asset: 'USDT',
          network: 'ERC20',
          address: evm('b'),
          position: 1,
        },
      }),
    ).rejects.toThrow();
    const cols = await prisma.$queryRaw<{ c: string }[]>`
      SELECT column_name AS c FROM information_schema.columns
      WHERE (table_name='Orders' AND column_name='paymentSnapshot')
         OR (table_name='Proof_Of_Payments' AND column_name IN ('reference','referenceKey'))`;
    expect(cols).toHaveLength(3);
  });

  it('enabling an incomplete method is 422 with missing; disabled incomplete saves', async () => {
    const r = svc.save(
      'PAGO_MOVIL',
      { baseVersion: 1, enabled: true, data: {} },
      null,
    );
    expect(await codeOf(r)).toBe('PAYMENT_METHOD_INCOMPLETE');
    expect(
      (
        await detailsOf(
          svc.save(
            'PAGO_MOVIL',
            { baseVersion: 1, enabled: true, data: { bankName: 'x' } },
            null,
          ),
        )
      )?.missing,
    ).toEqual(['bankCode', 'phone', 'holderIdDoc', 'holderName']);
    const ok = await svc.save(
      'PAGO_MOVIL',
      { baseVersion: 1, enabled: false, data: { bankName: 'x' } },
      null,
    );
    expect(ok.changed).toBe(true);
    expect(ok.record.version).toBe(2);
    expect(ok.record.isAvailable).toBe(false);
  });

  it('invalid data is 422 PAYMENT_METHOD_DATA_INVALID with fields', async () => {
    const p = svc.save(
      'PAGO_MOVIL',
      { baseVersion: 1, enabled: false, data: { phone: '123' } },
      null,
    );
    expect(await detailsOf(p)).toEqual({ fields: ['phone'] });
    expect(
      await codeOf(
        svc.save(
          'BINANCE_PAY',
          { baseVersion: 1, enabled: false, data: {}, wallets: [] },
          null,
        ),
      ),
    ).toBe('PAYMENT_METHOD_DATA_INVALID');
  });

  it('save enables, same save is a no-op (no version bump), stale version is 409', async () => {
    const a = await svc.save(
      'PAGO_MOVIL',
      { baseVersion: 1, enabled: true, data: PM },
      null,
    );
    expect(a.record).toMatchObject({
      enabled: true,
      isAvailable: true,
      version: 2,
    });
    expect(a.enabledChanged).toBe(true);
    const b = await svc.save(
      'PAGO_MOVIL',
      { baseVersion: 2, enabled: true, data: PM },
      null,
    );
    expect(b.changed).toBe(false);
    expect(b.record.version).toBe(2);
    expect(
      await codeOf(
        svc.save(
          'PAGO_MOVIL',
          { baseVersion: 1, enabled: true, data: PM },
          null,
        ),
      ),
    ).toBe('PAYMENT_METHOD_VERSION_CONFLICT');
    // An active method that would become incomplete is rejected (A124).
    expect(
      await codeOf(
        svc.save(
          'PAGO_MOVIL',
          { baseVersion: 2, enabled: true, data: { ...PM, phone: '' } },
          null,
        ),
      ),
    ).toBe('PAYMENT_METHOD_INCOMPLETE');
    const c = await svc.save(
      'PAGO_MOVIL',
      { baseVersion: 2, enabled: true, data: { ...PM, holderName: 'Otro' } },
      null,
    );
    expect(c.fieldsChanged).toEqual(['holderName']);
    expect(c.record.version).toBe(3);
  });

  it('wallets: validation, duplicates, limit, replacement and pair change', async () => {
    const base = { enabled: false, data: {} };
    const w = (
      asset: string,
      network: string,
      address: string,
      extra = {},
    ) => ({
      asset,
      network,
      address,
      active: true,
      ...extra,
    });
    expect(
      await detailsOf(
        svc.save(
          'BINANCE_ONCHAIN',
          {
            ...base,
            baseVersion: 1,
            wallets: [w('USDT', 'ERC20', evm('a')), w('USDT', 'BTC', evm('b'))],
          },
          null,
        ),
      ),
    ).toMatchObject({ index: 1, reason: 'pair' });
    expect(
      await detailsOf(
        svc.save(
          'BINANCE_ONCHAIN',
          { ...base, baseVersion: 1, wallets: [w('USDT', 'TRC20', evm('a'))] },
          null,
        ),
      ),
    ).toMatchObject({ index: 0, reason: 'address' });
    expect(
      await codeOf(
        svc.save(
          'BINANCE_ONCHAIN',
          {
            ...base,
            baseVersion: 1,
            wallets: [
              w('USDT', 'ERC20', evm('a')),
              w('USDT', 'ERC20', evm('b')),
            ],
          },
          null,
        ),
      ),
    ).toBe('PAYMENT_WALLET_DUPLICATE');
    expect(await prisma.paymentMethodWallet.count()).toBe(0);

    const first = await svc.save(
      'BINANCE_ONCHAIN',
      {
        ...base,
        baseVersion: 1,
        wallets: [
          w('USDT', 'ERC20', evm('a')),
          w('USDT', 'TRC20', tron, { memo: 'm1' }),
        ],
      },
      null,
    );
    expect(first.walletsAdded).toBe(2);
    const wl = first.record.wallets ?? [];
    expect(wl.map((x) => x.network)).toEqual(['ERC20', 'TRC20']);

    // Enable: now has an active wallet.
    const en = await svc.save(
      'BINANCE_ONCHAIN',
      { baseVersion: 2, enabled: true, data: {}, wallets: wl },
      null,
    );
    expect(en.record.isAvailable).toBe(true);
    expect(en.walletsChanged).toBe(0);

    // Pair change of an existing id => delete + recreate; the absent one is deleted.
    const idErc = wl[0].id;
    const next = await svc.save(
      'BINANCE_ONCHAIN',
      {
        baseVersion: 3,
        enabled: true,
        data: {},
        wallets: [{ ...w('USDC', 'BEP20', evm('c')), id: idErc }],
      },
      null,
    );
    expect(next.walletsAdded).toBe(1);
    expect(next.walletsRemoved).toBe(2);
    expect(next.record.wallets).toHaveLength(1);
    expect(next.record.wallets?.[0].id).not.toBe(idErc);
    // Unknown wallet id is invalid.
    expect(
      await detailsOf(
        svc.save(
          'BINANCE_ONCHAIN',
          {
            baseVersion: 4,
            enabled: true,
            data: {},
            wallets: [
              {
                ...w('USDC', 'BEP20', evm('c')),
                id: '00000000-0000-4000-8000-000000000000',
              },
            ],
          },
          null,
        ),
      ),
    ).toMatchObject({ reason: 'id' });
    // Only inactive wallets cannot be enabled.
    expect(
      await codeOf(
        svc.save(
          'BINANCE_ONCHAIN',
          {
            baseVersion: 4,
            enabled: true,
            data: {},
            wallets: [w('USDC', 'BEP20', evm('c'), { active: false })],
          },
          null,
        ),
      ),
    ).toBe('PAYMENT_METHOD_INCOMPLETE');

    const prev = process.env.PAYMENT_ONCHAIN_MAX_WALLETS;
    try {
      process.env.PAYMENT_ONCHAIN_MAX_WALLETS = '1';
      expect(
        await codeOf(
          svc.save(
            'BINANCE_ONCHAIN',
            {
              baseVersion: 4,
              enabled: false,
              data: {},
              wallets: [
                w('USDT', 'ERC20', evm('a')),
                w('USDT', 'BEP20', evm('a')),
              ],
            },
            null,
          ),
        ),
      ).toBe('PAYMENT_WALLETS_LIMIT');
      process.env.PAYMENT_ONCHAIN_MAX_WALLETS = '99'; // invalid => default 5
      const six = [
        'ERC20',
        'BEP20',
        'POLYGON',
        'ARBITRUM',
        'OPTIMISM',
        'SOL',
      ].map((n) => w('USDT', n, n === 'SOL' ? B58.slice(0, 40) : evm('d')));
      expect(
        await codeOf(
          svc.save(
            'BINANCE_ONCHAIN',
            { baseVersion: 4, enabled: false, data: {}, wallets: six },
            null,
          ),
        ),
      ).toBe('PAYMENT_WALLETS_LIMIT');
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_ONCHAIN_MAX_WALLETS;
      else process.env.PAYMENT_ONCHAIN_MAX_WALLETS = prev;
    }
  });

  it('concurrent saves: one wins, the other gets the version conflict, no duplicate wallets', async () => {
    const wallets = [
      { asset: 'USDT', network: 'ERC20', address: evm('a'), active: true },
    ];
    const res = await Promise.allSettled([
      svc.save(
        'BINANCE_ONCHAIN',
        { baseVersion: 1, enabled: true, data: {}, wallets },
        null,
      ),
      svc.save(
        'BINANCE_ONCHAIN',
        { baseVersion: 1, enabled: true, data: {}, wallets },
        null,
      ),
    ]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rej = res.find(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult;
    expect(
      (rej.reason as { getResponse: () => { errorCode: string } }).getResponse()
        .errorCode,
    ).toBe('PAYMENT_METHOD_VERSION_CONFLICT');
    expect(await prisma.paymentMethodWallet.count()).toBe(1);
    expect(await ver('BINANCE_ONCHAIN')).toBe(2);
  });

  it('a held row lock beyond the 5 s budget is 409 PAYMENT_METHOD_BUSY', async () => {
    const url = new URL(process.env.DATABASE_URL as string);
    url.searchParams.delete('schema');
    const holder = new pg.Client({ connectionString: url.toString() });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT 1 FROM "Payment_Method_Configs" WHERE "method"='BINANCE_PAY' FOR UPDATE`,
      );
      expect(
        await codeOf(
          svc.save(
            'BINANCE_PAY',
            { baseVersion: 1, enabled: false, data: {} },
            null,
          ),
        ),
      ).toBe('PAYMENT_METHOD_BUSY');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
  }, 30_000);
});
