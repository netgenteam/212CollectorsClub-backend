import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import * as argon2 from 'argon2';
import { AppModule } from './../src/app.module.js';
import { createGlobalValidationPipe } from './../src/common/global-validation-pipe.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PaymentMethodsCache } from './../src/payment-methods/payment-methods-cache.js';
import { StockHoldExpiryCronService } from './../src/orders/cron/stock-hold-expiry-cron.service.js';
import { STRIPE_CLIENT } from './../src/payments-stripe/stripe-client.interface.js';
import { withBuyerId } from './helpers/buyer-id.js';
import { mintAdminToken } from './helpers/admin-session.js';

/**
 * Story 23.5 (AC3, PRD section 24.7): end-to-end regression of Epic 23 through the HTTP API only
 * (configuration included): nothing configured, configure + activate the three methods, on-chain
 * purchase -> report -> approval, snapshot immutability, rejection and expiry per rail, audit without
 * sensitive values. Runs against the throw-away e2e database.
 */
type App = Parameters<typeof request>[0];
const USER = 'e2e-admin-story-23-5-regression';
const PRODUCT_ID = '4b904156-c25d-48ad-818e-b2e78224df97'; // stock 180
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TRON_ADDR = `T${B58.slice(0, 33)}`;
const TRON_ADDR_2 = `T${B58.slice(10, 43)}`;
const EVM_ADDR = '0x' + 'ab'.repeat(20);
const PAY_ID = '123987456';
const PHONE = '04141234567';
const TX = 'ef'.repeat(32);
const PM_REF = '77665544';
const BP_REF = 'REGRESS23BP';

interface Order {
  orderId: string;
  orderAccessToken: string;
  paymentInstructions: Record<string, unknown> | null;
}

