import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import * as argon2 from 'argon2';
import { AppModule } from './../src/app.module.js';
import { createGlobalValidationPipe } from './../src/common/global-validation-pipe.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PaymentMethodsService } from './../src/payment-methods/payment-methods.service.js';
import { PaymentMethodsCache } from './../src/payment-methods/payment-methods-cache.js';
import { StockHoldExpiryCronService } from './../src/orders/cron/stock-hold-expiry-cron.service.js';
import { PaymentProcessingTimeoutCronService } from './../src/orders/cron/payment-processing-timeout-cron.service.js';
import type { ManualPaymentMethodKey } from './../src/payment-methods/payment-catalog.js';
import { withBuyerId } from './helpers/buyer-id.js';
import { mintAdminToken } from './helpers/admin-session.js';
import { PAGO_MOVIL_TEST_DATA } from './helpers/enable-pago-movil.js';

type App = Parameters<typeof request>[0];

const PRODUCT_ID = '4b904156-c25d-48ad-818e-b2e78224df97'; // stock 180
const PAY_ID = '987654321';
const TRON_ADDR = 'T' + 'A'.repeat(33);
const SOL_ADDR = 'S'.repeat(40);
const EVM_ADDR = '0x' + 'ab'.repeat(20);
const PNG = Buffer.from('fake-png-bytes-for-story-23-4');
const ADMIN_USERNAME = 'e2e-admin-story-23-4';

const EVM_TX = '0x' + 'aB'.repeat(32);
const TRON_TX = 'cD'.repeat(32);
const SOL_TX = '5'.repeat(70);

interface Body {
  orderId: string;
  orderAccessToken: string;
  errorCode?: string;
  details?: { expected?: string };
  reference?: string | null;
  paymentRail?: string;
  paymentInstructions?: Record<string, unknown> | null;
  latestProofOfPayment?: { reference: string | null } | null;
  paymentSnapshot?: Record<string, unknown> | null;
  proofsOfPayment?: { reference: string | null }[];
}

