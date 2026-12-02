import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from './../src/app.module.js';
import { createGlobalValidationPipe } from './../src/common/global-validation-pipe.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PaymentMethodsService } from './../src/payment-methods/payment-methods.service.js';
import { PaymentMethodsCache } from './../src/payment-methods/payment-methods-cache.js';
import { buildPaymentInstructions } from './../src/payment-methods/payment-instructions.js';
import type { ManualPaymentMethodKey } from './../src/payment-methods/payment-catalog.js';
import { STRIPE_CLIENT } from './../src/payments-stripe/stripe-client.interface.js';
import type { StripeClient } from './../src/payments-stripe/stripe-client.interface.js';
import { withBuyerId } from './helpers/buyer-id.js';
import { PAGO_MOVIL_TEST_DATA } from './helpers/enable-pago-movil.js';

type App = Parameters<typeof request>[0];

const PRODUCT_ID = '4b904156-c25d-48ad-818e-b2e78224df97'; // OP Romance Dawn, stock 180

const PAY_ID = '987654321';
const TRON_A = 'T' + 'A'.repeat(33);
const TRON_B = 'T' + 'B'.repeat(33);
const INACTIVE_ADDR = '0x' + 'cd'.repeat(20);
const SOL_ADDR = 'S'.repeat(40);

interface Listed {
  code: string;
  label: string;
  options?: { asset: string; network: string; label: string }[];
}
interface CheckoutBody {
  orderId: string;
  status: string;
  totalUsd: number;
  fxRateVesPerUsd: number | null;
  fxRateSource: string | null;
  totalVes: number | null;
  paymentInstructions: Record<string, unknown> | null;
  errorCode?: string;
  details?: Record<string, unknown>;
}
interface Snapshot {
  v: number;
  method: string;
  configVersion: number;
  amountUsd: string;
  capturedAt: string;
  data: Record<string, string>;
  wallet?: { asset: string; network: string; address: string };
}

