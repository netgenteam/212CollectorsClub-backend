import type { PaymentInstructions } from '../../payment-methods/payment-instructions.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FxRateSource } from '../../generated/prisma/enums.js';

/**
 * Story 5.1 (AD-8): the fulfillment/delivery details captured once at
 * Story 4.1 checkout, read back here unchanged. `addressLine1`/
 * `addressLine2`/`city`/`state`/`country` are always null for a `pickup`
 * Order and always populated for a `delivery` one — the exact same
 * conditional-population rule `Order` itself documents in
 * `schema.prisma`, just mirrored on the way out instead of in.
 */
export class OrderFulfillmentDto {
  @ApiProperty({
    example: 'delivery',
    enum: ['delivery', 'pickup'],
    description: 'AD-8 fulfillment type, lowercased.',
  })
  type: string;

  @ApiProperty({ example: 'Maria Perez' })
  recipientName: string;

  @ApiProperty({ example: '0412-1234567' })
  recipientPhone: string;

  @ApiPropertyOptional({
    example: 'Av. Francisco de Miranda, Torre A, Piso 4',
    nullable: true,
    description: 'Null when fulfillment type is "pickup".',
  })
  addressLine1: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Null when fulfillment type is "pickup".',
  })
  addressLine2: string | null;

  @ApiPropertyOptional({
    example: 'Caracas',
    nullable: true,
    description: 'Null when fulfillment type is "pickup".',
  })
  city: string | null;

  @ApiPropertyOptional({
    example: 'Distrito Capital',
    nullable: true,
    description: 'Null when fulfillment type is "pickup".',
  })
  state: string | null;

  @ApiPropertyOptional({
    example: 'Venezuela',
    nullable: true,
    description: 'Null when fulfillment type is "pickup".',
  })
  country: string | null;

  @ApiPropertyOptional({
    example: 'V-****5678',
    nullable: true,
    description:
      'Story 17.5 / 20.3 (FR-125): recipient national ID snapshot, ALWAYS masked (type + last 4 digits) in this view; the full value only comes from the admin reveal action. Null on legacy orders without one.',
  })
  recipientIdDoc: string | null;

  @ApiPropertyOptional({
    example: 'J-****6789',
    nullable: true,
    description:
      'Story 20.3 (AD-97): fiscal ID of the buyer, masked. Null until Story 20.4 writes it and on historical orders (A88).',
  })
  buyerIdDoc: string | null;

  @ApiPropertyOptional({
    enum: ['V', 'E', 'J', 'P', 'G'],
    nullable: true,
    description:
      'Story 20.3 (AD-97): type letter of the buyer ID; null as above.',
  })
  buyerIdType: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Story 20.3 (AD-97): legal name for J/G buyers; null as above.',
  })
  buyerLegalName: string | null;

  @ApiPropertyOptional({
    example: 'agency_office',
    enum: ['agency_office', 'home_delivery'],
    nullable: true,
    description:
      'Story 17.5: delivery mode (lowercase); null on legacy orders.',
  })
  deliveryMode: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'MRW Chacao' })
  agencyBranchName: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'CHA-01' })
  agencyBranchCode: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Chacao' })
  municipality: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Chacao' })
  parish: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Frente a la plaza' })
  referencePoint: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: 'object',
    properties: {
      name: { type: 'string', example: 'MRW' },
      code: { type: 'string', example: 'MRW' },
    },
    description:
      'Story 17.5: shipping agency (name/code only, never the tracking template); null when none.',
  })
  shippingAgency: { name: string; code: string } | null;

  @ApiPropertyOptional({ nullable: true, example: 'MRW0012345' })
  trackingNumber: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 'https://agency.example/track?n=MRW0012345',
    description:
      'Agency template with {trackingNumber} URL-encoded; null if number, agency or template is missing.',
  })
  trackingUrl: string | null;
}

/** One snapshotted Order line — the exact same shape/values the Story 4.1
 * checkout response already returned once; repeated here so a buyer who
 * lost that original response can still see what they ordered. */
export class OrderLookupLineDto {
  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty({ example: 'Charizard VMAX' })
  productName: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Product cover at checkout, when available.',
  })
  productImageUrl: string | null;

  @ApiProperty({ example: 89.99 })
  unitPriceUsd: number;

  @ApiProperty({ example: 2 })
  quantity: number;

  @ApiProperty({ example: 179.98 })
  lineTotalUsd: number;
}

