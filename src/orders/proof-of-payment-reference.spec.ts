import { ProofOfPaymentService } from './proof-of-payment.service.js';
import { OrderStatus } from '../generated/prisma/enums.js';
import type { Order } from '../generated/prisma/client.js';

const unlinkMock = vi.fn().mockResolvedValue(undefined);
vi.mock('node:fs/promises', () => ({
  unlink: (...args: unknown[]) =>
    (unlinkMock as (...a: unknown[]) => unknown)(...args),
}));

const EVM = '0x' + 'aB'.repeat(32);
const TRON = 'aB'.repeat(32);
const SOL = '5'.repeat(70);

function order(
  snapshot: unknown,
  status: OrderStatus = OrderStatus.PENDING_VERIFICATION,
): Order {
  return { id: 'o1', status, paymentSnapshot: snapshot } as unknown as Order;
}
const snap = (method: string, network?: string) => ({
  v: 1,
  method,
  configVersion: 1,
  capturedAt: 'x',
  amountUsd: '10.00',
  data: {},
  ...(network ? { wallet: { asset: 'USDT', network, address: 'a' } } : {}),
});
const file = {
  filename: 'f.png',
  path: '/tmp/f.png',
  mimetype: 'image/png',
  size: 1,
} as Express.Multer.File;

describe('ProofOfPaymentService reference handling (Story 23.4)', () => {
  let tx: {
    $executeRaw: ReturnType<typeof vi.fn>;
    proofOfPayment: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
  };
  let prisma: {
    proofOfPayment: { create: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };
  let service: ProofOfPaymentService;

  beforeEach(() => {
    unlinkMock.mockClear();
    const row = (d: { data: Record<string, unknown> }) => ({
      id: 'p1',
      mimeType: 'image/png',
      sizeBytes: 1,
      createdAt: new Date(0),
      reference: null,
      ...d.data,
    });
    tx = {
      $executeRaw: vi.fn(),
      proofOfPayment: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi
          .fn()
          .mockImplementation((d: { data: Record<string, unknown> }) =>
            Promise.resolve(row(d)),
          ),
      },
    };
    prisma = {
      proofOfPayment: {
        create: vi
          .fn()
          .mockImplementation((d: { data: Record<string, unknown> }) =>
            Promise.resolve(row(d)),
          ),
      },
      $transaction: vi.fn((cb: (t: unknown) => unknown) => cb(tx)),
    };
    service = new ProofOfPaymentService(prisma as never);
  });

  const fails = async (
    o: Order,
    ref: unknown,
    code: string,
    status: number,
  ) => {
    await expect(service.recordUpload(o, file, ref)).rejects.toMatchObject({
      status,
      response: expect.objectContaining({ errorCode: code }) as unknown,
    });
    expect(unlinkMock).toHaveBeenCalledWith(file.path);
    expect(prisma.proofOfPayment.create).not.toHaveBeenCalled();
    expect(tx.proofOfPayment.create).not.toHaveBeenCalled();
  };

  it('snapshot order: missing/blank reference => 400 PAYMENT_REFERENCE_REQUIRED', async () => {
    await fails(
      order(snap('pago_movil')),
      undefined,
      'PAYMENT_REFERENCE_REQUIRED',
      400,
    );
    await fails(
      order(snap('binance_pay')),
      '   ',
      'PAYMENT_REFERENCE_REQUIRED',
      400,
    );
  });

  it('status is checked before the reference', async () => {
    await fails(
      order(snap('pago_movil'), OrderStatus.PAID),
      undefined,
      'ORDER_NOT_AWAITING_PROOF',
      409,
    );
  });

  it.each([
    ['pago_movil', undefined, '123', '1234'],
    ['pago_movil', undefined, '12a45', '12345678'],
    ['binance_pay', undefined, 'abc-1234', 'ab12CD34'],
    ['binance_onchain', 'TRC20', EVM, TRON],
    ['binance_onchain', 'BEP20', TRON, EVM],
    ['binance_onchain', 'SOL', EVM, SOL],
  ])('%s/%s: %s is invalid, %s is valid', async (m, net, bad, good) => {
    await fails(order(snap(m, net)), bad, 'PAYMENT_REFERENCE_INVALID', 400);
    const res = await service.recordUpload(order(snap(m, net)), file, good);
    expect(res.latestProofOfPayment?.reference).toBe(good);
  });

  it('invalid reference carries details.expected', async () => {
    await expect(
      service.recordUpload(order(snap('pago_movil')), file, 'x'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        details: { expected: '4 to 20 digits' },
      }) as unknown,
    });
  });

  it('non-string reference is invalid', async () => {
    await fails(
      order(snap('pago_movil')),
      ['1234', '5678'],
      'PAYMENT_REFERENCE_INVALID',
      400,
    );
  });

  it('normalizes the key: EVM/TRON lowercase, Binance Pay uppercase, method[:network] prefix', async () => {
    await service.recordUpload(
      order(snap('binance_onchain', 'ERC20')),
      file,
      EVM,
    );
    expect(tx.proofOfPayment.create.mock.calls[0][0]).toMatchObject({
      data: {
        reference: EVM,
        referenceKey: `BINANCE_ONCHAIN:ERC20:${EVM.toLowerCase()}`,
      },
    });
    await service.recordUpload(order(snap('binance_pay')), file, ' ab12cd34 ');
    expect(tx.proofOfPayment.create.mock.calls[1][0]).toMatchObject({
      data: { reference: 'ab12cd34', referenceKey: 'BINANCE_PAY:AB12CD34' },
    });
  });

  it('duplicate held by another active order => 409 and no row; lookup excludes own order and released statuses', async () => {
    tx.proofOfPayment.findFirst.mockResolvedValue({ id: 'other' });
    await fails(
      order(snap('pago_movil')),
      '123456',
      'PAYMENT_REFERENCE_DUPLICATE',
      409,
    );
    const where = (
      tx.proofOfPayment.findFirst.mock.calls[0][0] as {
        where: { orderId: unknown; order: { status: { in: string[] } } };
      }
    ).where;
    expect(where.orderId).toEqual({ not: 'o1' });
    expect(where.order.status.in.sort()).toEqual(
      [
        'FULFILLED',
        'PAID',
        'PAYMENT_PROCESSING',
        'PENDING_VERIFICATION',
      ].sort(),
    );
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it('legacy order (no snapshot): reference optional; blank accepted without key', async () => {
    const res = await service.recordUpload(order(null), file, '');
    expect(res.hasProofOfPayment).toBe(true);
    expect(prisma.proofOfPayment.create.mock.calls[0][0]).toMatchObject({
      data: { reference: null, referenceKey: null },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
