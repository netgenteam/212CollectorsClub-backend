import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  ExceptionFilter,
  HttpStatus,
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { AdminAuthGuard } from '../common/admin-auth.guard.js';
import { PaymentQrResponseDto } from './dto/payment-method.dto.js';
import {
  PaymentMethodQrService,
  paymentQrMaxBytes,
  type PaymentQrResult,
} from './payment-method-qr.service.js';

/** multer size limit (413) re-shaped into this API's `errorCode` body. */
@Catch(PayloadTooLargeException)
export class PaymentQrTooLargeFilter implements ExceptionFilter {
  catch(_e: PayloadTooLargeException, host: ArgumentsHost): void {
    const max = paymentQrMaxBytes();
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(HttpStatus.PAYLOAD_TOO_LARGE)
      .json({
        statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
        errorCode: 'PAYMENT_QR_TOO_LARGE',
        message: `The image exceeds the maximum of ${max} bytes.`,
        details: { maxBytes: max },
      });
  }
}

/** Other multer rejections: unexpected field name => REQUIRED; extra files => MULTIPART_INVALID. */
@Catch(BadRequestException)
export class PaymentQrMultipartFilter implements ExceptionFilter {
  catch(exception: BadRequestException, host: ArgumentsHost): void {
    const raw = exception.getResponse();
    const m =
      typeof raw === 'string'
        ? raw
        : ((raw as { message?: string | string[] }).message ??
          exception.message);
    const message = Array.isArray(m) ? m.join('; ') : m;
    const unexpected = /unexpected (file )?field/i.test(message);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(HttpStatus.BAD_REQUEST)
      .json({
        statusCode: HttpStatus.BAD_REQUEST,
        errorCode: unexpected
          ? 'PAYMENT_QR_REQUIRED'
          : 'PAYMENT_QR_MULTIPART_INVALID',
        message,
        details: { hint: 'Send exactly one file in the "file" field.' },
      });
  }
}

/** Story 23.2 (AD-114, A135): upload of the Binance Pay QR image. */
@ApiTags('admin-payment-methods')
@ApiBearerAuth('admin-jwt')
@UseGuards(AdminAuthGuard)
@Controller('admin/payment-methods/binance-pay/qr')
export class PaymentMethodQrController {
  constructor(private readonly qr: PaymentMethodQrService) {}

  @Post()
  @UseFilters(PaymentQrTooLargeFilter, PaymentQrMultipartFilter)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { files: 1, fileSize: paymentQrMaxBytes() },
    }),
  )
  @ApiOperation({
    summary: 'Upload the Binance Pay QR (jpg/png/webp/avif)',
    description:
      'Format decided by magic bytes. Max PAYMENT_QR_MAX_BYTES (def. 2 MB); width 200-4096 px, height <= 4096. Stored as /uploads/public/payment-methods/<uuid>.<ext>; send the returned `url` as `qrImageUrl` of the binance-pay PUT (the only accepted form). Orphan files are not deleted.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
      required: ['file'],
    },
  })
  @ApiCreatedResponse({ type: PaymentQrResponseDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'errorCode PAYMENT_QR_REQUIRED | UNSUPPORTED_FILE_TYPE | PAYMENT_QR_MULTIPART_INVALID.',
  })
  @ApiResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'errorCode INVALID_ADMIN_TOKEN.',
  })
  @ApiResponse({
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: 'errorCode PAYMENT_QR_TOO_LARGE (details.maxBytes).',
  })
  @ApiResponse({
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'errorCode PAYMENT_QR_DIMENSIONS (details: width, height).',
  })
  upload(
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<PaymentQrResult> {
    return this.qr.upload(file);
  }
}