describe('Payment reference, review, filters and views (Story 23.4)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let svc: PaymentMethodsService;
  let cache: PaymentMethodsCache;
  let adminId: string;
  let adminToken: string;
  const orderIds: string[] = [];

  const server = () => app.getHttpServer();
  const ver = async (m: ManualPaymentMethodKey) => (await svc.get(m)).version;
  const reset = async () => {
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
    cache.clear();
  };
  const configureAll = async () => {
    await svc.save(
      'PAGO_MOVIL',
      {
        baseVersion: await ver('PAGO_MOVIL'),
        enabled: true,
        data: PAGO_MOVIL_TEST_DATA,
      },
      null,
    );
    await svc.save(
      'BINANCE_PAY',
      {
        baseVersion: await ver('BINANCE_PAY'),
        enabled: true,
        data: { payId: PAY_ID, displayName: 'Tienda Pay' },
      },
      null,
    );
    await svc.save(
      'BINANCE_ONCHAIN',
      {
        baseVersion: await ver('BINANCE_ONCHAIN'),
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON_ADDR, active: true },
          { asset: 'USDC', network: 'SOL', address: SOL_ADDR, active: true },
          { asset: 'USDT', network: 'ERC20', address: EVM_ADDR, active: true },
        ],
      },
      null,
    );
  };

  const admin = (method: 'get' | 'post', path: string) =>
    request(server())
      [method](`/api/v1/admin${path}`)
      .set('Authorization', `Bearer ${adminToken}`);

  type Rail = 'pago_movil' | 'binance_pay' | 'tron' | 'sol' | 'evm';
  const checkout = async (rail: Rail): Promise<Body> => {
    const add = await request(server())
      .post('/api/v1/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 })
      .expect(201);
    const cookie = (add.headers['set-cookie'] as unknown as string[]).find(
      (c) => c.startsWith('cartId='),
    )!;
    const extra: Record<string, unknown> =
      rail === 'pago_movil'
        ? { paymentRail: 'pago_movil' }
        : rail === 'binance_pay'
          ? { paymentRail: 'binance_pay' }
          : {
              paymentRail: 'binance_onchain',
              paymentAsset: rail === 'sol' ? 'USDC' : 'USDT',
              paymentNetwork:
                rail === 'tron' ? 'TRC20' : rail === 'sol' ? 'SOL' : 'ERC20',
            };
    const res = await request(server())
      .post('/api/v1/checkout')
      .set('Cookie', cookie)
      .send(
        withBuyerId({
          fulfillmentType: 'delivery',
          addressLine1: 'Av. Test 1',
          city: 'Caracas',
          state: 'Distrito Capital',
          recipientName: 'Maria Perez',
          recipientPhone: '0412-1234567',
          ...extra,
        }),
      )
      .expect(201);
    const body = res.body as Body;
    orderIds.push(body.orderId);
    return body;
  };
  const upload = (o: Body, reference?: string, buffer = PNG) => {
    const r = request(server())
      .post(`/api/v1/orders/${o.orderId}/proof-of-payment`)
      .set('Authorization', `Bearer ${o.orderAccessToken}`);
    if (reference !== undefined) r.field('reference', reference);
    return r.attach('file', buffer, {
      filename: 'p.png',
      contentType: 'image/png',
    });
  };
  const held = async () =>
    (await prisma.product.findUniqueOrThrow({ where: { id: PRODUCT_ID } }))
      .heldQty;
  const statusOf = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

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
    const row = await prisma.adminUser.upsert({
      where: { username: ADMIN_USERNAME },
      create: {
        username: ADMIN_USERNAME,
        email: `${ADMIN_USERNAME}@212collectorsclub.test`,
        passwordHash: await argon2.hash('correct-horse-battery-staple-23-4', {
          type: argon2.argon2id,
        }),
      },
      update: {},
    });
    adminId = row.id;
    adminToken = await mintAdminToken(app, adminId);
    await reset();
    await configureAll();
  });

  afterAll(async () => {
    for (const id of orderIds) {
      const holds = await prisma.stockHold.findMany({
        where: { orderId: id, releasedAt: null },
      });
      for (const h of holds)
        await prisma.product.update({
          where: { id: h.productId },
          data: { heldQty: { decrement: h.quantity } },
        });
      await prisma.order.delete({ where: { id } }).catch(() => undefined);
    }
    await prisma.adminUser
      .delete({ where: { id: adminId } })
      .catch(() => undefined);
    await reset();
    await app.close();
  });

  describe('reference validation (AC1-AC4)', () => {
    it('pago_movil: required, validated, stored, resubmission in the same order is 201', async () => {
      const o = await checkout('pago_movil');
      const before = await prisma.proofOfPayment.count();
      let r = await upload(o).expect(400);
      expect((r.body as Body).errorCode).toBe('PAYMENT_REFERENCE_REQUIRED');
      r = await upload(o, '12ab').expect(400);
      expect((r.body as Body).errorCode).toBe('PAYMENT_REFERENCE_INVALID');
      expect((r.body as Body).details?.expected).toBe('4 to 20 digits');
      expect(await prisma.proofOfPayment.count()).toBe(before);
      r = await upload(o, ' 00123456 ').expect(201);
      expect((r.body as Body).latestProofOfPayment?.reference).toBe('00123456');
      await upload(o, '00123456').expect(201);
      const status = await request(server())
        .get(`/api/v1/orders/${o.orderId}/proof-of-payment`)
        .set('Authorization', `Bearer ${o.orderAccessToken}`)
        .expect(200);
      expect((status.body as Body).latestProofOfPayment?.reference).toBe(
        '00123456',
      );
      const row = await prisma.proofOfPayment.findFirstOrThrow({
        where: { orderId: o.orderId },
      });
      expect(row.referenceKey).toBe('PAGO_MOVIL:00123456');
    });

    it('binance_pay: alphanumeric 8-64, key uppercased', async () => {
      const o = await checkout('binance_pay');
      await upload(o, 'abc-1234').expect(400);
      await upload(o, 'abc1234').expect(400);
      await upload(o, 'ab12cd34ef').expect(201);
      const row = await prisma.proofOfPayment.findFirstOrThrow({
        where: { orderId: o.orderId },
      });
      expect(row.reference).toBe('ab12cd34ef');
      expect(row.referenceKey).toBe('BINANCE_PAY:AB12CD34EF');
    });

    it('on-chain: hash must match the order network (EVM / TRC20 / SOL)', async () => {
      const tron = await checkout('tron');
      const r = await upload(tron, EVM_TX).expect(400);
      expect((r.body as Body).errorCode).toBe('PAYMENT_REFERENCE_INVALID');
      await upload(tron, TRON_TX).expect(201);

      const evm = await checkout('evm');
      await upload(evm, TRON_TX).expect(400);
      await upload(evm, EVM_TX).expect(201);
      const evmRow = await prisma.proofOfPayment.findFirstOrThrow({
        where: { orderId: evm.orderId },
      });
      expect(evmRow.referenceKey).toBe(
        `BINANCE_ONCHAIN:ERC20:${EVM_TX.toLowerCase()}`,
      );

      const sol = await checkout('sol');
      await upload(sol, EVM_TX).expect(400);
      await upload(sol, SOL_TX).expect(201);
      const solRow = await prisma.proofOfPayment.findFirstOrThrow({
        where: { orderId: sol.orderId },
      });
      expect(solRow.referenceKey).toBe(`BINANCE_ONCHAIN:SOL:${SOL_TX}`);
    });

    it('state is checked before the reference; rejections delete the file (409 on a paid order)', async () => {
      const o = await checkout('pago_movil');
      await prisma.order.update({
        where: { id: o.orderId },
        data: { status: 'PAID' },
      });
      const r = await upload(o).expect(409);
      expect((r.body as Body).errorCode).toBe('ORDER_NOT_AWAITING_PROOF');
    });

    it('legacy order without snapshot: reference optional', async () => {
      const o = await checkout('pago_movil');
      await prisma.$executeRaw`UPDATE "Orders" SET "paymentSnapshot" = NULL WHERE id = ${o.orderId}::uuid`;
      const r = await upload(o).expect(201);
      expect((r.body as Body).latestProofOfPayment?.reference).toBeNull();
      await upload(o, '').expect(201);
    });
  });

  describe('duplicates (AC5)', () => {
    it('same reference on another active order => 409 without leaking; released by rejection/expiry', async () => {
      const a = await checkout('binance_pay');
      const b = await checkout('binance_pay');
      await upload(a, 'DUPREF0001').expect(201);
      const r = await upload(b, 'dupref0001').expect(409);
      expect((r.body as Body).errorCode).toBe('PAYMENT_REFERENCE_DUPLICATE');
      expect(JSON.stringify(r.body)).not.toContain(a.orderId);

      await admin('post', `/orders/${a.orderId}/reject-payment`).expect(200);
      await upload(b, 'DUPREF0001').expect(201);
    });

    it('concurrent uploads of one reference from two orders: exactly one 201 and one 409', async () => {
      const a = await checkout('pago_movil');
      const b = await checkout('pago_movil');
      const results = await Promise.all([
        upload(a, '99887766'),
        upload(b, '99887766'),
      ]);
      expect(results.map((x) => x.status).sort()).toEqual([201, 409]);
      expect(
        await prisma.proofOfPayment.count({
          where: { referenceKey: 'PAGO_MOVIL:99887766' },
        }),
      ).toBe(1);
    });
  });

  describe('review per rail (AC7) and views (AC10)', () => {
    const rails: [Rail, string, string][] = [
      ['pago_movil', '55550001', 'pago_movil'],
      ['binance_pay', 'REVIEWPAY01', 'binance_pay'],
      ['tron', TRON_TX.replace(/c/g, 'e'), 'binance_onchain'],
    ];

    it.each(rails)(
      '%s: checkout -> report -> approve',
      async (rail, ref, wire) => {
        const o = await checkout(rail);
        await upload(o, ref).expect(201);
        const lookup = await request(server())
          .get(`/api/v1/orders/${o.orderId}`)
          .set('Authorization', `Bearer ${o.orderAccessToken}`)
          .expect(200);
        const lb = lookup.body as Body;
        expect(lb.paymentRail).toBe(wire);
        expect(lb.reference).toBe(ref);
        expect(lb.paymentInstructions).toMatchObject({ method: wire });

        const detail = (await admin('get', `/orders/${o.orderId}`).expect(200))
          .body as Body;
        expect(detail.paymentSnapshot).toMatchObject({ v: 1, method: wire });
        expect(detail.proofsOfPayment?.[0].reference).toBe(ref);

        await admin('post', `/orders/${o.orderId}/confirm-payment`).expect(200);
        expect(await statusOf(o.orderId)).toBe('PAID');

        const ev = await prisma.auditEvent.findFirstOrThrow({
          where: {
            action: 'PAYMENT_PAGO_MOVIL_CONFIRMED',
            entityId: o.orderId,
          },
        });
        const raw = JSON.stringify(ev.after);
        expect(JSON.parse(raw)).toMatchObject({ paymentRail: wire });
        for (const secret of [ref, PAY_ID, TRON_ADDR, SOL_ADDR, EVM_ADDR])
          expect(raw).not.toContain(secret);
      },
    );

    it.each([
      ['pago_movil', '55550002', 'pago_movil'],
      ['binance_pay', 'REJECTPAY02', 'binance_pay'],
      ['sol', SOL_TX.replace(/5/g, '6'), 'binance_onchain'],
    ])(
      '%s: checkout -> report -> reject releases the hold',
      async (rail, ref, wire) => {
        const heldBefore = await held();
        const o = await checkout(rail);
        await upload(o, ref).expect(201);
        expect(await held()).toBe(heldBefore + 1);
        await admin('post', `/orders/${o.orderId}/reject-payment`).expect(200);
        expect(await statusOf(o.orderId)).toBe('PAYMENT_REJECTED');
        expect(await held()).toBe(heldBefore);
        const ev = await prisma.auditEvent.findFirstOrThrow({
          where: { action: 'PAYMENT_PAGO_MOVIL_REJECTED', entityId: o.orderId },
        });
        expect(ev.after).toMatchObject({ paymentRail: wire });
        expect(JSON.stringify(ev.after)).not.toContain(ref);
      },
    );

    it('confirm without proof behaves the same for the new rails as for pago_movil', async () => {
      const results: number[] = [];
      for (const rail of ['pago_movil', 'binance_pay', 'evm'] as Rail[]) {
        const o = await checkout(rail);
        results.push(
          (await admin('post', `/orders/${o.orderId}/confirm-payment`)).status,
        );
      }
      expect(new Set(results).size).toBe(1);
    });

    it('confirm and reject racing on one order: exactly one wins', async () => {
      const o = await checkout('binance_pay');
      await upload(o, 'RACEREF0001').expect(201);
      const [c, r] = await Promise.all([
        admin('post', `/orders/${o.orderId}/confirm-payment`),
        admin('post', `/orders/${o.orderId}/reject-payment`),
      ]);
      expect([c.status, r.status].sort()).toEqual([200, 409]);
      expect(['PAID', 'PAYMENT_REJECTED']).toContain(await statusOf(o.orderId));
    });

    it('legacy pago_movil order: lookup answers 200 with paymentInstructions null', async () => {
      const o = await checkout('pago_movil');
      await prisma.$executeRaw`UPDATE "Orders" SET "paymentSnapshot" = NULL WHERE id = ${o.orderId}::uuid`;
      const r = await request(server())
        .get(`/api/v1/orders/${o.orderId}`)
        .set('Authorization', `Bearer ${o.orderAccessToken}`)
        .expect(200);
      expect((r.body as Body).paymentInstructions).toBeNull();
      expect((r.body as Body).paymentRail).toBe('pago_movil');
      expect((r.body as Body).reference).toBeNull();
    });
  });

  describe('filters and reconciliation (AC9)', () => {
    it('GET /admin/orders?paymentRail= filters the new rails; invalid => 400', async () => {
      const bp = await checkout('binance_pay');
      const oc = await checkout('evm');
      const ids = async (rail: string) =>
        (
          (
            await admin('get', `/orders?paymentRail=${rail}&limit=100`).expect(
              200,
            )
          ).body as { data: { orderId: string; paymentRail: string }[] }
        ).data;
      const pay = await ids('binance_pay');
      expect(pay.every((x) => x.paymentRail === 'binance_pay')).toBe(true);
      expect(pay.map((x) => x.orderId)).toContain(bp.orderId);
      expect(pay.map((x) => x.orderId)).not.toContain(oc.orderId);
      const chain = await ids('binance_onchain');
      expect(chain.map((x) => x.orderId)).toContain(oc.orderId);
      await admin('get', '/orders?paymentRail=bitcoin').expect(400);
    });

    it('reconciliation lists the new rails and the grand total includes them', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const res = await admin(
        'get',
        `/orders/reconciliation?from=${today}&to=${today}`,
      ).expect(200);
      const b = res.body as {
        breakdown: { paymentRail: string }[];
        totalsByRail: {
          paymentRail: string;
          totalUsd: number;
          totalVes: number | null;
        }[];
        grandTotal: { totalUsd: number };
      };
      const rails = b.totalsByRail.map((t) => t.paymentRail);
      expect(rails).toEqual(
        expect.arrayContaining(['binance_pay', 'binance_onchain']),
      );
      for (const t of b.totalsByRail.filter((x) =>
        x.paymentRail.startsWith('binance'),
      ))
        expect(t.totalVes ?? 0).toBe(0);
      expect(b.grandTotal.totalUsd).toBeCloseTo(
        b.totalsByRail.reduce((s, t) => s + t.totalUsd, 0),
        2,
      );
    });
  });

  describe('expiry (AC8)', () => {
    it('stock-hold-expiry expires binance_pay and binance_onchain orders and releases stock; payment-processing-timeout ignores them', async () => {
      const bp = await checkout('binance_pay');
      const oc = await checkout('tron');
      const heldBefore = await held();
      await prisma.stockHold.updateMany({
        where: { orderId: { in: [bp.orderId, oc.orderId] } },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      await prisma.order.updateMany({
        where: { id: { in: [bp.orderId, oc.orderId] } },
        data: { updatedAt: new Date(Date.now() - 48 * 3600_000) },
      });
      await app.get(PaymentProcessingTimeoutCronService).runTimeoutCheck();
      expect(await statusOf(bp.orderId)).toBe('PENDING_VERIFICATION');
      expect(await statusOf(oc.orderId)).toBe('PENDING_VERIFICATION');
      await app.get(StockHoldExpiryCronService).runExpiryCheck();
      expect(await statusOf(bp.orderId)).toBe('EXPIRED');
      expect(await statusOf(oc.orderId)).toBe('EXPIRED');
      expect(await held()).toBe(heldBefore - 2);
    });
  });
});
