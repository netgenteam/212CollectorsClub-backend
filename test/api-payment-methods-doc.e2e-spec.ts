import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import * as argon2 from 'argon2';
import pg from 'pg';
import { AppModule } from './../src/app.module.js';
import { createGlobalValidationPipe } from './../src/common/global-validation-pipe.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PaymentMethodsCache } from './../src/payment-methods/payment-methods-cache.js';
import { STRIPE_CLIENT } from './../src/payments-stripe/stripe-client.interface.js';
import { PAYMENT_METHODS_IMAGES_DIR } from './../src/admin-catalog/product-image-upload-paths.constants.js';
import { withBuyerId } from './helpers/buyer-id.js';
import { mintAdminToken } from './helpers/admin-session.js';
import { pngOf } from './fixtures/simulator-images.js';

/**
 * Story 23.5 (AC2): `docs/api-payment-methods.md` is executed against the real system. Examples are the fenced
 * blocks right after `<!-- example: <id> [mode=shape|subset] -->`; the route table and the errorCode catalog are
 * parsed too. If the document and the behaviour diverge, this suite fails.
 */
type App = Parameters<typeof request>[0];
const DOC = readFileSync('docs/api-payment-methods.md', 'utf8');
const USER = 'e2e-admin-story-23-5-doc';
const BASE = '/api/v1/admin/payment-methods';
const PRODUCT_ID = '4b904156-c25d-48ad-818e-b2e78224df97';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TRON = `T${B58.slice(0, 33)}`;
const TX = 'cD'.repeat(32);

interface Example {
  body: string;
  mode: string;
}
const examples = new Map<string, Example>();
for (const m of DOC.matchAll(
  /<!-- example: ([a-z0-9-]+)(?: mode=(shape|subset))? -->\n```json\n([\s\S]*?)\n```/g,
))
  examples.set(m[1], { body: m[3], mode: m[2] ?? 'exact' });
const ex = (id: string): unknown => {
  const e = examples.get(id);
  if (!e) throw new Error(`doc example "${id}" not found`);
  return JSON.parse(e.body);
};

const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ISO_RE = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const placeholderRe = (s: string): RegExp =>
  new RegExp(
    '^' +
      escapeRe(s)
        .replace(/<uuid>/g, UUID_RE)
        .replace(/<iso>/g, ISO_RE) +
      '$',
    'i',
  );

/** Returns a list of mismatches ([] = the actual value fits the documented example). */
function diff(
  example: unknown,
  actual: unknown,
  mode: string,
  path = '$',
): string[] {
  if (example === '<token>')
    return typeof actual === 'string' && actual.length > 20
      ? []
      : [`${path}: not a token`];
  if (typeof example === 'string' && /<(uuid|iso)>/.test(example))
    return typeof actual === 'string' && placeholderRe(example).test(actual)
      ? []
      : [`${path}: ${JSON.stringify(actual)} does not fit ${example}`];
  if (Array.isArray(example)) {
    if (!Array.isArray(actual)) return [`${path}: not an array`];
    if (actual.length !== example.length)
      return [`${path}: length ${actual.length} vs ${example.length}`];
    return example.flatMap((e, i) => diff(e, actual[i], mode, `${path}[${i}]`));
  }
  if (example !== null && typeof example === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual))
      return [`${path}: not an object`];
    const ek = Object.keys(example).sort();
    const ak = Object.keys(actual).sort();
    if (mode === 'subset') {
      const miss = ek.filter((k) => !ak.includes(k));
      if (miss.length) return [`${path}: missing keys ${miss.join(',')}`];
    } else if (JSON.stringify(ek) !== JSON.stringify(ak))
      return [`${path}: keys ${ak.join(',')} vs documented ${ek.join(',')}`];
    return ek.flatMap((k) =>
      diff(
        (example as Record<string, unknown>)[k],
        (actual as Record<string, unknown>)[k],
        mode,
        `${path}.${k}`,
      ),
    );
  }
  if (mode === 'shape')
    return typeof example === typeof actual ||
      example === null ||
      actual === null
      ? []
      : [`${path}: type ${typeof actual} vs ${typeof example}`];
  return JSON.stringify(example) === JSON.stringify(actual)
    ? []
    : [
        `${path}: ${JSON.stringify(actual)} vs documented ${JSON.stringify(example)}`,
      ];
}

const catalogPart = (): string =>
  DOC.slice(
    DOC.indexOf('<!-- catalog:start -->'),
    DOC.indexOf('<!-- catalog:end -->'),
  );
const catalogRows = [
  ...catalogPart().matchAll(/^\| `([A-Z_]+)` \| (\d{3}) \|/gm),
];
const catalogCodes = (): string[] => catalogRows.map((m) => m[1]);
const catalogStatus = (code: string): number =>
  Number(catalogRows.find((m) => m[1] === code)![2]);

