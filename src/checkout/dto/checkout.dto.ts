import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsUUID,
  Min,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { isNewShippingFormat } from '../checkout-shipping.js';
import { BUYER_ID_TYPES } from '../buyer-id.js';

/**
 * Legal `paymentRail` values: `pago_movil` (stock-hold then
 * pending_verification) and `stripe` (stock-hold then payment_processing
 * plus a Stripe Checkout Session) — see `CheckoutService`. Any other
 * value is a 400 (the third-party rail retired in Story 14.6, AD-49).
 *
 * Deliberately lowercase-snake wire values (`pago_movil`, `stripe`), NOT
 * the internal Prisma `PaymentRail` enum's UPPER_SNAKE keys.
 * `CheckoutService` maps it onto the Prisma enum when persisting.
 */
export enum CheckoutPaymentRail {
  PAGO_MOVIL = 'pago_movil',
  /** Story 14.4 (AD-46): Stripe Checkout Session. */
  STRIPE = 'stripe',
  /** Story 23.3 (AD-115): manual Binance rails. */
  BINANCE_PAY = 'binance_pay',
  BINANCE_ONCHAIN = 'binance_onchain',
}

/**
 * Same reasoning as `CheckoutPaymentRail` above — lowercase wire values
 * matching the story's Acceptance Criteria text (`delivery`/`pickup`),
 * mapped onto the Prisma `FulfillmentType` enum (`DELIVERY`/`PICKUP`) by
 * `CheckoutService`.
 */
export enum CheckoutFulfillmentType {
  DELIVERY = 'delivery',
  PICKUP = 'pickup',
}

/** Story 17.4 (AD-74): any new-format shipping field (or a saved address) present. */
export function isNewFormat(o: CheckoutDto): boolean {
  return isNewShippingFormat(o);
}

const isNotPickup = (o: CheckoutDto): boolean =>
  o.fulfillmentType !== CheckoutFulfillmentType.PICKUP;

/** Legacy flat address fields: only for delivery in the old flat format. */
const requiresLegacyAddress = (o: CheckoutDto): boolean =>
  isNotPickup(o) && !isNewFormat(o);

/**
 * Recipient name/phone are required in the flat format; with the new format
 * they are validated by the shipping rules (400 SHIPPING_INVALID) or come
 * from the saved address.
 */
const requiresFlatRecipient = (o: CheckoutDto): boolean =>
  isNotPickup(o) && !o.customerAddressId && !isNewFormat(o);

/**
 * Story 20.4 (FR-127): the buyer's fiscal ID, the one that goes on the invoice. Only the shape
 * is checked here; the rules per type (V/E 6-9 digits, J/G RIF with check digit, P 6-12) live
 * in `buyer-id.ts` and answer 400 BUYER_ID_INVALID with `details.field` / `details.reason`.
 */
export class BuyerIdDto {
  @ApiProperty({ enum: BUYER_ID_TYPES, example: 'V' })
  @IsIn(BUYER_ID_TYPES)
  type: (typeof BUYER_ID_TYPES)[number];

  @ApiProperty({
    example: '12345678',
    description:
      'Number only, without the type letter. Dots, spaces and dashes are ignored. V/E: 6-9 digits. J/G: RIF of 9 digits (8 + check digit). P: 6-12 letters/digits.',
    maxLength: 30,
  })
  @IsString()
  @MaxLength(30)
  number: string;
}

/**
 * Story 4.1 (FR-12, FR-13, AD-8): body of `POST /api/v1/checkout`.
 *
 * Conditional validation via `@ValidateIf` implements this story's own
 * Acceptance Criterion — "missing recipientName, or missing both an
 * address and an explicit pickup selection -> reject" — entirely at the
 * DTO layer, the same "malformed/invalid input never reaches the Service"
 * pattern (NFR-3) every earlier story's DTOs already use:
 *
 * - `fulfillmentType` is `@IsEnum` and required (not `@IsOptional`), so
 *   omitting it entirely — no explicit pickup or delivery selection — is
 *   already a stable 400 before any other field on this DTO is even
 *   considered.
 * - `addressLine1`/`city`/`state` are `@ValidateIf(fulfillmentType ===
 *   delivery)` — required (and validated as non-empty strings) only when
 *   `fulfillmentType = delivery`; entirely skipped (no error, no value
 *   expected) when `fulfillmentType = pickup`.
 * - `country` is deliberately NOT a field here at all. AD-8 constrains MVP
 *   delivery to Venezuela only — there is exactly one legal value — so
 *   `CheckoutService` hardcodes `country = "Venezuela"` server-side for
 *   delivery orders instead of trusting/validating buyer input for a field
 *   with a single possible answer. This also means a delivery checkout can
 *   never end up with a missing/misspelled country.
 * - `addressLine2` is the one always-optional address field (an
 *   apartment/suite line), even under `fulfillmentType = delivery`.
 */
