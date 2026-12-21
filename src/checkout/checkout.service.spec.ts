import { fakeAudit } from '../../test/helpers/fake-audit.js';
import { AuditService } from '../audit/audit.service.js';
import { makeTestCrypto } from '../../test/helpers/iddoc-test-crypto.js';
import { IdDocCryptoService } from '../crypto/id-doc-crypto.service.js';
import { createHash } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { CheckoutService } from './checkout.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { ConfigService } from '@nestjs/config';
import { STRIPE_CLIENT } from '../payments-stripe/stripe-client.interface.js';
import {
  CheckoutDto,
  CheckoutFulfillmentType,
  CheckoutPaymentRail,
} from './dto/checkout.dto.js';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service.js';
import { FxRateService } from '../fx/fx-rate.service.js';
import { ShippingValidationService } from '../shipping/shipping-validation.service.js';
import { ConsentService } from '../legal/consent.service.js';
import { SINGLETON_FX_RATE_ID } from './fx-rate.constants.js';

const CHARIZARD_ID = 'f65915f5-2931-4e50-af95-630b1fd7b950';
const PIKACHU_ID = '343c080e-6b92-48d0-9369-6cee233cf673';

function buildCartItem(overrides: {
  productId?: string;
  quantity?: number;
  productName?: string;
  priceUsd?: string;
  stock?: number;
  heldQty?: number;
}) {
  return {
    productId: overrides.productId ?? CHARIZARD_ID,
    quantity: overrides.quantity ?? 1,
    product: {
      id: overrides.productId ?? CHARIZARD_ID,
      name: overrides.productName ?? 'Charizard VMAX',
      priceUsd: new Prisma.Decimal(overrides.priceUsd ?? '89.99'),
      stock: overrides.stock ?? 12,
      heldQty: overrides.heldQty ?? 0,
    },
  };
}

/** Story 17.4: pickup is retired; the "simple" fixture is a flat delivery. */
function buildPickupDto(overrides: Partial<CheckoutDto> = {}): CheckoutDto {
  return {
    paymentRail: CheckoutPaymentRail.PAGO_MOVIL,
    fulfillmentType: CheckoutFulfillmentType.DELIVERY,
    recipientName: 'Maria Perez',
    recipientPhone: '0412-1234567',
    addressLine1: 'Av. Francisco de Miranda',
    city: 'Caracas',
    state: 'Distrito Capital',
    ...overrides,
  };
}

function buildDeliveryDto(overrides: Partial<CheckoutDto> = {}): CheckoutDto {
  return {
    paymentRail: CheckoutPaymentRail.PAGO_MOVIL,
    fulfillmentType: CheckoutFulfillmentType.DELIVERY,
    recipientName: 'Maria Perez',
    recipientPhone: '0412-1234567',
    addressLine1: 'Av. Francisco de Miranda',
    city: 'Caracas',
    state: 'Distrito Capital',
    ...overrides,
  };
}

function buildStripePickupDto(
  overrides: Partial<CheckoutDto> = {},
): CheckoutDto {
  return {
    paymentRail: CheckoutPaymentRail.STRIPE,
    fulfillmentType: CheckoutFulfillmentType.DELIVERY,
    recipientName: 'Maria Perez',
    recipientPhone: '0412-1234567',
    addressLine1: 'Av. Francisco de Miranda',
    city: 'Caracas',
    state: 'Distrito Capital',
    ...overrides,
  };
}

