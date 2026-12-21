import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError } from 'rxjs';
import { ImageInspectError, inspectImage } from '../common/image-store.js';
import { diskStorage } from 'multer';
import { ApiException } from '../common/api-exception.js';
import {
  ALLOWED_PRODUCT_IMAGE_MIME_TYPES,
  MAX_PRODUCT_IMAGES_PER_REQUEST,
  MAX_PRODUCT_IMAGE_BYTES,
  PRODUCT_IMAGES_DIR,
} from './product-image-upload-paths.constants.js';

// Same multer/Nest FileFilterCallback type mismatch documented in
// `src/orders/proof-of-payment-multer.config.ts` — see that file's own doc
// comment for the full reasoning; left uninferred here for the same reason.
type MulterFileFilterCallback = (
  error: Error | null,
  acceptFile: boolean,
) => void;

// Multer runs before Nest validates the DTO and URL parameters. Keep the
// untrusted files outside the static mount until those checks also pass.
const STAGING_DIR = join(
  process.cwd(),
  'uploads',
  'private',
  'product-staging',
);

export function createProductImageMulterOptions() {
  return {
    storage: diskStorage({
      destination: (_req, _file, callback) => {
        mkdir(STAGING_DIR, { recursive: true })
          .then(() => callback(null, STAGING_DIR))
          .catch((error: unknown) => {
            callback(error as Error, STAGING_DIR);
          });
      },
      filename: (_req, file, callback) => {
        const extension = ALLOWED_PRODUCT_IMAGE_MIME_TYPES[file.mimetype];
        // `fileFilter` below already rejects any mimetype outside the
        // allowlist before `filename` ever runs — see
        // `proof-of-payment-multer.config.ts` for why the `?? ''` fallback
        // exists regardless.
        callback(null, `${randomUUID()}${extension ?? ''}`);
      },
    }),
    limits: {
      fileSize: MAX_PRODUCT_IMAGE_BYTES,
      files: MAX_PRODUCT_IMAGES_PER_REQUEST,
    },
    fileFilter: (
      _req: unknown,
      file: Express.Multer.File,
      callback: MulterFileFilterCallback,
    ) => {
      if (!ALLOWED_PRODUCT_IMAGE_MIME_TYPES[file.mimetype]) {
        callback(
          new ApiException(
            HttpStatus.BAD_REQUEST,
            'UNSUPPORTED_FILE_TYPE',
            `Unsupported file type "${file.mimetype}". Allowed: ${Object.keys(
              ALLOWED_PRODUCT_IMAGE_MIME_TYPES,
            ).join(', ')}.`,
          ),
          false,
        );
        return;
      }
      callback(null, true);
    },
  };
}

// Multer cleans up its own multipart errors. Validation failures in Nest
// occur later, before the service can take ownership of the uploaded files.
export class StagedProductImagesInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const { files = [] } = context
      .switchToHttp()
      .getRequest<{ files?: Express.Multer.File[] }>();
    const stagedPaths = files.map((file) => file.path);
    return next.handle().pipe(
      catchError(async (error: unknown) => {
        await Promise.all(
          stagedPaths.map((path) => unlink(path).catch(() => undefined)),
        );
        throw error;
      }),
    );
  }
}

export function validateProductImage(bytes: Buffer, contentType: string): void {
  try {
    const image = inspectImage(bytes, { minWidth: 1, maxSide: 8192 });
    if (image.mime === contentType) return;
  } catch (error) {
    if (!(error instanceof ImageInspectError)) throw error;
    if (error.reason === 'DIMENSIONS') {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'PRODUCT_IMAGE_DIMENSIONS',
        error.message,
      );
    }
  }
  throw new ApiException(
    HttpStatus.BAD_REQUEST,
    'UNSUPPORTED_FILE_TYPE',
    'Upload a JPEG, PNG, WebP or AVIF image matching its declared MIME type.',
  );
}

export async function publishProductImages(files: Express.Multer.File[]) {
  // Check a single file at a time to keep memory bounded even with ten photos.
  for (const file of files) {
    validateProductImage(await readFile(file.path), file.mimetype);
  }
  if (!files.length) return files;
  await mkdir(PRODUCT_IMAGES_DIR, { recursive: true });
  const published: Express.Multer.File[] = [];
  try {
    for (const file of files) {
      const path = join(PRODUCT_IMAGES_DIR, file.filename);
      await rename(file.path, path);
      published.push({ ...file, path, destination: PRODUCT_IMAGES_DIR });
    }
    return published;
  } catch (error) {
    await Promise.all(
      published.map((file) => unlink(file.path).catch(() => undefined)),
    );
    throw error;
  }
}