export class CheckoutDto {
  @ApiProperty({
    enum: CheckoutPaymentRail,
    example: CheckoutPaymentRail.PAGO_MOVIL,
    description:
      'Payment rail for this checkout. "binance_pay" / "binance_onchain" (Story 23.3) are manual rails like pago_movil (pending_verification, 24 h hold) but without FX/VES total; "binance_onchain" also needs paymentAsset+paymentNetwork. "pago_movil" (Story 4.1) creates a stock hold and enters pending_verification. "stripe" (Story 14.4/14.5b) reserves stock, enters payment_processing, and the response includes stripe.url (Stripe-hosted payment page) to redirect the buyer to; the amount is always computed server-side.',
  })
  @IsEnum(CheckoutPaymentRail)
  paymentRail: CheckoutPaymentRail;

  @ApiPropertyOptional({
    example: 'USDT',
    description:
      'Story 23.3: asset of the chosen wallet. REQUIRED with paymentRail=binance_onchain (400 PAYMENT_WALLET_REQUIRED), forbidden with any other rail (400 PAYMENT_WALLET_NOT_ALLOWED). Must be one of the pairs from GET /checkout/payment-methods (else 422 PAYMENT_WALLET_UNAVAILABLE).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  paymentAsset?: string;

  @ApiPropertyOptional({
    example: 'TRC20',
    description:
      'Story 23.3: network of the chosen wallet; same rules as paymentAsset.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(12)
  paymentNetwork?: string;

  @ApiPropertyOptional({
    enum: CheckoutFulfillmentType,
    default: CheckoutFulfillmentType.DELIVERY,
    description:
      'Defaults to "delivery". "pickup" is RETIRED (Story 17.4): it is still accepted by the validator but answers 400 PICKUP_NOT_SUPPORTED.',
  })
  @IsOptional()
  @IsEnum(CheckoutFulfillmentType)
  fulfillmentType?: CheckoutFulfillmentType;

  @ApiPropertyOptional({
    example: 'Maria Perez',
    description:
      'Full name of the person receiving the order. Ignored when customerAddressId is sent.',
    maxLength: 200,
  })
  @ValidateIf(requiresFlatRecipient)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  recipientName: string;

  @ApiPropertyOptional({
    example: '+58 412-1234567',
    description:
      'Contact phone number for the recipient. Ignored when customerAddressId is sent.',
    maxLength: 30,
  })
  @ValidateIf(requiresFlatRecipient)
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  recipientPhone: string;

  @ApiPropertyOptional({
    example: 'Av. Francisco de Miranda, Torre A, Piso 4',
    description:
      'Required when fulfillmentType = delivery; not accepted/validated otherwise.',
    maxLength: 200,
  })
  @ValidateIf(requiresLegacyAddress)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  addressLine1?: string;

  @ApiPropertyOptional({
    example: 'Apto 4B',
    description:
      'Optional second address line (apartment/suite/etc). Always optional, even under delivery.',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string;

  @ApiPropertyOptional({
    example: 'Caracas',
    description:
      'Required when fulfillmentType = delivery; not accepted/validated otherwise.',
    maxLength: 100,
  })
  @ValidateIf(requiresLegacyAddress)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({
    example: 'Distrito Capital',
    description:
      'Venezuela state/estado. Required when fulfillmentType = delivery; not accepted/validated otherwise.',
    maxLength: 100,
  })
  @ValidateIf(requiresLegacyAddress)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  state?: string;

  @ApiPropertyOptional({
    description:
      'Saved address of the logged-in customer (Story 17.4). Prevails over every explicit shipping field. Requires a session.',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  customerAddressId?: string;

  @ApiPropertyOptional({
    description:
      'Recipient national ID, e.g. V-12345678. Accepted in the legacy flat format too (alone it does not switch the body to the agency format). It is encrypted server-side and only ever returned masked. A cedula written inside recipientName (e.g. "Ana (V-12345678)") is moved here automatically; this field wins when both are sent. A masked value (V-****5678) is rejected.',
    maxLength: 30,
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  recipientIdDoc?: string;

  @ApiPropertyOptional({
    enum: ['agency_office', 'home_delivery'],
    description: 'Delivery mode (new shipping format).',
  })
  @IsOptional()
  @IsIn(['agency_office', 'home_delivery'])
  deliveryMode?: 'agency_office' | 'home_delivery';

  @ApiPropertyOptional({
    description: 'Shipping agency id (new shipping format).',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  shippingAgencyId?: string;

  @ApiPropertyOptional({ description: 'Agency branch name.', maxLength: 150 })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  agencyBranchName?: string;

  @ApiPropertyOptional({ description: 'Agency branch code.', maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  agencyBranchCode?: string;

  @ApiPropertyOptional({
    description:
      'Municipality; also stored as the order city (new shipping format).',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  municipality?: string;

  @ApiPropertyOptional({ description: 'Parish.', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  parish?: string;

  @ApiPropertyOptional({
    description: 'Delivery reference point.',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  referencePoint?: string;

  @ApiPropertyOptional({
    example: 3,
    description:
      'Story 19.4 (FR-114): version of `terminos` in force that the buyer accepts. Optional only at DTO level: when the document has a version in force, a missing value is 400 CONSENT_REQUIRED and a different one 409 CONSENT_VERSION_STALE. Applies to guests and accounts, to both rails and to the flat legacy format.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  acceptedTermsVersion?: number;

  @ApiPropertyOptional({
    example: 2,
    description:
      'Story 19.4: version of `envios` in force that the buyer accepts.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  acceptedShippingVersion?: number;

  @ApiPropertyOptional({
    example: 2,
    description:
      'Story 19.4: version of `devoluciones` in force that the buyer accepts.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  acceptedReturnsVersion?: number;
  @ApiPropertyOptional({
    type: BuyerIdDto,
    description:
      'Story 20.4 (FR-127): fiscal ID of the buyer (goes on the invoice). Mandatory when the server runs with CHECKOUT_REQUIRE_BUYER_ID=true (400 BUYER_ID_REQUIRED if neither this nor buyerSameAsRecipient is sent); always validated when sent (400 BUYER_ID_INVALID). Guests and accounts, both rails. Stored encrypted; only ever returned masked. J/G also need buyerLegalName.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => BuyerIdDto)
  buyerId?: BuyerIdDto;

  @ApiPropertyOptional({
    description:
      'Story 20.4: true = the buyer is the recipient (copies the recipient cedula). Only valid in the agency/saved-address format with a V/E recipient cedula; in the legacy flat format it is 400 BUYER_ID_REQUIRED. Sending it together with buyerId is 400 BUYER_ID_INVALID.',
  })
  @IsOptional()
  @IsBoolean()
  buyerSameAsRecipient?: boolean;

  @ApiPropertyOptional({
    description:
      'Story 20.4: legal name for the invoice. Required when buyerId.type is J or G; ignored otherwise. It must NOT contain a cedula/RIF (e.g. `Emp V-87654321 C.A.`, or the company own RIF): that is 400 BUYER_ID_INVALID, field buyerLegalName, reason CONTAINS_ID_DOC (rejected, not cut: the invoice would carry a different name).',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  buyerLegalName?: string;

  @ApiPropertyOptional({
    nullable: true,
    format: 'uuid',
    description:
      'Story 20.4 (race guard): the customer id the storefront believes it is acting as (from GET /auth/me). If the session of this request belongs to another account (or to none), the checkout is rejected with 409 CHECKOUT_ACCOUNT_MISMATCH and nothing is created. null = "I am a guest". Omitted = no check.',
  })
  @IsOptional()
  @IsUUID()
  expectedCustomerId?: string | null;
}
