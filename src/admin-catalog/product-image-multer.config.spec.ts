import {
  avifOf,
  jpegOf,
  pngOf,
  webpOf,
} from '../../test/fixtures/simulator-images.js';
import { validateProductImage } from './product-image-multer.config.js';

describe('product photo validation', () => {
  it.each([
    ['image/png', pngOf(1, 1)],
    ['image/jpeg', jpegOf(100, 150)],
    ['image/webp', webpOf(128, 128)],
    ['image/avif', avifOf(8192, 8192)],
  ] as const)('accepts %s with matching image data', (mime, bytes) => {
    expect(() => validateProductImage(bytes, mime)).not.toThrow();
  });

  it.each([
    ['image/jpeg', avifOf(400, 300)],
    ['image/avif', pngOf(10, 10)],
    ['image/avif', avifOf(200, 300).subarray(0, 16)],
    ['image/png', Buffer.from('<svg/>')],
  ] as const)('rejects invalid or mislabeled %s images', (mime, bytes) => {
    expect(() => validateProductImage(bytes, mime)).toThrow('Upload a JPEG');
  });

  it('rejects excessive dimensions', () => {
    expect(() => validateProductImage(avifOf(8193, 100), 'image/avif')).toThrow(
      'Width must be 1-8192 px',
    );
  });
});