describe('Public payment methods + checkout snapshot (Story 23.3)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let svc: PaymentMethodsService;
  let cache: PaymentMethodsCache;
  let stripeOn: boolean;
  const orderIds: string[] = [];

  const ver = async (m: ManualPaymentMethodKey) => (await svc.get(m)).version;
  const reset = async () => {
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
    cache.clear();
  };
  const savePm = async () =>
    svc.save(
      'PAGO_MOVIL',
      {
        baseVersion: await ver('PAGO_MOVIL'),
        enabled: true,
        data: PAGO_MOVIL_TEST_DATA,
      },
      null,
    );
  const saveBp = async (enabled = true) =>
    svc.save(
      'BINANCE_PAY',
      {
        baseVersion: await ver('BINANCE_PAY'),
        enabled,
        data: {
          payId: PAY_ID,
          displayName: 'Tienda Pay',
          binanceUser: 'tienda',
        },
      },
      null,
    );
  const saveOc = async (
    wallets: {
      asset: string;
      network: string;
      address: string;
      active: boolean;
    }[],
    instructions = 'OC-A',
  ) =>
    svc.save(
      'BINANCE_ONCHAIN',
      {
        baseVersion: await ver('BINANCE_ONCHAIN'),
        enabled: true,
        data: { instructions },
        wallets,
      },
      null,
    );
  const configureAll = async () => {
    await savePm();
    await saveBp();
    await saveOc([
      { asset: 'USDT', network: 'TRC20', address: TRON_A, active: true },
      { asset: 'USDC', network: 'SOL', address: SOL_ADDR, active: true },
      {
        asset: 'USDT',
        network: 'BEP20',
        address: INACTIVE_ADDR,
        active: false,
      },
    ]);
  };

  const list = () =>
    request(app.getHttpServer()).get('/api/v1/checkout/payment-methods');
  const addToCart = async (): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 })
      .expect(201);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    return cookies.find((c) => c.startsWith('cartId='))!;
  };
  const checkoutBody = (extra: Record<string, unknown>) =>
    withBuyerId({
      fulfillmentType: 'delivery',
      addressLine1: 'Av. Test 1',
      city: 'Caracas',
      state: 'Distrito Capital',
      recipientName: 'Maria Perez',
      recipientPhone: '0412-1234567',
      ...extra,
    });
  const doCheckout = async (extra: Record<string, unknown>) => {
    const cookie = await addToCart();
    const res = await request(app.getHttpServer())
      .post('/api/v1/checkout')
      .set('Cookie', cookie)
      .send(checkoutBody(extra));
    if (res.status === 201) orderIds.push((res.body as CheckoutBody).orderId);
    return { res, body: res.body as CheckoutBody, cookie };
  };
  const snapshotOf = async (orderId: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id: orderId } }))
      .paymentSnapshot as unknown as Snapshot;
  const counts = async () => ({
    orders: await prisma.order.count(),
    holds: await prisma.stockHold.count(),
    held: (
      await prisma.product.findUniqueOrThrow({ where: { id: PRODUCT_ID } })
    ).heldQty,
  });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.use(
      cookieParser(app.get(ConfigService).getOrThrow<string>('COOKIE_SECRET')),
    );
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    prisma = app.get(PrismaService);
    svc = app.get(PaymentMethodsService);
    cache = app.get(PaymentMethodsCache);
    stripeOn = app.get<StripeClient>(STRIPE_CLIENT).disabled !== true;
    await reset();
  });

  afterEach(reset);

  afterAll(async () => {
    for (const id of orderIds) {
      const holds = await prisma.stockHold.findMany({ where: { orderId: id } });
      for (const h of holds)
        await prisma.product.update({
          where: { id: h.productId },
          data: { heldQty: { decrement: h.quantity } },
        });
      await prisma.order.delete({ where: { id } }).catch(() => undefined);
    }
    await reset();
    await app.close();
  });

  describe('GET /checkout/payment-methods (AC1, AC2)', () => {
    it('nothing configured => only stripe when enabled (empty list otherwise); no-store; no auth', async () => {
      const res = await list().expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect((res.body as { data: Listed[] }).data.map((m) => m.code)).toEqual(
        stripeOn ? ['stripe'] : [],
      );
    });

    it('enabled but incomplete/without active wallets is not listed', async () => {
      await prisma.paymentMethodConfig.updateMany({
        data: { enabled: true },
      });
      cache.clear();
      const res = await list().expect(200);
      expect((res.body as { data: Listed[] }).data.map((m) => m.code)).toEqual(
        stripeOn ? ['stripe'] : [],
      );
    });

    it('lists available methods in the fixed order, on-chain options of ACTIVE wallets only, no sensitive values', async () => {
      await configureAll();
      const res = await list().expect(200);
      const data = (res.body as { data: Listed[] }).data;
      expect(data.map((m) => m.code)).toEqual([
        'pago_movil',
        'binance_pay',
        'binance_onchain',
        ...(stripeOn ? ['stripe'] : []),
      ]);
      expect(data.find((m) => m.code === 'binance_onchain')!.options).toEqual([
        { asset: 'USDT', network: 'TRC20', label: 'USDT (TRC20)' },
        { asset: 'USDC', network: 'SOL', label: 'USDC (SOL)' },
      ]);
      const raw = JSON.stringify(res.body);
      for (const secret of [
        PAY_ID,
        TRON_A,
        SOL_ADDR,
        INACTIVE_ADDR,
        PAGO_MOVIL_TEST_DATA.phone,
        PAGO_MOVIL_TEST_DATA.holderIdDoc,
        PAGO_MOVIL_TEST_DATA.bankName,
        'tienda',
      ])
        expect(raw).not.toContain(secret);
      expect(raw).not.toMatch(/"id"/);
    });

    it('a config change is visible on the very next read (cache invalidated after commit)', async () => {
      await configureAll();
      const first = (await list().expect(200)).body as { data: Listed[] };
      expect(first.data.map((m) => m.code)).toContain('binance_pay');
      await saveBp(false); // warm cache above; this commit must clear it
      const second = (await list().expect(200)).body as { data: Listed[] };
      expect(second.data.map((m) => m.code)).not.toContain('binance_pay');
    });

    it('warm cache: p95 of 200 reads < 100 ms', async () => {
      await configureAll();
      await list().expect(200);
      const times: number[] = [];
      for (let i = 0; i < 200; i++) {
        const t = process.hrtime.bigint();
        await list().expect(200);
        times.push(Number(process.hrtime.bigint() - t) / 1e6);
      }
      times.sort((a, b) => a - b);
      expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(100);
    });
  });

  describe('POST /checkout availability (AC3, AC4)', () => {
    it.each(['pago_movil', 'binance_pay'])(
      '%s unavailable => 422 PAYMENT_METHOD_UNAVAILABLE, no order/hold/stock change',
      async (rail) => {
        const cookie = await addToCart();
        const before = await counts();
        const res = await request(app.getHttpServer())
          .post('/api/v1/checkout')
          .set('Cookie', cookie)
          .send(checkoutBody({ paymentRail: rail }))
          .expect(422);
        expect(res.body).toMatchObject({
          errorCode: 'PAYMENT_METHOD_UNAVAILABLE',
          details: { method: rail },
        });
        expect(await counts()).toEqual(before);
      },
    );

    it('enabled-but-incomplete method => 422 PAYMENT_METHOD_UNAVAILABLE', async () => {
      await prisma.paymentMethodConfig.updateMany({
        where: { method: 'PAGO_MOVIL' },
        data: { enabled: true, data: { bankName: 'X' } },
      });
      const before = await counts();
      const { res, body } = await doCheckout({ paymentRail: 'pago_movil' });
      expect(res.status).toBe(422);
      expect(body.errorCode).toBe('PAYMENT_METHOD_UNAVAILABLE');
      expect(await counts()).toEqual({ ...before, held: before.held });
    });

    it('on-chain with all wallets inactive => 422 PAYMENT_METHOD_UNAVAILABLE', async () => {
      await saveOc([
        { asset: 'USDT', network: 'TRC20', address: TRON_A, active: true },
      ]);
      // Deactivated behind the service's back (the service refuses an enabled method without one).
      await prisma.paymentMethodWallet.updateMany({ data: { active: false } });
      const { res, body } = await doCheckout({
        paymentRail: 'binance_onchain',
        paymentAsset: 'USDT',
        paymentNetwork: 'TRC20',
      });
      expect(res.status).toBe(422);
      expect(body.errorCode).toBe('PAYMENT_METHOD_UNAVAILABLE');
      expect(body.details).toMatchObject({ method: 'binance_onchain' });
    });

    it('on-chain: pair missing => 400; pair on another rail => 400; unknown pair / inactive wallet => 422 PAYMENT_WALLET_UNAVAILABLE', async () => {
      await configureAll();
      const before = await counts();
      const missing = await doCheckout({ paymentRail: 'binance_onchain' });
      expect(missing.res.status).toBe(400);
      expect(missing.body.errorCode).toBe('PAYMENT_WALLET_REQUIRED');
      const extra = await doCheckout({
        paymentRail: 'binance_pay',
        paymentAsset: 'USDT',
        paymentNetwork: 'TRC20',
      });
      expect(extra.res.status).toBe(400);
      expect(extra.body.errorCode).toBe('PAYMENT_WALLET_NOT_ALLOWED');
      const unknown = await doCheckout({
        paymentRail: 'binance_onchain',
        paymentAsset: 'USDT',
        paymentNetwork: 'POLYGON',
      });
      expect(unknown.res.status).toBe(422);
      expect(unknown.body.errorCode).toBe('PAYMENT_WALLET_UNAVAILABLE');
      const inactive = await doCheckout({
        paymentRail: 'binance_onchain',
        paymentAsset: 'USDT',
        paymentNetwork: 'BEP20',
      });
      expect(inactive.res.status).toBe(422);
      expect(inactive.body.errorCode).toBe('PAYMENT_WALLET_UNAVAILABLE');
      expect(await counts()).toEqual(before);
    });
  });

  describe('checkout per rail: snapshot + instructions (AC5, AC7)', () => {
    it('pago_movil: FX and totalVes kept, snapshot AD-112, instructions superset of the old keys', async () => {
      await configureAll();
      const { res, body } = await doCheckout({ paymentRail: 'pago_movil' });
      expect(res.status).toBe(201);
      expect(body.status).toBe('pending_verification');
      expect(body.fxRateVesPerUsd).toBeGreaterThan(0);
      expect(body.totalVes).toBeGreaterThan(0);
      const snap = await snapshotOf(body.orderId);
      expect(snap).toMatchObject({
        v: 1,
        method: 'pago_movil',
        configVersion: await ver('PAGO_MOVIL'),
        amountUsd: body.totalUsd.toFixed(2),
        data: { ...PAGO_MOVIL_TEST_DATA, phone: '04121234567' },
      });
      expect(snap.wallet).toBeUndefined();
      expect(body.paymentInstructions).toMatchObject({
        method: 'pago_movil',
        bankName: PAGO_MOVIL_TEST_DATA.bankName,
        idNumber: 'V-12345678',
        phone: '04121234567',
        reference: body.orderId,
        bankCode: '0105',
        holderName: PAGO_MOVIL_TEST_DATA.holderName,
        amountUsd: body.totalUsd.toFixed(2),
        amountVes: body.totalVes,
      });
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: body.orderId },
        include: { stockHolds: true },
      });
      expect(order.paymentRail).toBe('PAGO_MOVIL');
      expect(order.status).toBe('PENDING_VERIFICATION');
      const ttl = order.stockHolds[0].expiresAt.getTime() - Date.now();
      expect(ttl).toBeGreaterThan(23.9 * 3600_000);
      expect(ttl).toBeLessThan(24.1 * 3600_000);
    });

    it('binance_pay: no FX/VES, PENDING_VERIFICATION, 24 h hold, instructions', async () => {
      await configureAll();
      const { res, body } = await doCheckout({ paymentRail: 'binance_pay' });
      expect(res.status).toBe(201);
      expect(body).toMatchObject({
        status: 'pending_verification',
        fxRateVesPerUsd: null,
        fxRateSource: null,
        totalVes: null,
      });
      expect(body.paymentInstructions).toMatchObject({
        method: 'binance_pay',
        payId: PAY_ID,
        displayName: 'Tienda Pay',
        binanceUser: 'tienda',
        qrImageUrl: null,
        amountUsd: body.totalUsd.toFixed(2),
        asset: 'USDT',
      });
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: body.orderId },
        include: { stockHolds: true },
      });
      expect(order.paymentRail).toBe('BINANCE_PAY');
      expect(order.fxRateVesPerUsd).toBeNull();
      expect(order.totalVes).toBeNull();
      const ttl = order.stockHolds[0].expiresAt.getTime() - Date.now();
      expect(ttl).toBeGreaterThan(23.9 * 3600_000);
    });

    it('binance_onchain: wallet in the snapshot, instructions with a network warning', async () => {
      await configureAll();
      const { res, body } = await doCheckout({
        paymentRail: 'binance_onchain',
        paymentAsset: 'usdt',
        paymentNetwork: 'trc20',
      });
      expect(res.status).toBe(201);
      expect(body.totalVes).toBeNull();
      const snap = await snapshotOf(body.orderId);
      expect(snap.method).toBe('binance_onchain');
      expect(snap.wallet).toMatchObject({
        asset: 'USDT',
        network: 'TRC20',
        address: TRON_A,
      });
      expect(body.paymentInstructions).toMatchObject({
        method: 'binance_onchain',
        asset: 'USDT',
        network: 'TRC20',
        address: TRON_A,
        memo: null,
        instructions: 'OC-A',
      });
      expect(
        (body.paymentInstructions as { networkWarning: string }).networkWarning
          .length,
      ).toBeGreaterThan(20);
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: body.orderId },
      });
      expect(order.paymentRail).toBe('BINANCE_ONCHAIN');
    });

    it.skipIf(!stripeOn)(
      'stripe: no snapshot and paymentInstructions null',
      async () => {
        const { res, body } = await doCheckout({ paymentRail: 'stripe' });
        expect(res.status).toBe(201);
        expect(body.paymentInstructions).toBeNull();
        const order = await prisma.order.findUniqueOrThrow({
          where: { id: body.orderId },
        });
        expect(order.paymentSnapshot).toBeNull();
      },
    );
  });

  describe('immutable snapshot (AC6)', () => {
    it('editing/deleting the config and the wallet does not change the order', async () => {
      await configureAll();
      const { body } = await doCheckout({
        paymentRail: 'binance_onchain',
        paymentAsset: 'USDT',
        paymentNetwork: 'TRC20',
      });
      const pm = await doCheckout({ paymentRail: 'pago_movil' });
      const snapA = await snapshotOf(body.orderId);
      const snapB = await snapshotOf(pm.body.orderId);
      // Change everything: new address, new text, then remove wallets and disable.
      await saveOc(
        [{ asset: 'USDT', network: 'TRC20', address: TRON_B, active: true }],
        'OC-CHANGED',
      );
      await svc.save(
        'PAGO_MOVIL',
        {
          baseVersion: await ver('PAGO_MOVIL'),
          enabled: true,
          data: { ...PAGO_MOVIL_TEST_DATA, bankName: 'Otro Banco' },
        },
        null,
      );
      await svc.save(
        'BINANCE_ONCHAIN',
        {
          baseVersion: await ver('BINANCE_ONCHAIN'),
          enabled: false,
          data: {},
          wallets: [],
        },
        null,
      );
      expect(await snapshotOf(body.orderId)).toEqual(snapA);
      expect(await snapshotOf(pm.body.orderId)).toEqual(snapB);
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: body.orderId },
      });
      expect(buildPaymentInstructions(order)).toEqual(body.paymentInstructions);
      const order2 = await prisma.order.findUniqueOrThrow({
        where: { id: pm.body.orderId },
      });
      expect(buildPaymentInstructions(order2)).toEqual(
        pm.body.paymentInstructions,
      );
      expect((snapA.wallet as { address: string }).address).toBe(TRON_A);
      expect(snapB.data.bankName).toBe(PAGO_MOVIL_TEST_DATA.bankName);
    });

    it('PUT || checkout, 20 rounds: every snapshot equals one whole config, never a mix, never a 500', async () => {
      const stateA = { addr: TRON_A, text: 'OC-A' };
      const stateB = { addr: TRON_B, text: 'OC-B' };
      await saveOc(
        [
          {
            asset: 'USDT',
            network: 'TRC20',
            address: stateA.addr,
            active: true,
          },
        ],
        stateA.text,
      );
      let current = stateA;
      for (let i = 0; i < 20; i++) {
        const next = current === stateA ? stateB : stateA;
        const vBefore = await ver('BINANCE_ONCHAIN');
        const cookie = await addToCart();
        const [put, co] = await Promise.all([
          saveOc(
            [
              {
                asset: 'USDT',
                network: 'TRC20',
                address: next.addr,
                active: true,
              },
            ],
            next.text,
          ).then(
            () => 'ok',
            (e: unknown) => String(e),
          ),
          request(app.getHttpServer())
            .post('/api/v1/checkout')
            .set('Cookie', cookie)
            .send(
              checkoutBody({
                paymentRail: 'binance_onchain',
                paymentAsset: 'USDT',
                paymentNetwork: 'TRC20',
              }),
            ),
        ]);
        expect(put).toBe('ok');
        expect(co.status).toBe(201);
        const body = co.body as CheckoutBody;
        orderIds.push(body.orderId);
        const snap = await snapshotOf(body.orderId);
        const expected = snap.configVersion === vBefore ? current : next;
        expect([vBefore, vBefore + 1]).toContain(snap.configVersion);
        expect(snap.wallet?.address).toBe(expected.addr);
        expect(snap.data.instructions).toBe(expected.text);
        expect(body.paymentInstructions).toMatchObject({
          address: expected.addr,
          instructions: expected.text,
        });
        current = next;
      }
    }, 120_000);
  });
});
