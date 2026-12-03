import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import * as argon2 from 'argon2';
import { AppModule } from './../src/app.module.js';
import { createGlobalValidationPipe } from './../src/common/global-validation-pipe.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { STRIPE_CLIENT } from './../src/payments-stripe/stripe-client.interface.js';
import type { StripeClient } from './../src/payments-stripe/stripe-client.interface.js';
import { withBuyerId } from './helpers/buyer-id.js';

type App = Parameters<typeof request>[0];
const USER = 'e2e-admin-stripe-switch';
const EMAIL = 'e2e-admin-stripe-switch@212collectorsclub.test';
const PASS = 'correct-horse-battery-staple-stripe-switch';
const URL = '/api/v1/admin/payment-methods/stripe';
const PRODUCT_ID = '4b904156-c25d-48ad-818e-b2e78224df97'; // OP Romance Dawn (seed)

interface SwitchBody {
  method: string;
  enabled: boolean;
  configured: boolean;
  isAvailable: boolean;
  version: number;
  errorCode?: string;
}

/** Admin switch of the card rail (Stripe) in «Métodos de pago». */
describe('Card rail (Stripe) admin switch', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let token: string;
  let configured: boolean;
  const server = () => request(app.getHttpServer());
  const auth = { Authorization: '' };
  const read = async () =>
    (await server().get(URL).set(auth).expect(200)).body as SwitchBody;
  const put = (enabled: boolean, baseVersion: number) =>
    server().put(URL).set(auth).send({ enabled, baseVersion });
  const publicCodes = async () =>
    (
      (await server().get('/api/v1/checkout/payment-methods').expect(200))
        .body as { data: { code: string }[] }
    ).data.map((m) => m.code);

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
    configured = app.get<StripeClient>(STRIPE_CLIENT).disabled !== true;
    const passwordHash = await argon2.hash(PASS, { type: argon2.argon2id });
    await prisma.adminUser.upsert({
      where: { username: USER },
      create: { username: USER, email: EMAIL, passwordHash },
      update: { email: EMAIL, passwordHash },
    });
    const login = await server()
      .post('/api/v1/admin/auth/login')
      .send({ usernameOrEmail: USER, password: PASS })
      .expect(200);
    token = (login.body as { accessToken: string }).accessToken;
    auth.Authorization = `Bearer ${token}`;
  });

  afterAll(async () => {
    // Leave the switch ON for the rest of the run (enable-pago-movil.ts default).
    await prisma.cardPaymentSetting.update({
      where: { id: 1 },
      data: { stripeEnabled: true },
    });
    await prisma.adminUser.deleteMany({ where: { username: USER } });
    await app.close();
  });

  it('requires an admin session', async () => {
    await server().get(URL).expect(401);
    await server().put(URL).send({ enabled: true, baseVersion: 1 }).expect(401);
  });

  it('OFF hides stripe from the public list and checkout answers 422', async () => {
    const cur = await read();
    expect(cur.method).toBe('stripe');
    expect(cur.configured).toBe(configured);
    const off = (await put(false, cur.version).expect(200)).body as SwitchBody;
    expect(off).toMatchObject({ enabled: false, isAvailable: false });
    expect(off.version).toBe(cur.version + 1);
    expect(await publicCodes()).not.toContain('stripe');

    const before = await prisma.order.count();
    const cart = await server()
      .post('/api/v1/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 })
      .expect(201);
    const cookie = (cart.headers['set-cookie'] as unknown as string[]).find(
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
          paymentRail: 'stripe',
        }),
      );
    expect(await prisma.order.count()).toBe(before);
    expect(res.status).toBe(422);
    expect((res.body as { errorCode: string }).errorCode).toBe(
      'PAYMENT_METHOD_UNAVAILABLE',
    );
  });

  it('ON shows stripe again (when STRIPE_ENABLED); same value => no version bump', async () => {
    const cur = await read();
    const on = (await put(true, cur.version).expect(200)).body as SwitchBody;
    expect(on).toMatchObject({ enabled: true, isAvailable: configured });
    if (configured) expect(await publicCodes()).toContain('stripe');
    const again = (await put(true, on.version).expect(200)).body as SwitchBody;
    expect(again.version).toBe(on.version);
  });

  it('stale baseVersion => 409 PAYMENT_METHOD_VERSION_CONFLICT; bad body => 400', async () => {
    const cur = await read();
    const res = await put(false, cur.version - 1).expect(409);
    expect((res.body as SwitchBody).errorCode).toBe(
      'PAYMENT_METHOD_VERSION_CONFLICT',
    );
    await server()
      .put(URL)
      .set(auth)
      .send({ enabled: 'yes', baseVersion: cur.version })
      .expect(400);
  });

  it('the manual methods list is unaffected (stripe is not a manual slug)', async () => {
    const res = await server()
      .get('/api/v1/admin/payment-methods')
      .set(auth)
      .expect(200);
    expect(
      (res.body as { data: { method: string }[] }).data.map((m) => m.method),
    ).toEqual(['pago-movil', 'binance-pay', 'binance-onchain']);
  });
});