describe('CheckoutService', () => {
  let service: CheckoutService;
  let tx: {
    cart: {
      findFirst: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
    fxRateSetting: { findUnique: ReturnType<typeof vi.fn> };
    order: { create: ReturnType<typeof vi.fn> };
    productImage: { findMany: ReturnType<typeof vi.fn> };
    orderLine: { createMany: ReturnType<typeof vi.fn> };
    product: { findUniqueOrThrow: ReturnType<typeof vi.fn> };
    stockHold: { create: ReturnType<typeof vi.fn> };
    orderStatusHistory: { create: ReturnType<typeof vi.fn> };
    $executeRaw: ReturnType<typeof vi.fn>;
  };
  let prisma: {
    $transaction: ReturnType<typeof vi.fn>;
    order: { update: ReturnType<typeof vi.fn> };
  };
  let stripeClient: {
    createCheckoutSession: ReturnType<typeof vi.fn>;
    disabled?: boolean;
  };
  let paymentMethods: {
    resolveForCheckout: ReturnType<typeof vi.fn>;
    getStripeSwitch: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    tx = {
      cart: { findFirst: vi.fn(), delete: vi.fn() },
      fxRateSetting: { findUnique: vi.fn() },
      order: { create: vi.fn() },
      productImage: { findMany: vi.fn().mockResolvedValue([]) },
      orderLine: { createMany: vi.fn() },
      product: { findUniqueOrThrow: vi.fn() },
      stockHold: { create: vi.fn() },
      orderStatusHistory: { create: vi.fn() },
      $executeRaw: vi.fn(),
    };
    prisma = {
      $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)),
      order: { update: vi.fn() },
    };
    stripeClient = { createCheckoutSession: vi.fn() };
    paymentMethods = {
      getStripeSwitch: vi
        .fn()
        .mockResolvedValue({ enabled: true, version: 2, updatedAt: null }),
      resolveForCheckout: vi.fn().mockResolvedValue({
        v: 1,
        method: 'pago_movil',
        configVersion: 1,
        capturedAt: '2026-01-01T00:00:00.000Z',
        data: { bankName: 'Banco X', holderIdDoc: 'V-12345678' },
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CheckoutService,
        { provide: PrismaService, useValue: prisma },
        { provide: STRIPE_CLIENT, useValue: stripeClient },
        { provide: AuditService, useValue: fakeAudit(prisma) },
        { provide: ShippingValidationService, useValue: {} },
        { provide: PaymentMethodsService, useValue: paymentMethods },
        { provide: IdDocCryptoService, useValue: makeTestCrypto() },
        {
          provide: ConsentService,
          // Story 19.4: no document in force => nothing to accept (see consent.service.spec.ts).
          useValue: {
            assertAccepted: () =>
              Promise.resolve({ now: new Date(), versions: {} }),
            recordConsents: () => Promise.resolve(0),
          },
        },
        { provide: FxRateService, useValue: new FxRateService(null as never) },
        {
          provide: ConfigService,
          useValue: {
            get: vi.fn((_k: string, d?: string) => d ?? 'https://front.test'),
          },
        },
      ],
    }).compile();

    service = module.get<CheckoutService>(CheckoutService);

    // Sane defaults every "gets past stock/FX and into Order creation"
    // test relies on; individual tests override what they need.
    tx.fxRateSetting.findUnique.mockResolvedValue({
      id: SINGLETON_FX_RATE_ID,
      source: 'BCV_USD',
      maxAgeHours: 48,
      updatedAt: new Date(),
      rateFetchedAt: new Date(),
      providerUpdatedAt: null,
      vesPerUsd: new Prisma.Decimal('200.0000'),
    });
    tx.order.create.mockResolvedValue({
      id: 'order-1',
      paymentRail: 'PAGO_MOVIL',
    });
    tx.$executeRaw.mockResolvedValue(1);
    tx.stockHold.create.mockResolvedValue({ id: 'hold-1' });
    tx.orderStatusHistory.create.mockResolvedValue({ id: 'history-1' });
    tx.cart.delete.mockResolvedValue({ id: 'cart-1' });
    prisma.order.update.mockResolvedValue({ id: 'order-1' });
    stripeClient.createCheckoutSession.mockResolvedValue({
      sessionId: 'cs_test_1',
      url: 'https://checkout.stripe.test/cs_test_1',
    });
  });

  describe('empty cart (FR-12/checkout precondition)', () => {
    it('rejects with ApiException(422, EMPTY_CART) without touching the DB when there is no cartId', async () => {
      await expect(
        service.checkout(null, buildPickupDto()),
      ).rejects.toMatchObject({
        status: 422,
        response: { errorCode: 'EMPTY_CART' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects with ApiException(422, EMPTY_CART) when the cartId matches no live Cart', async () => {
      tx.cart.findFirst.mockResolvedValue(null);

      await expect(
        service.checkout('stale-cart-id', buildPickupDto()),
      ).rejects.toMatchObject({
        status: 422,
        response: { errorCode: 'EMPTY_CART' },
      });
      expect(tx.order.create).not.toHaveBeenCalled();
    });

    it('rejects with ApiException(422, EMPTY_CART) when the Cart exists but has zero items', async () => {
      tx.cart.findFirst.mockResolvedValue({ id: 'cart-1', items: [] });

      await expect(
        service.checkout('cart-1', buildPickupDto()),
      ).rejects.toMatchObject({
        status: 422,
        response: { errorCode: 'EMPTY_CART' },
      });
      expect(tx.order.create).not.toHaveBeenCalled();
    });
  });

  describe('stock re-validation (FR-12)', () => {
    it('rejects with ApiException(409, INSUFFICIENT_STOCK) listing EVERY insufficient line when the pre-check fails, and never creates an Order', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [
          buildCartItem({
            productId: CHARIZARD_ID,
            quantity: 5,
            stock: 3,
            heldQty: 0,
          }),
          buildCartItem({
            productId: PIKACHU_ID,
            quantity: 10,
            stock: 4,
            heldQty: 2,
          }),
        ],
      });

      await expect(
        service.checkout('cart-1', buildPickupDto()),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          errorCode: 'INSUFFICIENT_STOCK',
          details: {
            items: [
              { productId: CHARIZARD_ID, requested: 5, available: 3 },
              { productId: PIKACHU_ID, requested: 10, available: 2 },
            ],
          },
        },
      });
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(tx.cart.delete).not.toHaveBeenCalled();
    });

    it('rejects with ApiException(409, INSUFFICIENT_STOCK) when the pre-check passes but the AD-6 guarded UPDATE affects 0 rows (a concurrent checkout raced this one), and never deletes the cart', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({ quantity: 3, stock: 5, heldQty: 0 })],
      });
      tx.$executeRaw.mockResolvedValue(0); // guard lost the race
      tx.product.findUniqueOrThrow.mockResolvedValue({
        name: 'Charizard VMAX',
        stock: 5,
        isActive: true,
        heldQty: 5, // fully consumed by the winning concurrent checkout
      });

      await expect(
        service.checkout('cart-1', buildPickupDto()),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          errorCode: 'INSUFFICIENT_STOCK',
          details: {
            items: [{ productId: CHARIZARD_ID, requested: 3, available: 0 }],
          },
        },
      });
      // The Order row was created earlier in the SAME transaction callback,
      // but since we threw, Prisma's interactive transaction rolls the
      // whole thing back — nothing here asserts on the DB commit itself
      // (that's the e2e concurrency test's job), only that the service
      // never proceeds to the steps that would follow a real success.
      expect(tx.stockHold.create).not.toHaveBeenCalled();
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      expect(tx.cart.delete).not.toHaveBeenCalled();
    });
  });

  it('rejects an item withdrawn after it was added to the cart even with stock remaining', async () => {
    tx.cart.findFirst.mockResolvedValue({
      id: 'cart-1',
      items: [buildCartItem({})],
    });
    tx.$executeRaw.mockResolvedValue(0);
    tx.product.findUniqueOrThrow.mockResolvedValue({
      name: 'Charizard VMAX',
      stock: 12,
      heldQty: 0,
      isActive: false,
    });
    await expect(
      service.checkout('cart-1', buildPickupDto()),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        errorCode: 'INSUFFICIENT_STOCK',
        details: { items: [{ productId: CHARIZARD_ID, available: 0 }] },
      },
    });
    expect(tx.orderLine.createMany).not.toHaveBeenCalled();
    expect(tx.cart.delete).not.toHaveBeenCalled();
  });

  describe('successful checkout', () => {
    it('snapshots productName/unitPriceUsd/quantity/lineTotalUsd per line, totalUsd, and the FX rate/totalVes exactly once from the current FxRateSetting row', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [
          buildCartItem({
            productId: CHARIZARD_ID,
            quantity: 2,
            priceUsd: '89.99',
          }),
          buildCartItem({
            productId: PIKACHU_ID,
            quantity: 3,
            priceUsd: '14.99',
            productName: 'Pikachu Promo Card',
          }),
        ],
      });

      const cover = '/uploads/public/pikachu.webp';
      tx.productImage.findMany.mockResolvedValue([
        { productId: PIKACHU_ID, url: cover },
      ]);
      const result = await service.checkout('cart-1', buildPickupDto());
      expect(tx.productImage.findMany).toHaveBeenCalledTimes(1);
      expect(tx.orderLine.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            orderId: 'order-1',
            productId: CHARIZARD_ID,
            productImageUrl: null,
          }),
          expect.objectContaining({
            orderId: 'order-1',
            productId: PIKACHU_ID,
            productImageUrl: cover,
          }),
        ],
      });

      // 2*89.99 + 3*14.99 = 179.98 + 44.97 = 224.95
      expect(result.totalUsd).toBe(224.95);
      expect(result.fxRateVesPerUsd).toBe(200);
      expect(result.totalVes).toBe(44990); // 224.95 * 200
      expect(result.status).toBe('pending_verification');
      expect(result.lines).toEqual([
        {
          productId: CHARIZARD_ID,
          productName: 'Charizard VMAX',
          productImageUrl: null,
          unitPriceUsd: 89.99,
          quantity: 2,
          lineTotalUsd: 179.98,
        },
        {
          productId: PIKACHU_ID,
          productName: 'Pikachu Promo Card',
          productImageUrl: cover,
          unitPriceUsd: 14.99,
          quantity: 3,
          lineTotalUsd: 44.97,
        },
      ]);

      const orderCreateArg = tx.order.create.mock.calls[0][0] as {
        data: {
          totalUsd: Prisma.Decimal;
          fxRateVesPerUsd: Prisma.Decimal;
          totalVes: Prisma.Decimal;
        };
      };
      expect(orderCreateArg.data.totalUsd.toString()).toBe('224.95');
      expect(orderCreateArg.data.fxRateVesPerUsd.toString()).toBe('200');
      expect(orderCreateArg.data.totalVes.toString()).toBe('44990');
    });

    it('creates exactly one guarded StockHold UPDATE + StockHold row per cart line, and writes the []->pending_verification OrderStatusHistory row', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [
          buildCartItem({ productId: CHARIZARD_ID, quantity: 2 }),
          buildCartItem({ productId: PIKACHU_ID, quantity: 1 }),
        ],
      });

      await service.checkout('cart-1', buildPickupDto());

      expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
      expect(tx.stockHold.create).toHaveBeenCalledTimes(2);
      expect(tx.stockHold.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'order-1',
          productId: CHARIZARD_ID,
          quantity: 2,
        }) as unknown,
      });
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          fromStatus: null,
          toStatus: 'PENDING_VERIFICATION',
          actorType: 'SYSTEM',
          adminUserId: null,
        },
      });
    });

    it('clears the cart (deletes the Cart row) on success', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({})],
      });

      await service.checkout('cart-1', buildPickupDto());

      expect(tx.cart.delete).toHaveBeenCalledWith({ where: { id: 'cart-1' } });
    });

    it('returns a raw orderAccessToken whose SHA-256 hash matches accessTokenHash persisted on the Order, and never persists the raw value', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({})],
      });

      const result = await service.checkout('cart-1', buildPickupDto());

      expect(result.orderAccessToken).toMatch(/^[0-9a-f]{64}$/);

      const orderCreateArg = tx.order.create.mock.calls[0][0] as {
        data: { accessTokenHash: string };
      };
      const expectedHash = createHash('sha256')
        .update(result.orderAccessToken)
        .digest('hex');
      expect(orderCreateArg.data.accessTokenHash).toBe(expectedHash);
      expect(orderCreateArg.data.accessTokenHash).not.toBe(
        result.orderAccessToken,
      );
    });

    it('rejects fulfillmentType=pickup with 400 PICKUP_NOT_SUPPORTED before the transaction (no order, no hold)', async () => {
      await expect(
        service.checkout(
          'cart-1',
          buildPickupDto({ fulfillmentType: CheckoutFulfillmentType.PICKUP }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { errorCode: 'PICKUP_NOT_SUPPORTED' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.order.create).not.toHaveBeenCalled();
    });

    it('sets fulfillmentType=DELIVERY, copies the address fields, and hardcodes country=Venezuela for a delivery checkout', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({})],
      });

      await service.checkout(
        'cart-1',
        buildDeliveryDto({ addressLine2: 'Apto 4B' }),
      );

      const orderCreateArg = tx.order.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(orderCreateArg.data).toMatchObject({
        fulfillmentType: 'DELIVERY',
        addressLine1: 'Av. Francisco de Miranda',
        addressLine2: 'Apto 4B',
        city: 'Caracas',
        state: 'Distrito Capital',
        country: 'Venezuela',
      });
    });

    it('always persists status=PENDING_VERIFICATION and paymentRail=PAGO_MOVIL, never payment_processing', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({})],
      });

      await service.checkout('cart-1', buildPickupDto());

      const orderCreateArg = tx.order.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(orderCreateArg.data.status).toBe('PENDING_VERIFICATION');
      expect(orderCreateArg.data.paymentRail).toBe('PAGO_MOVIL');
    });
  });

  describe('manual rails and snapshot (Story 23.3)', () => {
    const oneItemCart = () =>
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({ quantity: 2, priceUsd: '10.00' })],
      });
    const snap = (method: string, extra: object = {}) => ({
      v: 1,
      method,
      configVersion: 4,
      capturedAt: '2026-01-01T00:00:00.000Z',
      data: {},
      ...extra,
    });

    it('binance_pay: PENDING_VERIFICATION, no FX/VES, snapshot with amountUsd, instructions from the snapshot', async () => {
      oneItemCart();
      paymentMethods.resolveForCheckout.mockResolvedValue(
        snap('binance_pay', {
          data: { payId: '123456', displayName: 'Tienda' },
        }),
      );
      tx.order.create.mockResolvedValue({
        id: 'order-1',
        paymentRail: 'BINANCE_PAY',
      });

      const r = await service.checkout(
        'cart-1',
        buildPickupDto({ paymentRail: CheckoutPaymentRail.BINANCE_PAY }),
      );

      const data = (
        tx.order.create.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(data.paymentRail).toBe('BINANCE_PAY');
      expect(data.status).toBe('PENDING_VERIFICATION');
      expect(data.fxRateVesPerUsd).toBeNull();
      expect(data.totalVes).toBeNull();
      expect(data.paymentSnapshot).toMatchObject({
        v: 1,
        method: 'binance_pay',
        configVersion: 4,
        amountUsd: '20.00',
      });
      expect(tx.fxRateSetting.findUnique).not.toHaveBeenCalled();
      expect(r.totalVes).toBeNull();
      expect(r.paymentInstructions).toMatchObject({
        method: 'binance_pay',
        payId: '123456',
        amountUsd: '20.00',
      });
      expect(r.stripe).toBeNull();
    });

    it('binance_onchain passes the (asset, network) pair, uppercased, to resolveForCheckout', async () => {
      oneItemCart();
      paymentMethods.resolveForCheckout.mockResolvedValue(
        snap('binance_onchain', {
          wallet: {
            asset: 'USDT',
            network: 'TRC20',
            address: 'Tx',
            memo: null,
          },
        }),
      );
      tx.order.create.mockResolvedValue({
        id: 'order-1',
        paymentRail: 'BINANCE_ONCHAIN',
      });
      const r = await service.checkout(
        'cart-1',
        buildPickupDto({
          paymentRail: CheckoutPaymentRail.BINANCE_ONCHAIN,
          paymentAsset: 'usdt',
          paymentNetwork: 'trc20',
        }),
      );
      expect(paymentMethods.resolveForCheckout).toHaveBeenCalledWith(
        tx,
        'binance_onchain',
        'USDT',
        'TRC20',
      );
      expect(r.paymentInstructions).toMatchObject({
        method: 'binance_onchain',
        address: 'Tx',
      });
    });

    it('pago_movil keeps FX/totalVes and gets amountVes in its instructions', async () => {
      oneItemCart();
      const r = await service.checkout('cart-1', buildPickupDto());
      expect(r.totalVes).toBe(4000);
      expect(r.paymentInstructions).toMatchObject({
        method: 'pago_movil',
        reference: 'order-1',
        amountUsd: '20.00',
        amountVes: 4000,
      });
    });

    it('an unavailable method stops the checkout before the Order and any stock hold', async () => {
      oneItemCart();
      paymentMethods.resolveForCheckout.mockRejectedValue(
        Object.assign(new Error('x'), { status: 422 }),
      );
      await expect(
        service.checkout('cart-1', buildPickupDto()),
      ).rejects.toMatchObject({ status: 422 });
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      expect(tx.stockHold.create).not.toHaveBeenCalled();
    });

    it('binance_onchain without asset/network => 400 PAYMENT_WALLET_REQUIRED, DB untouched', async () => {
      await expect(
        service.checkout(
          'cart-1',
          buildPickupDto({ paymentRail: CheckoutPaymentRail.BINANCE_ONCHAIN }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { errorCode: 'PAYMENT_WALLET_REQUIRED' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      CheckoutPaymentRail.PAGO_MOVIL,
      CheckoutPaymentRail.BINANCE_PAY,
      CheckoutPaymentRail.STRIPE,
    ])(
      'paymentAsset with %s => 400 PAYMENT_WALLET_NOT_ALLOWED',
      async (rail) => {
        await expect(
          service.checkout(
            'cart-1',
            buildPickupDto({ paymentRail: rail, paymentAsset: 'USDT' }),
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: { errorCode: 'PAYMENT_WALLET_NOT_ALLOWED' },
        });
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('stripe with STRIPE_ENABLED=false => 422 PAYMENT_METHOD_UNAVAILABLE (details.method=stripe), nothing created', async () => {
      stripeClient.disabled = true;
      await expect(
        service.checkout(
          'cart-1',
          buildPickupDto({ paymentRail: CheckoutPaymentRail.STRIPE }),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          errorCode: 'PAYMENT_METHOD_UNAVAILABLE',
          details: { method: 'stripe' },
        },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('stripe with the admin switch OFF => 422 PAYMENT_METHOD_UNAVAILABLE, nothing created', async () => {
      paymentMethods.getStripeSwitch.mockResolvedValue({
        enabled: false,
        version: 1,
        updatedAt: null,
      });
      await expect(
        service.checkout(
          'cart-1',
          buildPickupDto({ paymentRail: CheckoutPaymentRail.STRIPE }),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          errorCode: 'PAYMENT_METHOD_UNAVAILABLE',
          details: { method: 'stripe' },
        },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('stripe never resolves a manual method and has no snapshot', async () => {
      oneItemCart();
      tx.order.create.mockResolvedValue({
        id: 'order-1',
        paymentRail: 'STRIPE',
      });
      await service.checkout(
        'cart-1',
        buildPickupDto({ paymentRail: CheckoutPaymentRail.STRIPE }),
      );
      expect(paymentMethods.resolveForCheckout).not.toHaveBeenCalled();
      expect(
        (
          tx.order.create.mock.calls[0] as [{ data: Record<string, unknown> }]
        )[0].data.paymentSnapshot,
      ).toBeUndefined();
    });
  });

  describe('Stripe checkout (Story 14.4 / 14.5b)', () => {
    beforeEach(() => {
      tx.order.create.mockResolvedValue({
        id: 'order-1',
        paymentRail: 'STRIPE',
      });
    });

    it('creates the Order in PAYMENT_PROCESSING with paymentRail=STRIPE, null FX/VES fields, and reserves a StockHold per line (AD-50)', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({ quantity: 2, priceUsd: '89.99' })],
      });

      const result = await service.checkout('cart-1', buildStripePickupDto());

      const orderCreateArg = tx.order.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(orderCreateArg.data).toMatchObject({
        status: 'PAYMENT_PROCESSING',
        paymentRail: 'STRIPE',
        fxRateVesPerUsd: null,
        totalVes: null,
      });
      // stripe never reads the FX rate at all.
      expect(tx.fxRateSetting.findUnique).not.toHaveBeenCalled();
      // stripe reserves stock: one guarded UPDATE + one StockHold per line.
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.stockHold.create).toHaveBeenCalledTimes(1);

      expect(result.status).toBe('payment_processing');
      expect(result.fxRateVesPerUsd).toBeNull();
      expect(result.totalVes).toBeNull();
      expect(result.paymentInstructions).toBeNull();
    });

    it('still clears the cart and writes the []->payment_processing OrderStatusHistory row, actorType=system', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({})],
      });

      await service.checkout('cart-1', buildStripePickupDto());

      expect(tx.cart.delete).toHaveBeenCalledWith({ where: { id: 'cart-1' } });
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          fromStatus: null,
          toStatus: 'PAYMENT_PROCESSING',
          actorType: 'SYSTEM',
          adminUserId: null,
        },
      });
    });

    it('re-validates stock per line (shared FR-12 pre-check) and rejects with 409 INSUFFICIENT_STOCK without ever calling Stripe', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({ quantity: 5, stock: 3, heldQty: 0 })],
      });

      await expect(
        service.checkout('cart-1', buildStripePickupDto()),
      ).rejects.toMatchObject({
        status: 409,
        response: { errorCode: 'INSUFFICIENT_STOCK' },
      });
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(stripeClient.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('creates the Stripe session, persists stripeCheckoutSessionId, and returns the hosted url (no paymentInstructions)', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({ quantity: 2, priceUsd: '89.99' })],
      });

      const result = await service.checkout('cart-1', buildStripePickupDto());

      expect(stripeClient.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: 'order-1',
          currency: 'usd',
          lines: [
            expect.objectContaining({ unitAmountCents: 8999, quantity: 2 }),
          ],
        }),
      );
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'order-1' },
        data: { stripeCheckoutSessionId: 'cs_test_1' },
      });
      expect(result.stripe).toEqual({
        sessionId: 'cs_test_1',
        url: 'https://checkout.stripe.test/cs_test_1',
      });
      expect(result.paymentInstructions).toBeNull();
      expect(result).not.toHaveProperty('pay' + 'pal');
    });

    it('on Stripe failure: guardedly transitions the already-committed Order to PAYMENT_FAILED and rejects with a 502', async () => {
      tx.cart.findFirst.mockResolvedValue({
        id: 'cart-1',
        items: [buildCartItem({})],
      });
      stripeClient.createCheckoutSession.mockRejectedValue(
        new Error('Stripe is down'),
      );

      await expect(
        service.checkout('cart-1', buildStripePickupDto()),
      ).rejects.toMatchObject({
        status: 502,
        response: { errorCode: 'STRIPE_SESSION_CREATION_FAILED' },
      });

      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'order-1',
          fromStatus: 'PAYMENT_PROCESSING',
          toStatus: 'PAYMENT_FAILED',
          actorType: 'SYSTEM',
        }) as unknown,
      });
      expect(prisma.order.update).not.toHaveBeenCalled();
    });
  });
});
