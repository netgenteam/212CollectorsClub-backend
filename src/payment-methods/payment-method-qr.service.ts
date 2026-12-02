import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-exception.js';
import {
  ImageInspectError,
  inspectImage,
  storeImage,
} from '../common/image-store.js';
import {
  PAYMENT_METHODS_IMAGES_DIR,
  PAYMENT_METHODS_IMAGES_URL_PREFIX,
} from '../admin-catalog/product-image-upload-paths.constants.js';

export const PAYMENT_QR_MIN_WIDTH = 200;
export const PAYMENT_QR_MAX_SIDE = 4096;
export const PAYMENT_QR_DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

/** `PAYMENT_QR_MAX_BYTES` (default 2 MB; a non-positive or non-numeric value falls back). */
export function paymentQrMaxBytes(): number {
  const n = Number(process.env.PAYMENT_QR_MAX_BYTES);
  return Number.isInteger(n) && n > 0 ? n : PAYMENT_QR_DEFAULT_MAX_BYTES;
}

export interface PaymentQrResult {
  url: string;
  width: number;
  height: number;
  bytes: number;
}

export function qrTooLarge(): ApiException {
  const max = paymentQrMaxBytes();
  return new ApiException(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'PAYMENT_QR_TOO_LARGE',
    `The image exceeds the maximum of ${max} bytes.`,
    { maxBytes: max },
  );
}

/** Story 23.2 (AD-114, A135): Binance Pay QR validated by CONTENT; orphans are never deleted. */
@Injectable()
export class PaymentMethodQrService {
  async upload(
    file: Pick<Express.Multer.File, 'buffer'> | undefined,
  ): Promise<PaymentQrResult> {
    if (!file?.buffer)
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'PAYMENT_QR_REQUIRED',
        'A "file" field with the QR image is required.',
      );
    const buffer = file.buffer;
    if (buffer.length > paymentQrMaxBytes()) throw qrTooLarge();
    let info;
    try {
      info = inspectImage(buffer, {
        minWidth: PAYMENT_QR_MIN_WIDTH,
        maxSide: PAYMENT_QR_MAX_SIDE,
      });
    } catch (e) {
      if (!(e instanceof ImageInspectError)) throw e;
      if (e.reason === 'UNSUPPORTED_TYPE')
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'UNSUPPORTED_FILE_TYPE',
          e.message,
        );
      throw new ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PAYMENT_QR_DIMENSIONS',
        e.message,
        e.details,
      );
    }
    const { url } = await storeImage(
      buffer,
      PAYMENT_METHODS_IMAGES_DIR,
      PAYMENT_METHODS_IMAGES_URL_PREFIX,
    );
    return {
      url,
      width: info.width,
      height: info.height,
      bytes: buffer.length,
    };
  }
}