describe('Epic 23 regression: manual payment methods (Story 23.5, PRD 24.7)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let adminId: string;
  let token: string;
  const stripe = { disabled: true };
  const orderIds: string[] = [];
  let startSeq = 0;

  const server = () => request(app.getHttpServer());
  const admin = (m: 'get' | 'put' | 'post', path: string) =>
    server()[m](`/api/v1/admin${path}`).set('Authorization', `Bearer ${token}`);
  const version = async (slug: string) =>
    (
      (await admin('get', `/payment-methods/${slug}`).expect(200)).body as {
        version: number;
      }
    ).version;
  const publicList = async () =>
    (await server().get('/api/v1/checkout/payment-methods').expect(200))
      .body as {
      data: { code: string }[];
    };
  const held = async () =>
    (await prisma.product.findUniqueOrThrow({ where: { id: PRODUCT_ID } }))
      .heldQty;
  const statusOf = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

  const checkout = async (extra: object, expected = 201) => {
    const add = await server()
      .post('/api/v1/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 })
      .expect(201);
    const cookie = (add.headers['set-cookie'] as unknown as string[]).find(
      (c) => c.startsWith('cartId='),
    )!;
    const res = await server()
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
      );
    expect(res.status, JSON.stringify(res.body)).toBe(expected);
    const b = res.body as Order & { errorCode?: string };
    if (b.orderId) orderIds.push(b.orderId);
    return b;
  };
  const report = (o: Order, reference: string) =>
    server()
      .post(`/api/v1/orders/${o.orderId}/proof-of-payment`)
      .set('Authorization', `Bearer ${o.orderAccessToken}`)
      .field('reference', reference)
      .attach('file', Buffer.from('fake-proof'), {
        filename: 'p.png',
        contentType: 'image/png',
      });
  const lookup = async (o: Order) =>
    (
      await server()
        .get(`/api/v1/orders/${o.orderId}`)
        .set('Authorization', `Bearer ${o.orderAccessToken}`)
        .expect(200)
    ).body as {
      paymentInstructions: Record<string, unknown> | null;
      reference: string | null;
    };

  beforeAll(async () => {
    const mod: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(STRIPE_CLIENT)
      .useValue(stripe)
      .compile();
    app = mod.createNestApplication();
    app.use(
      cookieParser(app.get(ConfigService).getOrThrow<string>('COOKIE_SECRET')),
    );
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    prisma = app.get(PrismaService);
    const row = await prisma.adminUser.upsert({
      where: { username: USER },
      create: {
        username: USER,
        email: `${USER}@212collectorsclub.test`,
        passwordHash: await argon2.hash('correct-horse-battery-staple-23-5r', {
          type: argon2.argon2id,
        }),
      },
      update: {},
    });
    adminId = row.id;
    token = await mintAdminToken(app, adminId);
    // The e2e setup file enables Pago Móvil for every spec: this suite starts from the shipped state.
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
    app.get(PaymentMethodsCache).clear();
    startSeq = Number(
      (
        await prisma.$queryRaw<
          { m: bigint | null }[]
        >`SELECT max("seq") AS m FROM "Audit_Events"`
      )[0].m ?? 0,
    );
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
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
    app.get(PaymentMethodsCache).clear();
    await prisma.adminUser
      .delete({ where: { id: adminId } })
      .catch(() => undefined);
    await app.close();
  });

  it('1. nothing configured and Stripe off: empty list and every checkout is 422', async () => {
    expect(await publicList()).toEqual({ data: [] });
    const before = await prisma.order.count();
    for (const extra of [
      { paymentRail: 'pago_movil' },
      { paymentRail: 'binance_pay' },
      {
        paymentRail: 'binance_onchain',
        paymentAsset: 'USDT',
        paymentNetwork: 'TRC20',
      },
      { paymentRail: 'stripe' },
    ]) {
      const b = await checkout(extra, 422);
      expect(b.errorCode).toBe('PAYMENT_METHOD_UNAVAILABLE');
    }
    expect(await prisma.order.count()).toBe(before);
  });

  it('2. incomplete activation => 422 with missing[]; an invalid address is rejected', async () => {
    const r = await admin('put', '/payment-methods/pago-movil')
      .send({
        baseVersion: await version('pago-movil'),
        enabled: true,
        data: { bankName: 'Banesco' },
      })
      .expect(422);
    expect(r.body).toMatchObject({
      errorCode: 'PAYMENT_METHOD_INCOMPLETE',
      details: { missing: ['bankCode', 'phone', 'holderIdDoc', 'holderName'] },
    });
    const w = await admin('put', '/payment-methods/binance-onchain')
      .send({
        baseVersion: await version('binance-onchain'),
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: EVM_ADDR, active: true },
        ],
      })
      .expect(422);
    expect((w.body as { errorCode: string }).errorCode).toBe(
      'PAYMENT_WALLET_INVALID',
    );
    expect(await publicList()).toEqual({ data: [] });
  });

  it('3. configure and activate the three methods (2 USDT wallets); the public list shows them', async () => {
    await admin('put', '/payment-methods/pago-movil')
      .send({
        baseVersion: await version('pago-movil'),
        enabled: true,
        data: {
          bankName: 'Banesco',
          bankCode: '0134',
          phone: PHONE,
          holderIdDoc: 'V-12345678',
          holderName: 'Tienda 212',
        },
      })
      .expect(200);
    await admin('put', '/payment-methods/binance-pay')
      .send({
        baseVersion: await version('binance-pay'),
        enabled: true,
        data: { payId: PAY_ID, displayName: 'Tienda 212' },
      })
      .expect(200);
    await admin('put', '/payment-methods/binance-onchain')
      .send({
        baseVersion: await version('binance-onchain'),
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON_ADDR, active: true },
          { asset: 'USDT', network: 'BEP20', address: EVM_ADDR, active: true },
        ],
      })
      .expect(200);
    const list = await publicList();
    expect(list.data.map((d) => d.code)).toEqual([
      'pago_movil',
      'binance_pay',
      'binance_onchain',
    ]);
    expect(JSON.stringify(list)).not.toMatch(
      new RegExp(`${TRON_ADDR}|${EVM_ADDR}|${PAY_ID}|${PHONE}`),
    );
    stripe.disabled = false;
    expect((await publicList()).data.map((d) => d.code)).toContain('stripe');
    stripe.disabled = true;
  });

  it('4. on-chain TRC20: checkout -> report with the TX hash -> approval => PAID; later address change does not alter the order', async () => {
    const o = await checkout({
      paymentRail: 'binance_onchain',
      paymentAsset: 'USDT',
      paymentNetwork: 'TRC20',
    });
    expect(o.paymentInstructions).toMatchObject({
      method: 'binance_onchain',
      network: 'TRC20',
      address: TRON_ADDR,
    });
    await report(o, '0x' + TX).expect(400); // wrong format for TRC20
    await report(o, TX).expect(201);

    // The admin changes the TRC20 address afterwards.
    await admin('put', '/payment-methods/binance-onchain')
      .send({
        baseVersion: await version('binance-onchain'),
        enabled: true,
        data: {},
        wallets: [
          {
            asset: 'USDT',
            network: 'TRC20',
            address: TRON_ADDR_2,
            active: true,
          },
          { asset: 'USDT', network: 'BEP20', address: EVM_ADDR, active: true },
        ],
      })
      .expect(200);
    const view = await lookup(o);
    expect(view.paymentInstructions).toMatchObject({ address: TRON_ADDR });
    expect(view.reference).toBe(TX);
    const detail = (await admin('get', `/orders/${o.orderId}`).expect(200))
      .body as {
      paymentSnapshot: { wallet: { address: string } };
    };
    expect(detail.paymentSnapshot.wallet.address).toBe(TRON_ADDR);

    await admin('post', `/orders/${o.orderId}/confirm-payment`).expect(200);
    expect(await statusOf(o.orderId)).toBe('PAID');
    // A new order uses the new address.
    const next = await checkout({
      paymentRail: 'binance_onchain',
      paymentAsset: 'USDT',
      paymentNetwork: 'TRC20',
    });
    expect(next.paymentInstructions).toMatchObject({ address: TRON_ADDR_2 });
  });

  it('5. rejection per rail releases stock and the reference', async () => {
    const heldBefore = await held();
    const pm = await checkout({ paymentRail: 'pago_movil' });
    const bp = await checkout({ paymentRail: 'binance_pay' });
    await report(pm, PM_REF).expect(201);
    await report(bp, BP_REF).expect(201);
    expect(await held()).toBe(heldBefore + 2);
    for (const o of [pm, bp])
      await admin('post', `/orders/${o.orderId}/reject-payment`).expect(200);
    expect(await statusOf(pm.orderId)).toBe('PAYMENT_REJECTED');
    expect(await statusOf(bp.orderId)).toBe('PAYMENT_REJECTED');
    expect(await held()).toBe(heldBefore);
    // released references can be reported again on a new order
    const again = await checkout({ paymentRail: 'pago_movil' });
    await report(again, PM_REF).expect(201);
  });

  it('6. expiry per rail (pago_movil, binance_pay, binance_onchain) releases stock', async () => {
    const heldBefore = await held();
    const a = await checkout({ paymentRail: 'pago_movil' });
    const b = await checkout({ paymentRail: 'binance_pay' });
    const c = await checkout({
      paymentRail: 'binance_onchain',
      paymentAsset: 'USDT',
      paymentNetwork: 'BEP20',
    });
    expect(await held()).toBe(heldBefore + 3);
    const ids = [a.orderId, b.orderId, c.orderId];
    await prisma.stockHold.updateMany({
      where: { orderId: { in: ids } },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await app.get(StockHoldExpiryCronService).runExpiryCheck();
    for (const id of ids) expect(await statusOf(id)).toBe('EXPIRED');
    expect(await held()).toBe(heldBefore);
  });

  it('7. the audit trail holds the PAYMENT_METHOD_* events without sensitive values', async () => {
    const events = await prisma.$queryRaw<
      { action: string; before: unknown; after: unknown; entityId: string }[]
    >`SELECT "action","before","after","entityId" FROM "Audit_Events"
      WHERE "seq" > ${startSeq} AND "action" LIKE 'PAYMENT_METHOD_%' ORDER BY "seq"`;
    const actions = new Set(events.map((e) => e.action));
    expect(actions.has('PAYMENT_METHOD_ENABLED')).toBe(true);
    expect(actions.has('PAYMENT_METHOD_CONFIG_UPDATED')).toBe(true);
    const raw = JSON.stringify(events);
    for (const secret of [
      TRON_ADDR,
      TRON_ADDR_2,
      EVM_ADDR,
      PAY_ID,
      PHONE,
      '12345678',
      'Banesco',
      'Tienda 212',
    ])
      expect(raw, secret).not.toContain(secret);
    // order decisions never carry the reference either
    const decisions = await prisma.$queryRaw<
      { after: unknown }[]
    >`SELECT "after" FROM "Audit_Events"
      WHERE "seq" > ${startSeq} AND "action" IN ('PAYMENT_PAGO_MOVIL_CONFIRMED','PAYMENT_PAGO_MOVIL_REJECTED')`;
    expect(decisions.length).toBeGreaterThanOrEqual(3);
    const draw = JSON.stringify(decisions);
    for (const secret of [TX, PM_REF, BP_REF, TRON_ADDR])
      expect(draw, secret).not.toContain(secret);
  });
});
