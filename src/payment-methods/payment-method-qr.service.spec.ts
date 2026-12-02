import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PAYMENT_METHODS_IMAGES_DIR } from '../admin-catalog/product-image-upload-paths.constants.js';
import { jpegOf, pngOf, webpOf } from '../../test/fixtures/simulator-images.js';
import {
  PAYMENT_QR_DEFAULT_MAX_BYTES,
  PaymentMethodQrService,
  paymentQrMaxBytes,
} from './payment-method-qr.service.js';
import { QR_URL_RE } from './payment-method-data.js';

const service = new PaymentMethodQrService();
const errOf = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { getResponse: () => { errorCode: string } }) => e.getResponse(),
  );

describe('PaymentMethodQrService', () => {
  const made: string[] = [];
  afterAll(() =>
    Promise.all(
      made.map((u) =>
        rm(join(PAYMENT_METHODS_IMAGES_DIR, u.split('/').pop()!), {
          force: true,
        }),
      ),
    ),
  );
  afterEach(() => {
    delete process.env.PAYMENT_QR_MAX_BYTES;
  });

  it('requires a file', async () => {
    expect(await errOf(service.upload(undefined))).toMatchObject({
      errorCode: 'PAYMENT_QR_REQUIRED',
    });
  });

  it('rejects by content and by dimensions', async () => {
    expect(
      await errOf(service.upload({ buffer: Buffer.from('MZ not an image') })),
    ).toMatchObject({ errorCode: 'UNSUPPORTED_FILE_TYPE' });
    for (const b of [pngOf(199, 300), pngOf(4097, 300), pngOf(300, 4097)])
      expect(await errOf(service.upload({ buffer: b }))).toMatchObject({
        errorCode: 'PAYMENT_QR_DIMENSIONS',
      });
  });

  it('stores png/jpg/webp as <uuid>.<ext> accepted by QR_URL_RE', async () => {
    for (const [buf, ext] of [
      [pngOf(200, 200), 'png'],
      [jpegOf(300, 300), 'jpg'],
      [webpOf(4096, 4096), 'webp'],
    ] as const) {
      const r = await service.upload({ buffer: buf });
      made.push(r.url);
      expect(r.url).toMatch(QR_URL_RE);
      expect(r.url.endsWith(`.${ext}`)).toBe(true);
      expect(r.bytes).toBe(buf.length);
    }
  });

  it('size limit: exact OK, +1 byte => PAYMENT_QR_TOO_LARGE', async () => {
    const png = pngOf(200, 200);
    process.env.PAYMENT_QR_MAX_BYTES = String(png.length);
    const ok = await service.upload({ buffer: png });
    made.push(ok.url);
    const big = Buffer.concat([png, Buffer.from([0])]);
    expect(await errOf(service.upload({ buffer: big }))).toMatchObject({
      errorCode: 'PAYMENT_QR_TOO_LARGE',
    });
  });

  it('PAYMENT_QR_MAX_BYTES falls back to 2 MB when invalid', () => {
    expect(paymentQrMaxBytes()).toBe(PAYMENT_QR_DEFAULT_MAX_BYTES);
    for (const v of ['abc', '0', '-5', '1.5'])
      process.env.PAYMENT_QR_MAX_BYTES = v;
    expect(paymentQrMaxBytes()).toBe(PAYMENT_QR_DEFAULT_MAX_BYTES);
    process.env.PAYMENT_QR_MAX_BYTES = '1000';
    expect(paymentQrMaxBytes()).toBe(1000);
  });
});