describe('Payment methods API contract document (e2e, Story 23.5 AC2)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let token: string;
  let adminId: string;
  let swagger: {
    paths: Record<string, Record<string, { description?: string }>>;
  };
  const stripe = { disabled: false };
  const urls: string[] = [];
  const orderIds: string[] = [];
  const observed = new Map<string, number>();
  const server = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const fits = (id: string, actual: unknown) =>
    expect(diff(ex(id), actual, examples.get(id)!.mode), id).toEqual([]);
  /** Records the (errorCode -> status) pairs seen, to compare with the catalog. */
  const seen = (res: request.Response): request.Response => {
    const code = (res.body as { errorCode?: string }).errorCode;
    if (code) observed.set(code, res.status);
    return res;
  };
  const put = (slug: string, body: unknown) =>
    server()
      .put(`${BASE}/${slug}`)
      .set(auth())
      .send(body as object);
  const fill = (text: string, url: string): unknown =>
    JSON.parse(
      text.replace(/\/uploads\/public\/payment-methods\/<uuid>\.png/g, url),
    );
  const body = (id: string, url = ''): unknown =>
    fill(examples.get(id)!.body, url);
  const reset = async () => {
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
    app.get(PaymentMethodsCache).clear();
  };
  const checkout = async (extra: object) => {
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
    seen(res);
    const b = res.body as { orderId?: string };
    if (b.orderId) orderIds.push(b.orderId);
    return res;
  };
  const created = async (extra: object) => {
    const res = await checkout(extra);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res;
  };
  const report = (
    o: { orderId: string; orderAccessToken: string },
    ref?: string,
  ) => {
    const r = server()
      .post(`/api/v1/orders/${o.orderId}/proof-of-payment`)
      .set('Authorization', `Bearer ${o.orderAccessToken}`);
    if (ref !== undefined) r.field('reference', ref);
    return r.attach('file', Buffer.from('fake'), {
      filename: 'p.png',
      contentType: 'image/png',
    });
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
    SwaggerModule.setup(
      'api/docs',
      app,
      SwaggerModule.createDocument(
        app,
        new DocumentBuilder().setTitle('212CollectorsClub API').build(),
      ),
    );
    await app.init();
    prisma = app.get(PrismaService);
    const row = await prisma.adminUser.upsert({
      where: { username: USER },
      create: {
        username: USER,
        email: `${USER}@212collectorsclub.test`,
        passwordHash: await argon2.hash('correct-horse-battery-staple-23-5', {
          type: argon2.argon2id,
        }),
      },
      update: {},
    });
    adminId = row.id;
    token = await mintAdminToken(app, adminId);
    swagger = (await server().get('/api/docs-json')).body as typeof swagger;
    await reset();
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
    await Promise.all(
      urls.map((u) =>
        rm(join(PAYMENT_METHODS_IMAGES_DIR, basename(u)), { force: true }),
      ),
    );
    await reset();
    await prisma.adminUser
      .delete({ where: { id: adminId } })
      .catch(() => undefined);
    await app.close();
  });

  describe('routes of the document vs Swagger', () => {
    const rows = [
      ...DOC.matchAll(
        /^\| `(GET|POST|PATCH|PUT|DELETE) (\/api\/v1\/[^`\s]+)`/gm,
      ),
    ].map((m) => [m[1].toLowerCase(), m[2].replace(/:(\w+)/g, '{$1}')]);

    it('documents the 19 routes of the epic (+ card-rail switch)', () => {
      expect(rows.length).toBe(19);
    });

    it('every documented route exists in /api/docs-json', () => {
      for (const [method, path] of rows)
        expect(
          swagger.paths[path]?.[method],
          `${method} ${path}`,
        ).toBeDefined();
    });

    it('every payment-methods route of Swagger is documented', () => {
      const documented = new Set(rows.map(([m, p]) => `${m} ${p}`));
      for (const [path, ops] of Object.entries(swagger.paths))
        for (const method of Object.keys(ops))
          if (/payment-methods/.test(path))
            expect(
              documented.has(`${method} ${path}`),
              `${method} ${path}`,
            ).toBe(true);
    });

    it('every errorCode of the catalog is described in the Swagger of its route', () => {
      const text = JSON.stringify(
        Object.entries(swagger.paths).filter(([p]) =>
          /payment-methods|\/checkout|proof-of-payment/.test(p),
        ),
      );
      for (const code of catalogCodes())
        expect(text.includes(code), code).toBe(true);
    });
  });

  describe('admin flow of section 1 with the examples of the document', () => {
    let qrUrl = '';

    it('initial state => admin-list-initial; public list has no manual method', async () => {
      const r = await server().get(BASE).set(auth()).expect(200);
      fits('admin-list-initial', r.body);
      const pub = await server()
        .get('/api/v1/checkout/payment-methods')
        .expect(200);
      expect(pub.headers['cache-control']).toBe('no-store');
      expect(
        (pub.body as { data: { code: string }[] }).data.map((d) => d.code),
      ).toEqual(['stripe']);
      stripe.disabled = true;
      expect(
        (await server().get('/api/v1/checkout/payment-methods').expect(200))
          .body,
      ).toEqual({ data: [] });
      stripe.disabled = false;
    });

    it('incomplete activation => error-incomplete', async () => {
      const r = seen(
        await put('pago-movil', {
          baseVersion: 1,
          enabled: true,
          data: {},
        }).expect(422),
      );
      fits('error-incomplete', r.body);
    });

    it('QR upload => qr-response', async () => {
      const r = seen(
        await server()
          .post(`${BASE}/binance-pay/qr`)
          .set(auth())
          .attach('file', pngOf(300, 300), 'a.png')
          .expect(201),
      );
      fits('qr-response', r.body);
      qrUrl = (r.body as { url: string }).url;
      urls.push(qrUrl);
    });

    it('PUT of the three methods => documented responses', async () => {
      fits(
        'put-pago-movil-response',
        (await put('pago-movil', body('put-pago-movil-request')).expect(200))
          .body,
      );
      fits(
        'put-binance-pay-response',
        (
          await put(
            'binance-pay',
            body('put-binance-pay-request', qrUrl),
          ).expect(200)
        ).body,
      );
      fits(
        'put-binance-onchain-response',
        (
          await put(
            'binance-onchain',
            body('put-binance-onchain-request'),
          ).expect(200)
        ).body,
      );
      const r = seen(
        await put('pago-movil', body('put-pago-movil-request')).expect(409),
      );
      fits('error-version-conflict', r.body);
    });

    it('public list => public-all (stripe on)', async () => {
      const r = await server()
        .get('/api/v1/checkout/payment-methods')
        .expect(200);
      fits('public-all', r.body);
    });
  });

  describe('checkout, report and review with the documented shapes', () => {
    it('the three methods + snapshot + lookup', async () => {
      const pm = await created({ paymentRail: 'pago_movil' });
      fits('checkout-response-pago-movil', pm.body);
      const pmBody = pm.body as {
        paymentInstructions: unknown;
        orderId: string;
      };
      fits('instructions-pago-movil', pmBody.paymentInstructions);
      expect(
        (pmBody.paymentInstructions as { reference: string }).reference,
      ).toBe(pmBody.orderId);

      const bp = await created({ paymentRail: 'binance_pay' });
      fits(
        'instructions-binance-pay',
        (bp.body as { paymentInstructions: unknown }).paymentInstructions,
      );

      const oc = await created({
        paymentRail: 'binance_onchain',
        paymentAsset: 'USDT',
        paymentNetwork: 'TRC20',
      });
      const ocb = oc.body as {
        orderId: string;
        orderAccessToken: string;
        paymentInstructions: unknown;
      };
      fits('instructions-binance-onchain', ocb.paymentInstructions);

      const rep = seen(await report(ocb, TX).expect(201));
      fits('proof-response', rep.body);
      const lookup = await server()
        .get(`/api/v1/orders/${ocb.orderId}`)
        .set('Authorization', `Bearer ${ocb.orderAccessToken}`)
        .expect(200);
      fits('lookup-after-report', lookup.body);
      const detail = await server()
        .get(`/api/v1/admin/orders/${ocb.orderId}`)
        .set(auth())
        .expect(200);
      fits('snapshot', detail.body);
      expect(
        (detail.body as { proofsOfPayment: { reference: string }[] })
          .proofsOfPayment[0].reference,
      ).toBe(TX);
      const c = await server()
        .post(`/api/v1/admin/orders/${ocb.orderId}/confirm-payment`)
        .set(auth())
        .expect(200);
      expect(c.body).toMatchObject({ orderId: ocb.orderId, status: 'paid' });
    });
  });

  describe('every errorCode of the catalog is produced with the documented status', () => {
    it('admin PUT / GET errors', async () => {
      seen(await server().get(`${BASE}/zelle`).set(auth()).expect(404));
      seen(
        await put('pago-movil', {
          baseVersion: (
            await prisma.paymentMethodConfig.findUniqueOrThrow({
              where: { method: 'PAGO_MOVIL' },
            })
          ).version,
          enabled: true,
          data: {
            bankName: 'B',
            bankCode: '0134',
            phone: '123',
            holderIdDoc: 'V-12345678',
            holderName: 'X',
          },
        }).expect(422),
      );
      const ver = async () =>
        (
          await prisma.paymentMethodConfig.findUniqueOrThrow({
            where: { method: 'BINANCE_ONCHAIN' },
          })
        ).version;
      const w = (network: string, address: string) => ({
        asset: 'USDT',
        network,
        address,
        active: true,
      });
      const onchain = async (wallets: unknown[]) =>
        seen(
          await put('binance-onchain', {
            baseVersion: await ver(),
            enabled: true,
            data: {},
            wallets,
          }).expect(422),
        );
      await onchain([w('TRC20', '0x' + 'a'.repeat(40))]); // WALLET_INVALID
      await onchain([w('TRC20', TRON), w('TRC20', TRON)]); // DUPLICATE
      await onchain(
        ['TRC20', 'BEP20', 'ERC20', 'POLYGON', 'SOL', 'ARBITRUM'].map((n) =>
          w(
            n,
            n === 'TRC20'
              ? TRON
              : n === 'SOL'
                ? 'S'.repeat(40)
                : '0x' + 'a'.repeat(40),
          ),
        ),
      ); // LIMIT (default 5)
    });

    it('PAYMENT_METHOD_BUSY: a row lock held beyond the budget', async () => {
      const url = new URL(process.env.DATABASE_URL as string);
      url.searchParams.delete('schema');
      const holder = new pg.Client({ connectionString: url.toString() });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(
          `SELECT 1 FROM "Payment_Method_Configs" WHERE "method"='BINANCE_PAY' FOR UPDATE`,
        );
        const v = (
          await prisma.paymentMethodConfig.findUniqueOrThrow({
            where: { method: 'BINANCE_PAY' },
          })
        ).version;
        seen(
          await put('binance-pay', {
            baseVersion: v,
            enabled: false,
            data: {},
          }).expect(409),
        );
      } finally {
        await holder.query('ROLLBACK');
        await holder.end();
      }
    }, 20_000);

    it('QR errors', async () => {
      const up = () => server().post(`${BASE}/binance-pay/qr`).set(auth());
      seen(await up().expect(400)); // REQUIRED
      seen(
        await up()
          .attach('file', pngOf(300, 300), 'a.png')
          .attach('file', pngOf(300, 300), 'b.png')
          .expect(400),
      );
      seen(
        await up()
          .attach('file', Buffer.from('MZ\x90\x00 not an image'), 'x.png')
          .expect(400),
      );
      seen(
        await up()
          .attach('file', Buffer.alloc(2 * 1024 * 1024 + 1), 'big.png')
          .expect(413),
      );
      seen(await up().attach('file', pngOf(199, 300), 'small.png').expect(422));
    });

    it('checkout errors (rail off, wallet, stripe off)', async () => {
      await prisma.paymentMethodConfig.updateMany({
        where: { method: 'BINANCE_PAY' },
        data: { enabled: false },
      });
      app.get(PaymentMethodsCache).clear();
      expect((await checkout({ paymentRail: 'binance_pay' })).status).toBe(422);
      expect(
        (
          await checkout({
            paymentRail: 'binance_onchain',
            paymentAsset: 'USDC',
            paymentNetwork: 'SOL',
          })
        ).status,
      ).toBe(422); // WALLET_UNAVAILABLE
      expect((await checkout({ paymentRail: 'binance_onchain' })).status).toBe(
        400,
      );
      expect(
        (
          await checkout({
            paymentRail: 'pago_movil',
            paymentAsset: 'USDT',
            paymentNetwork: 'TRC20',
          })
        ).status,
      ).toBe(400);
      stripe.disabled = true;
      const r = await checkout({ paymentRail: 'stripe' });
      stripe.disabled = false;
      expect(r.status).toBe(422);
      expect((r.body as { details: { method: string } }).details.method).toBe(
        'stripe',
      );
    });

    it('reference errors', async () => {
      const a = (await created({ paymentRail: 'pago_movil' })).body as {
        orderId: string;
        orderAccessToken: string;
      };
      const b = (await created({ paymentRail: 'pago_movil' })).body as {
        orderId: string;
        orderAccessToken: string;
      };
      seen(await report(a).expect(400)); // REQUIRED
      seen(await report(a, '12ab').expect(400)); // INVALID
      await report(a, '00998877').expect(201);
      seen(await report(b, '00998877').expect(409)); // DUPLICATE
    });

    it('the catalog table and the observed codes are exactly the same set, with the same statuses', () => {
      const real = new Set(observed.keys());
      for (const code of catalogCodes()) {
        expect(real.has(code), `${code} was not produced`).toBe(true);
        expect(observed.get(code), code).toBe(catalogStatus(code));
      }
      for (const code of real)
        if (/^PAYMENT_|^UNSUPPORTED_FILE_TYPE$/.test(code))
          expect(catalogCodes(), `${code} is not documented`).toContain(code);
    });
  });
});