/**
 * Story 5.1 AC1: response body of `GET /api/v1/orders/{orderId}`. Covers
 * FR-13's retrievability requirement — mirrors most of Story 4.1's
 * `CheckoutResponseDto`, minus the one field that must NEVER be echoed
 * back: `orderAccessToken` itself (only its hash is persisted; re-showing
 * it here would defeat the point of a one-time token).
 */
export class OrderDetailResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId: string;

  @ApiProperty({
    example: 'pending_verification',
    description: "The Order's current AD-7 status, lowercased.",
  })
  status: string;

  @ApiProperty({
    example: 'pago_movil',
    enum: ['pago_movil', 'binance_pay', 'binance_onchain', 'stripe'],
  })
  paymentRail: string;

  @ApiPropertyOptional({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description:
      'Story 23.4: payment instructions built from the frozen order snapshot, discriminated by `method` (pago_movil | binance_pay | binance_onchain). Null for stripe orders and orders created before Epic 23.',
  })
  paymentInstructions: PaymentInstructions | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '00123456',
    description:
      'Story 23.4: payment reference of the latest proof of payment (null when none or none reported). Not the Pago Móvil `paymentInstructions.reference`, which is the order id.',
  })
  reference: string | null;

  @ApiProperty({ type: OrderFulfillmentDto })
  fulfillment: OrderFulfillmentDto;

  @ApiProperty({ example: 179.98 })
  totalUsd: number;

  @ApiPropertyOptional({
    example: 40.5,
    nullable: true,
    description: 'Null for a stripe Order (AD-3).',
  })
  fxRateVesPerUsd: number | null;

  @ApiPropertyOptional({
    enum: FxRateSource,
    enumName: 'FxRateSource',
    nullable: true,
    description:
      'Story 18.3: source of fxRateVesPerUsd (BCV_USD | BCV_EUR | PARALELO_USD | MANUAL). Null for stripe and for historical Orders.',
  })
  fxRateSource: FxRateSource | null;

  @ApiPropertyOptional({
    example: 7289.19,
    nullable: true,
    description: 'Null for a stripe Order (AD-3).',
  })
  totalVes: number | null;

  @ApiProperty({ type: [OrderLookupLineDto] })
  lines: OrderLookupLineDto[];

  @ApiProperty({ example: '2026-09-24T17:41:08.000Z' })
  createdAt: string;

  @ApiProperty({
    example: '2026-09-24T17:45:12.000Z',
    description:
      'Last time this Order row changed (e.g. its last status transition).',
  })
  updatedAt: string;

  @ApiProperty({
    nullable: true,
    example: 3,
    description:
      'Story 19.4: version of `terminos` accepted at checkout. Null for historical orders or when that document had no version in force.',
  })
  termsVersion: number | null;

  @ApiProperty({ nullable: true, example: 2 })
  shippingVersion: number | null;

  @ApiProperty({ nullable: true, example: 2 })
  returnsVersion: number | null;

  @ApiProperty({
    nullable: true,
    example: '2026-09-24T17:41:08.000Z',
    description: 'DB clock of the acceptance; null when nothing was accepted.',
  })
  termsAcceptedAt: string | null;
}

/**
 * Story 5.1 AC2/AC3: one row of `GET /api/v1/orders/{orderId}/history`.
 * `fromStatus` is null only for the very first row on an Order (its
 * creation transition, `recordInitialOrderStatus` in
 * `common/order-status-transition.ts`) — every later row always has a real
 * prior status.
 */
export class OrderStatusHistoryEntryDto {
  @ApiPropertyOptional({
    example: 'pending_verification',
    nullable: true,
    description: 'Null only on the very first row (Order creation).',
  })
  fromStatus: string | null;

  @ApiProperty({ example: 'paid' })
  toStatus: string;

  @ApiProperty({
    example: 'admin',
    enum: ['system', 'stripe_webhook', 'admin', 'cron'],
  })
  actorType: string;

  @ApiProperty({ example: '2026-09-24T17:45:12.000Z' })
  createdAt: string;
}

/**
 * Story 12.6 (FR-45): `GET /api/v1/auth/orders/{orderId}` — the exact
 * lookup detail shape plus the full status history (oldest first).
 */
export class CustomerOrderDetailResponseDto extends OrderDetailResponseDto {
  @ApiProperty({ type: [OrderStatusHistoryEntryDto] })
  statusHistory: OrderStatusHistoryEntryDto[];
}
