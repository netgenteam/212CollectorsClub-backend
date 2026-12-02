import { HttpStatus, Injectable } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiException } from '../common/api-exception.js';
import { OrderStatus } from '../generated/prisma/enums.js';
import type { Order, ProofOfPayment } from '../generated/prisma/client.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MANUAL_KEY_BY_SNAPSHOT_METHOD,
  type PaymentSnapshot,
} from '../payment-methods/payment-instructions.js';
import { validateReference } from '../payment-methods/payment-catalog.js';
import { PROOF_OF_PAYMENT_SUBDIR } from './upload-paths.constants.js';
import {
  ProofOfPaymentDto,
  ProofOfPaymentStatusResponseDto,
} from './dto/proof-of-payment-response.dto.js';

function orderNotAwaitingProofException(
  currentStatus: OrderStatus,
): ApiException {
  return new ApiException(
    HttpStatus.CONFLICT,
    'ORDER_NOT_AWAITING_PROOF',
    `This Order is in status "${currentStatus.toLowerCase()}" and can no longer accept a Proof-of-Payment upload — only an Order still "pending_verification" can.`,
  );
}

/** Orders in these statuses hold their payment reference (AD-116); rejected/expired/cancelled release it. */
const REFERENCE_HOLDING_STATUSES: OrderStatus[] = [
  OrderStatus.PAYMENT_PROCESSING,
  OrderStatus.PENDING_VERIFICATION,
  OrderStatus.PAID,
  OrderStatus.FULFILLED,
];

class ReferenceDuplicateError extends Error {}

function snapshotOf(order: Order): PaymentSnapshot | null {
  const s = order.paymentSnapshot as Partial<PaymentSnapshot> | null;
  if (
    s &&
    typeof s === 'object' &&
    s.v === 1 &&
    typeof s.method === 'string' &&
    s.method in MANUAL_KEY_BY_SNAPSHOT_METHOD
  )
    return s as PaymentSnapshot;
  return null;
}

@Injectable()
export class ProofOfPaymentService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Story 4.2's own open question ("¿qué pasa si la Order ya no está en un
   * estado donde tenga sentido subir comprobante?", not a fixed AC):
   * resolved here as **reject**, not silently accept. `PENDING_VERIFICATION`
   * is the only status a Pago Móvil Order sits in before Admin's Story 9.2
   * confirm/reject (AD-7's state machine) — once it has moved on (`PAID`,
   * `PAYMENT_REJECTED`, `EXPIRED`, `CANCELLED`, `FULFILLED`; `PAYMENT_FAILED`/
   * `PAYMENT_PROCESSING` never apply to a Pago Móvil Order at all, Story
   * 4.1), the decision has already been made or the hold has already
   * lapsed — accepting a further upload would let a buyer keep filing
   * "evidence" against an Order admin will never look at again, or pile up
   * files with no reviewer. Rejecting with 409 (this codebase's existing
   * convention for a business-state conflict, e.g. `INSUFFICIENT_STOCK`)
   * is more informative to the buyer than a generic error, and cheap to
   * relax later if product wants otherwise.
   *
   * By the time this runs, multer's `FileInterceptor` has already written
   * `file` to disk (interceptors run before the handler) — so a rejection
   * here also deletes that now-orphaned file (best-effort; a failed
   * cleanup is logged-and-swallowed, never surfaced as a 500 on top of the
   * 409 the caller already gets) and creates no `ProofOfPayment` row.
   */
  async recordUpload(
    order: Order,
    file: Express.Multer.File,
    reference?: unknown,
  ): Promise<ProofOfPaymentStatusResponseDto> {
    try {
      return await this.record(order, file, reference);
    } catch (err) {
      // Any rejection removes the file multer already wrote; no row was created.
      await unlink(file.path).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Story 23.4 (AD-116): status first, then the reference (required and validated per method/network
   * on orders with a snapshot; optional on older orders), then the duplicate check under an advisory lock.
   */
  private async record(
    order: Order,
    file: Express.Multer.File,
    reference: unknown,
  ): Promise<ProofOfPaymentStatusResponseDto> {
    if (order.status !== OrderStatus.PENDING_VERIFICATION) {
      throw orderNotAwaitingProofException(order.status);
    }

    const snapshot = snapshotOf(order);
    const blank =
      reference === undefined ||
      reference === null ||
      (typeof reference === 'string' && reference.trim() === '');
    let cleanRef: string | null = null;
    let referenceKey: string | null = null;
    if (blank) {
      if (snapshot) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'PAYMENT_REFERENCE_REQUIRED',
          'The payment reference is required in the "reference" field.',
        );
      }
    } else {
      const method = snapshot
        ? MANUAL_KEY_BY_SNAPSHOT_METHOD[snapshot.method]
        : 'PAGO_MOVIL';
      const network = snapshot?.wallet?.network ?? null;
      const value = typeof reference === 'string' ? reference.trim() : '';
      const result = validateReference(method, network, value);
      if (!result.ok) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'PAYMENT_REFERENCE_INVALID',
          'The payment reference has an invalid format for this payment method.',
          { expected: result.expected },
        );
      }
      cleanRef = value;
      referenceKey = result.key;
    }

    // Relative to `uploads/private/` (AD-12's DB convention — never an
    // absolute path, never a public URL). `file.filename` is the
    // server-generated UUID+extension name `proof-of-payment-multer.config`
    // chose; `file.originalname` (client input) is never read here either.
    const relativePath = join(PROOF_OF_PAYMENT_SUBDIR, file.filename);

    const data = {
      orderId: order.id,
      filePath: relativePath,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      reference: cleanRef,
      referenceKey,
    };
    let created: ProofOfPayment;
    if (referenceKey === null) {
      created = await this.prisma.proofOfPayment.create({ data });
    } else {
      try {
        created = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${referenceKey}, 0))`,
          );
          const other = await tx.proofOfPayment.findFirst({
            where: {
              referenceKey,
              orderId: { not: order.id },
              order: { status: { in: REFERENCE_HOLDING_STATUSES } },
            },
            select: { id: true },
          });
          if (other) throw new ReferenceDuplicateError();
          return tx.proofOfPayment.create({ data });
        });
      } catch (err) {
        if (err instanceof ReferenceDuplicateError) {
          throw new ApiException(
            HttpStatus.CONFLICT,
            'PAYMENT_REFERENCE_DUPLICATE',
            'This payment reference has already been reported for another order.',
          );
        }
        throw err;
      }
    }

    return {
      hasProofOfPayment: true,
      latestProofOfPayment: this.toDto(created),
    };
  }

  /** Story 4.2 AC3: always a normal 200-shaped answer, even when the Order
   * has nothing uploaded yet — see `ProofOfPaymentStatusResponseDto`. */
  async getStatus(orderId: string): Promise<ProofOfPaymentStatusResponseDto> {
    const latest = await this.prisma.proofOfPayment.findFirst({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
    });

    return {
      hasProofOfPayment: latest !== null,
      latestProofOfPayment: latest ? this.toDto(latest) : null,
    };
  }

  private toDto(row: ProofOfPayment): ProofOfPaymentDto {
    return {
      id: row.id,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt.toISOString(),
      reference: row.reference,
    };
  }
}
