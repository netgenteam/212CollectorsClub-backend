import { access, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { VersioningType } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import * as argon2 from 'argon2';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from './../src/app.module.js';
import { createGlobalValidationPipe } from './../src/common/global-validation-pipe.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PaymentMethodsCache } from './../src/payment-methods/payment-methods-cache.js';
import {
  PAYMENT_METHODS_IMAGES_DIR,
  PUBLIC_STATIC_PREFIX,
  UPLOADS_PUBLIC_ROOT,
} from './../src/admin-catalog/product-image-upload-paths.constants.js';
import { avifOf, jpegOf, pngOf, webpOf } from './fixtures/simulator-images.js';

type App = Parameters<typeof request>[0];
const USER = 'e2e-admin-story-23-2';
const EMAIL = 'e2e-admin-story-23-2@212collectorsclub.test';
const PASS = 'correct-horse-battery-staple-23-2';
const BASE = '/api/v1/admin/payment-methods';
const QR = `${BASE}/binance-pay/qr`;
const MAX = 2 * 1024 * 1024;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TRON = `T${B58.slice(0, 33)}`;
const EVM = `0x${'a'.repeat(40)}`;
const PM = {
  bankName: 'Banesco',
  bankCode: '0134',
  phone: '04121234567',
  holderIdDoc: 'V-12345678',
  holderName: 'Juan Perez',
};

interface Body {
  errorCode?: string;
  data?: Array<{ method: string; enabled: boolean; isAvailable: boolean }>;
  details?: {
    missing?: string[];
    index?: number;
    fields?: string[];
    maxBytes?: number;
  };
  url?: string;
  width?: number;
  height?: number;
  bytes?: number;
  version?: number;
  isAvailable?: boolean;
  enabled?: boolean;
  missing?: string[];
  method?: string;
  wallets?: unknown[];
}

/** Story 23.2 (AD-114): admin payment methods API, QR upload and audit against the real app and disk. */
describe('Admin payment methods (e2e, Story 23.2)', () => {
  let app: NestExpressApplication & { getHttpServer(): App };
  let prisma: PrismaService;
  let token: string;
  const urls: string[] = [];

  const server = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const get = (p = '') => server().get(`${BASE}${p}`).set(auth());
  const put = (slug: string, body: unknown) =>
    server()
      .put(`${BASE}/${slug}`)
      .set(auth())
      .send(body as object);
  const up = (buf: Buffer, name = 'a.png', ct = 'image/png', field = 'file') =>
    server()
      .post(QR)
      .set(auth())
      .attach(field, buf, { filename: name, contentType: ct });
  const fileOf = (url: string) =>
    join(PAYMENT_METHODS_IMAGES_DIR, url.split('/').pop()!);
  const seqNow = async () =>
    Number(
      (
        await prisma.$queryRaw<
          { m: bigint | null }[]
        >`SELECT max("seq") AS m FROM "Audit_Events"`
      )[0].m ?? 0,
    );
  const eventsSince = (seq: number, entityId: string) =>
    prisma.$queryRaw<
      {
        action: string;
        after: Record<string, unknown>;
        entityType: string;
        actorId: string | null;
      }[]
    >`SELECT "action","after","entityType","actorId" FROM "Audit_Events"
      WHERE "seq" > ${seq} AND "entityId" = ${entityId} ORDER BY "seq"`;
  const reset = async () => {
    await prisma.paymentMethodWallet.deleteMany();
    await prisma.paymentMethodConfig.updateMany({
      data: { enabled: false, data: {}, version: 1, updatedByAdminId: null },
    });
  };
  const ver = async (slug: string) =>
    ((await get(`/${slug}`).expect(200)).body as Body).version!;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.use(
      cookieParser(app.get(ConfigService).getOrThrow<string>('COOKIE_SECRET')),
    );
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(createGlobalValidationPipe());
    app.useStaticAssets(UPLOADS_PUBLIC_ROOT, { prefix: PUBLIC_STATIC_PREFIX });
    await app.init();
    prisma = app.get(PrismaService);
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
    await reset();
  });
  beforeEach(reset);
  afterAll(async () => {
    await reset();
    await Promise.all(urls.map((u) => rm(fileOf(u), { force: true })));
    await prisma.adminUser.deleteMany({ where: { username: USER } });
    await app.close();
  });

  describe('AC1-2: reads', () => {
    it('401 without a session on every route', async () => {
      await server().get(BASE).expect(401);
      await server().get(`${BASE}/pago-movil`).expect(401);
      await server().put(`${BASE}/pago-movil`).send({}).expect(401);
      await server()
        .post(QR)
        .attach('file', pngOf(300, 300), 'a.png')
        .expect(401);
    });

    it('list: 3 methods in fixed order, all disabled and unavailable when fresh', async () => {
      const r = await get().expect(200);
      const b = r.body as Body;
      expect(b.data!.map((m) => m.method)).toEqual([
        'pago-movil',
        'binance-pay',
        'binance-onchain',
      ]);
      for (const m of b.data!) {
        expect(m.enabled).toBe(false);
        expect(m.isAvailable).toBe(false);
      }
      expect(b.data![2]).toMatchObject({ wallets: [], missing: ['wallets'] });
      expect('wallets' in b.data![0]).toBe(false);
    });

    it('one method; unknown => 404 PAYMENT_METHOD_NOT_FOUND', async () => {
      const r = await get('/pago-movil').expect(200);
      expect(r.body).toMatchObject({
        method: 'pago-movil',
        version: 1,
        missing: expect.arrayContaining(['phone']) as string[],
      });
      // `stripe` is its own route (card-rail switch, test/stripe-switch.e2e-spec.ts).
      for (const s of ['paypal', 'PAGO_MOVIL', '__proto__']) {
        const e = await get(`/${s}`).expect(404);
        expect((e.body as Body).errorCode).toBe('PAYMENT_METHOD_NOT_FOUND');
        await put(s, { baseVersion: 1, enabled: false, data: {} }).expect(404);
      }
    });
  });

  describe('AC3-4: PUT', () => {
    it('activating Pago Movil without phone => 422 missing [phone]; nothing written', async () => {
      const { phone: _p, ...noPhone } = PM;
      void _p;
      const r = await put('pago-movil', {
        baseVersion: 1,
        enabled: true,
        data: noPhone,
      }).expect(422);
      expect((r.body as Body).errorCode).toBe('PAYMENT_METHOD_INCOMPLETE');
      expect((r.body as Body).details!.missing).toEqual(['phone']);
      expect(await ver('pago-movil')).toBe(1);
    });

    it('valid PUT => 200 with version+1 and isAvailable', async () => {
      const r = await put('pago-movil', {
        baseVersion: 1,
        enabled: true,
        data: PM,
      }).expect(200);
      expect(r.body).toMatchObject({
        version: 2,
        enabled: true,
        isAvailable: true,
        missing: [],
      });
    });

    it('DTO: bad body => 400; extra props stripped; wallets on a non on-chain method => 400', async () => {
      await put('pago-movil', { enabled: true, data: PM }).expect(400);
      await put('pago-movil', {
        baseVersion: 'x',
        enabled: true,
        data: PM,
      }).expect(400);
      await put('pago-movil', {
        baseVersion: 1,
        enabled: 'yes',
        data: PM,
      }).expect(400);
      await put('pago-movil', {
        baseVersion: 1,
        enabled: false,
        data: 'x',
      }).expect(400);
      await put('pago-movil', {
        baseVersion: 1,
        enabled: false,
        data: {},
        wallets: [],
      }).expect(400);
      await put('binance-pay', {
        baseVersion: 1,
        enabled: false,
        data: {},
        wallets: [],
      }).expect(400);
      await put('binance-onchain', {
        baseVersion: 1,
        enabled: false,
        data: {},
        wallets: 'x',
      }).expect(400);
      const ok = await put('pago-movil', {
        baseVersion: 1,
        enabled: false,
        data: {},
        hacker: 1,
      }).expect(200);
      expect(ok.body).not.toHaveProperty('hacker');
    });

    it('409 PAYMENT_METHOD_VERSION_CONFLICT on a stale baseVersion', async () => {
      await put('pago-movil', {
        baseVersion: 1,
        enabled: true,
        data: PM,
      }).expect(200);
      const r = await put('pago-movil', {
        baseVersion: 1,
        enabled: false,
        data: PM,
      }).expect(409);
      expect((r.body as Body).errorCode).toBe(
        'PAYMENT_METHOD_VERSION_CONFLICT',
      );
    });

    it('422 PAYMENT_METHOD_DATA_INVALID with fields', async () => {
      const r = await put('pago-movil', {
        baseVersion: 1,
        enabled: false,
        data: { ...PM, phone: '123', evil: 'x' },
      }).expect(422);
      expect((r.body as Body).errorCode).toBe('PAYMENT_METHOD_DATA_INVALID');
      expect((r.body as Body).details!.fields).toEqual(
        expect.arrayContaining(['phone', 'evil']) as string[],
      );
    });

    it('on-chain: 2 valid wallets => isAvailable; USDT+TRC20 with 0x => 422 WALLET_INVALID (index)', async () => {
      const bad = await put('binance-onchain', {
        baseVersion: 1,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'BEP20', address: EVM, active: true },
          { asset: 'USDT', network: 'TRC20', address: EVM, active: true },
        ],
      }).expect(422);
      expect((bad.body as Body).errorCode).toBe('PAYMENT_WALLET_INVALID');
      expect((bad.body as Body).details!.index).toBe(1);
      const r = await put('binance-onchain', {
        baseVersion: 1,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON, active: true },
          { asset: 'USDT', network: 'BEP20', address: EVM, active: true },
        ],
      }).expect(200);
      expect(r.body).toMatchObject({
        version: 2,
        enabled: true,
        isAvailable: true,
      });
      expect((r.body as Body).wallets).toHaveLength(2);
    });

    it('on-chain: duplicate pair => 422 DUPLICATE; over the limit => 422 LIMIT', async () => {
      const w = {
        asset: 'USDT',
        network: 'TRC20',
        address: TRON,
        active: true,
      };
      const dup = await put('binance-onchain', {
        baseVersion: 1,
        enabled: false,
        data: {},
        wallets: [w, w],
      }).expect(422);
      expect((dup.body as Body).errorCode).toBe('PAYMENT_WALLET_DUPLICATE');
      const many = [
        'TRC20',
        'BEP20',
        'ERC20',
        'POLYGON',
        'SOL',
        'ARBITRUM',
      ].map((network) => ({
        asset: 'USDT',
        network,
        address: network === 'TRC20' ? TRON : EVM,
        active: true,
      }));
      const lim = await put('binance-onchain', {
        baseVersion: 1,
        enabled: false,
        data: {},
        wallets: many,
      }).expect(422);
      expect((lim.body as Body).errorCode).toBe('PAYMENT_WALLETS_LIMIT');
    });

    it('active on-chain method: removing its only active wallet => 422 (not silently disabled)', async () => {
      await put('binance-onchain', {
        baseVersion: 1,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON, active: true },
        ],
      }).expect(200);
      for (const wallets of [
        [],
        [{ asset: 'USDT', network: 'TRC20', address: TRON, active: false }],
      ]) {
        const r = await put('binance-onchain', {
          baseVersion: 2,
          enabled: true,
          data: {},
          wallets,
        }).expect(422);
        expect((r.body as Body).errorCode).toBe('PAYMENT_METHOD_INCOMPLETE');
        expect((r.body as Body).details!.missing).toEqual(['wallets']);
      }
      const still = (await get('/binance-onchain').expect(200)).body as Body;
      expect(still).toMatchObject({ enabled: true, version: 2 });
      expect(still.wallets).toHaveLength(1);
    });
  });

  describe('AC5: QR upload', () => {
    it.each([
      ['png', pngOf(300, 200), 'image/png'],
      ['jpg', jpegOf(300, 200), 'image/jpeg'],
      ['webp', webpOf(300, 200), 'image/webp'],
      ['avif', avifOf(300, 200), 'image/avif'],
    ])(
      'valid %s => 201, stored and served statically',
      async (ext, buf, mime) => {
        const r = await up(buf, `qr.${ext}`, mime).expect(201);
        const b = r.body as Body;
        urls.push(b.url!);
        expect(b.url).toMatch(
          new RegExp(
            `^/uploads/public/payment-methods/[0-9a-f-]{36}\\.${ext}$`,
          ),
        );
        expect(b).toMatchObject({ width: 300, height: 200, bytes: buf.length });
        expect((await readFile(fileOf(b.url!))).equals(buf)).toBe(true);
        const served = await server().get(b.url!).expect(200);
        expect(Buffer.from(served.body as Buffer).length).toBe(buf.length);
      },
    );

    it('format by content: .exe renamed to .png => 400 UNSUPPORTED_FILE_TYPE', async () => {
      const r = await up(Buffer.from('MZ\x90\x00 fake exe'), 'x.png').expect(
        400,
      );
      expect((r.body as Body).errorCode).toBe('UNSUPPORTED_FILE_TYPE');
    });

    it('no file / wrong field => 400 PAYMENT_QR_REQUIRED', async () => {
      const a = await server().post(QR).set(auth()).expect(400);
      expect((a.body as Body).errorCode).toBe('PAYMENT_QR_REQUIRED');
      const b = await up(pngOf(300, 300), 'a.png', 'image/png', 'other').expect(
        400,
      );
      expect((b.body as Body).errorCode).toBe('PAYMENT_QR_REQUIRED');
    });

    it('size: exactly the max is OK, +1 byte => 413 PAYMENT_QR_TOO_LARGE', async () => {
      const png = pngOf(300, 300);
      const exact = Buffer.concat([png, Buffer.alloc(MAX - png.length)]);
      const ok = await up(exact).expect(201);
      urls.push((ok.body as Body).url!);
      const r = await up(Buffer.concat([exact, Buffer.from([0])])).expect(413);
      expect((r.body as Body).errorCode).toBe('PAYMENT_QR_TOO_LARGE');
      expect((r.body as Body).details!.maxBytes).toBe(MAX);
    });

    it('dimensions: width < 200 or a side > 4096 => 422 PAYMENT_QR_DIMENSIONS', async () => {
      for (const b of [pngOf(199, 300), pngOf(4097, 300), pngOf(300, 4097)]) {
        const r = await up(b).expect(422);
        expect((r.body as Body).errorCode).toBe('PAYMENT_QR_DIMENSIONS');
      }
      await access(PAYMENT_METHODS_IMAGES_DIR).catch(() => undefined);
    });

    it('extra files => 400 (not 500)', async () => {
      const r = await server()
        .post(QR)
        .set(auth())
        .attach('file', pngOf(300, 300), 'a.png')
        .attach('file', pngOf(300, 300), 'b.png')
        .expect(400);
      expect((r.body as Body).errorCode).toBe('PAYMENT_QR_MULTIPART_INVALID');
    });
  });

  describe('AC6: qrImageUrl', () => {
    it('accepts the uploaded url; rejects https, .., other directories and . / ..', async () => {
      const up1 = await up(pngOf(300, 300)).expect(201);
      const url = (up1.body as Body).url!;
      urls.push(url);
      const ok = await put('binance-pay', {
        baseVersion: 1,
        enabled: false,
        data: { qrImageUrl: url },
      }).expect(200);
      expect(
        (ok.body as { data: Record<string, string> }).data.qrImageUrl,
      ).toBe(url);
      const v = await ver('binance-pay');
      for (const u of [
        'https://evil.test/q.png',
        '/uploads/public/payment-methods/../private/x.png',
        '/uploads/public/simulator/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png',
        '/uploads/public/payment-methods/.',
        '/uploads/public/payment-methods/..',
      ]) {
        const r = await put('binance-pay', {
          baseVersion: v,
          enabled: false,
          data: { qrImageUrl: u },
        }).expect(422);
        expect((r.body as Body).errorCode).toBe('PAYMENT_METHOD_DATA_INVALID');
        expect((r.body as Body).details!.fields).toEqual(['qrImageUrl']);
      }
    });
  });

  describe('AC7: audit', () => {
    it('enabled changes only => ENABLED; other fields only => CONFIG_UPDATED; both => both; none => 0', async () => {
      const s0 = await seqNow();
      await put('pago-movil', {
        baseVersion: 1,
        enabled: true,
        data: PM,
      }).expect(200);
      let ev = await eventsSince(s0, 'PAGO_MOVIL');
      expect(ev.map((e) => e.action)).toEqual([
        'PAYMENT_METHOD_ENABLED',
        'PAYMENT_METHOD_CONFIG_UPDATED',
      ]);
      expect(ev[0]).toMatchObject({ entityType: 'PaymentMethod' });
      expect(ev[0].actorId).not.toBeNull();

      const s1 = await seqNow();
      await put('pago-movil', {
        baseVersion: 2,
        enabled: true,
        data: PM,
      }).expect(200);
      expect(await eventsSince(s1, 'PAGO_MOVIL')).toHaveLength(0);
      expect(await ver('pago-movil')).toBe(2);

      await put('pago-movil', {
        baseVersion: 2,
        enabled: true,
        data: { ...PM, holderName: 'Ana Gomez' },
      }).expect(200);
      ev = await eventsSince(s1, 'PAGO_MOVIL');
      expect(ev.map((e) => e.action)).toEqual([
        'PAYMENT_METHOD_CONFIG_UPDATED',
      ]);
      expect(ev[0].after).toMatchObject({
        method: 'PAGO_MOVIL',
        fieldsChanged: ['holderName'],
        walletsAdded: 0,
        walletsRemoved: 0,
        walletsChanged: 0,
      });

      const s2 = await seqNow();
      await put('pago-movil', {
        baseVersion: 3,
        enabled: false,
        data: PM,
      }).expect(200);
      ev = await eventsSince(s2, 'PAGO_MOVIL');
      expect(ev.map((e) => e.action)).toEqual([
        'PAYMENT_METHOD_DISABLED',
        'PAYMENT_METHOD_CONFIG_UPDATED',
      ]);
    });

    it('wallet-only change => CONFIG_UPDATED with counters', async () => {
      await put('binance-onchain', {
        baseVersion: 1,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON, active: true },
        ],
      }).expect(200);
      const s = await seqNow();
      await put('binance-onchain', {
        baseVersion: 2,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON, active: true },
          { asset: 'USDC', network: 'BEP20', address: EVM, active: true },
        ],
      }).expect(200);
      const ev = await eventsSince(s, 'BINANCE_ONCHAIN');
      expect(ev.map((e) => e.action)).toEqual([
        'PAYMENT_METHOD_CONFIG_UPDATED',
      ]);
      expect(ev[0].after).toMatchObject({
        fieldsChanged: [],
        walletsAdded: 1,
        walletsRemoved: 0,
        walletsChanged: 0,
      });
    });

    it('payload never contains phone, cedula, Pay ID or address; fieldsChanged has names only', async () => {
      const s = await seqNow();
      const secrets = {
        phone: '04141112233',
        id: 'V-87654321',
        payId: '987654321',
        trc: `T${B58.slice(3, 36)}`,
        evm: `0x${'b'.repeat(40)}`,
      };
      await put('pago-movil', {
        baseVersion: 1,
        enabled: true,
        data: { ...PM, phone: secrets.phone, holderIdDoc: secrets.id },
      }).expect(200);
      await put('binance-pay', {
        baseVersion: 1,
        enabled: true,
        data: { payId: secrets.payId, displayName: 'Shop' },
      }).expect(200);
      await put('binance-onchain', {
        baseVersion: 1,
        enabled: true,
        data: {},
        wallets: [
          {
            asset: 'USDT',
            network: 'TRC20',
            address: secrets.trc,
            active: true,
          },
          {
            asset: 'USDT',
            network: 'BEP20',
            address: secrets.evm,
            active: true,
          },
        ],
      }).expect(200);
      const rows = await prisma.$queryRaw<
        {
          action: string;
          before: unknown;
          after: unknown;
          reason: string | null;
        }[]
      >`
        SELECT "action","before","after","reason" FROM "Audit_Events"
        WHERE "seq" > ${s} AND "entityType" = 'PaymentMethod'`;
      expect(rows.length).toBeGreaterThanOrEqual(6);
      const dump = JSON.stringify(rows);
      for (const v of [
        secrets.phone,
        secrets.id,
        secrets.payId,
        secrets.trc,
        secrets.evm,
        '12345678',
        '4141112233',
      ])
        expect(dump).not.toContain(v);
      const names = rows.flatMap(
        (r) => (r.after as { fieldsChanged: string[] }).fieldsChanged,
      );
      expect(names).toEqual(
        expect.arrayContaining([
          'phone',
          'holderIdDoc',
          'payId',
          'displayName',
        ]),
      );
      for (const n of names) expect(n).toMatch(/^[A-Za-z]+$/);
    });

    it('a failing PUT (422/409) leaves no event and no change (rollback)', async () => {
      await put('binance-onchain', {
        baseVersion: 1,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON, active: true },
        ],
      }).expect(200);
      const s = await seqNow();
      await put('binance-onchain', {
        baseVersion: 2,
        enabled: true,
        data: {},
        wallets: [],
      }).expect(422);
      await put('binance-onchain', {
        baseVersion: 1,
        enabled: false,
        data: {},
        wallets: [],
      }).expect(409);
      await put('binance-onchain', {
        baseVersion: 2,
        enabled: true,
        data: {},
        wallets: [
          { asset: 'USDT', network: 'TRC20', address: TRON, active: true },
          { asset: 'USDT', network: 'BEP20', address: TRON, active: true },
        ],
      }).expect(422);
      expect(await seqNow()).toBe(s);
      const cur = (await get('/binance-onchain').expect(200)).body as Body;
      expect(cur).toMatchObject({ version: 2, enabled: true });
      expect(cur.wallets).toHaveLength(1);
    });
  });

  describe('AC8: public cache invalidation', () => {
    it('clear() runs once after an effective write, never on no-op or failure', async () => {
      const spy = vi.spyOn(app.get(PaymentMethodsCache), 'clear');
      try {
        await put('pago-movil', {
          baseVersion: 1,
          enabled: true,
          data: PM,
        }).expect(200);
        expect(spy).toHaveBeenCalledTimes(1);
        await put('pago-movil', {
          baseVersion: 2,
          enabled: true,
          data: PM,
        }).expect(200);
        await put('pago-movil', {
          baseVersion: 1,
          enabled: true,
          data: PM,
        }).expect(409);
        await put('pago-movil', {
          baseVersion: 2,
          enabled: true,
          data: { ...PM, phone: '1' },
        }).expect(422);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
