import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { FxRateSource } from '../../generated/prisma/enums.js';

export class CheckoutOrderLineResponseDto {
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

  @ApiProperty({ example: 89.99, description: 'Snapshotted unit price (USD).' })
  unitPriceUsd: number;

  @ApiProperty({ example: 2 })
  quantity: number;

  @ApiProperty({
    example: 179.98,
    description: 'Snapshotted line total (USD).',
  })
  lineTotalUsd: number;
}

/**
 * Story 4.1 + 23.3 (AD-115): Pago Móvil instructions, built from the order's frozen snapshot.
 * Keeps the Story 4.1 keys (`bankName`, `idNumber`, `phone`, `reference`).
 */
export class PagoMovilInstructionsDto {
  @ApiProperty({ enum: ['pago_movil'] })
  method: 'pago_movil';

  @ApiProperty({ example: 'Banco Mercantil' })
  bankName: string;

  @ApiProperty({ example: '0105' })
  bankCode: string;

  @ApiProperty({ example: 'V-12345678', description: 'Holder ID document.' })
  idNumber: string;

  @ApiProperty({ example: 'Tienda 212' })
  holderName: string;

  @ApiProperty({ example: '04121234567' })
  phone: string;

  @ApiProperty({
    format: 'uuid',
    description:
      'Reference the buyer should cite on the Pago Móvil transfer — this is the new Order id.',
  })
  reference: string;

  @ApiProperty({ example: '179.98' })
  amountUsd: string;

  @ApiPropertyOptional({
    example: 7289.19,
    nullable: true,
    description: 'Total in VES at the snapshotted rate (Epic 18).',
  })
  amountVes: number | null;

  @ApiPropertyOptional({ nullable: true })
  instructions: string | null;
}

export class BinancePayInstructionsDto {
  @ApiProperty({ enum: ['binance_pay'] })
  method: 'binance_pay';

  @ApiProperty({ example: '123456789' })
  payId: string;

  @ApiProperty({ example: 'Tienda 212' })
  displayName: string;

  @ApiPropertyOptional({ nullable: true })
  binanceUser: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '/uploads/public/payment-methods/<uuid>.png',
  })
  qrImageUrl: string | null;

  @ApiProperty({ example: '179.98' })
  amountUsd: string;

  @ApiProperty({ enum: ['USDT'] })
  asset: 'USDT';

  @ApiPropertyOptional({ nullable: true })
  instructions: string | null;
}

export class BinanceOnchainInstructionsDto {
  @ApiProperty({ enum: ['binance_onchain'] })
  method: 'binance_onchain';

  @ApiProperty({ example: 'USDT' })
  asset: string;

  @ApiProperty({ example: 'TRC20' })
  network: string;

  @ApiProperty()
  address: string;

  @ApiPropertyOptional({ nullable: true })
  memo: string | null;

  @ApiProperty({ example: '179.98' })
  amountUsd: string;

  @ApiPropertyOptional({ nullable: true })
  instructions: string | null;

  @ApiProperty({
    description:
      'Fixed server text: sending another asset or using another network can lose the funds.',
  })
  networkWarning: string;
}

export type PaymentInstructionsDto =
  | PagoMovilInstructionsDto
  | BinancePayInstructionsDto
  | BinanceOnchainInstructionsDto;

/**
 * Story 14.4 (AD-46): the Stripe half of a successful `POST /api/v1/checkout`
 * (`paymentRail=stripe` only; `null` otherwise). `url` is Stripe's hosted
 * Checkout page; reaching `success_url` afterwards pays nothing, only the
 * signed webhook (14.5) does.
 */
export class StripeCheckoutSessionDto {
  @ApiProperty({
    example: 'cs_test_a1b2c3',
    description:
      "Stripe's Checkout Session id — also persisted on Order.stripeCheckoutSessionId.",
  })
  sessionId: string;

  @ApiProperty({
    description: "Redirect the buyer here: Stripe's hosted payment page.",
  })
  url: string;
}

/**
 * Story 4.1: response body of a successful `POST /api/v1/checkout`.
 * `orderAccessToken` is the one-time opaque token (AD-17) — this is the
 * ONLY time the raw value is ever exposed; only its SHA-256 hash is
 * persisted (`Order.accessTokenHash`). The buyer must save it themselves
 * (e.g. Story 4.2's Proof-of-Payment upload, Story 5.1's order lookup, both
 * out of this story's scope, will require it).
 *
 * AD-3: `fxRateVesPerUsd`/`totalVes` are `null` for stripe and for the Binance rails (only pago_movil
 * takes FX); `paymentInstructions` is `null` for a
 * `paymentRail=stripe` checkout (Stripe orders never touch VES); `stripe`
 * is `null` for a `paymentRail=pago_movil` checkout instead. Exactly one
 * of `paymentInstructions`/`stripe` is ever non-null on any given response — which one tells the frontend which flow to render.
 */
@ApiExtraModels(
  PagoMovilInstructionsDto,
  BinancePayInstructionsDto,
  BinanceOnchainInstructionsDto,
)
export class CheckoutResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId: string;

  @ApiProperty({
    example: 'pending_verification',
    description:
      'The Order status immediately after checkout (AD-7): "pending_verification" for pago_movil, "payment_processing" for stripe.',
  })
  status: string;

  @ApiProperty({ example: 179.98 })
  totalUsd: number;

  @ApiPropertyOptional({
    example: 40.5,
    nullable: true,
    description:
      'VES per 1 USD, snapshotted once from the admin-maintained rate at checkout time (AD-3/AD-4) — never recomputed later. Null for a stripe checkout.',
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
    description: 'Null for a stripe checkout.',
  })
  totalVes: number | null;

  @ApiProperty({ type: [CheckoutOrderLineResponseDto] })
  lines: CheckoutOrderLineResponseDto[];

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Story 23.3 (AD-115): union discriminated by `method`, built from the order snapshot. Present for the manual rails (pago_movil, binance_pay, binance_onchain); null for stripe.',
    oneOf: [
      { $ref: getSchemaPath(PagoMovilInstructionsDto) },
      { $ref: getSchemaPath(BinancePayInstructionsDto) },
      { $ref: getSchemaPath(BinanceOnchainInstructionsDto) },
    ],
    discriminator: {
      propertyName: 'method',
      mapping: {
        pago_movil: getSchemaPath(PagoMovilInstructionsDto),
        binance_pay: getSchemaPath(BinancePayInstructionsDto),
        binance_onchain: getSchemaPath(BinanceOnchainInstructionsDto),
      },
    },
    examples: [
      {
        method: 'binance_onchain',
        asset: 'USDT',
        network: 'TRC20',
        address: 'T...',
        memo: null,
        amountUsd: '179.98',
        instructions: null,
        networkWarning:
          'Envía únicamente USDT por la red TRC20. Enviar otro activo o usar otra red puede causar la pérdida permanente de tus fondos.',
      },
    ],
  })
  paymentInstructions: PaymentInstructionsDto | null;

  @ApiPropertyOptional({
    type: StripeCheckoutSessionDto,
    nullable: true,
    description:
      'Present only for paymentRail=stripe (Story 14.4); null for pago_movil. Exactly one of paymentInstructions/stripe is non-null.',
  })
  stripe: StripeCheckoutSessionDto | null;

  @ApiProperty({
    description:
      'One-time opaque order access token (AD-17). Returned ONLY here — only its hash is persisted server-side. Required for any later buyer action on this Order (Proof of Payment upload, status lookup).',
    example: 'b6f1e2...9a3c (64 hex chars)',
  })
  orderAccessToken: string;
}
