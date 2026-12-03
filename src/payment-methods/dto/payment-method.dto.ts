import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import type {
  PaymentMethodRecord,
  PaymentWalletRecord,
} from '../payment-methods.service.js';
import { slugOf, type PaymentMethodSlug } from '../payment-method-slug.js';

export class PaymentWalletDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'USDT' }) asset!: string;
  @ApiProperty({ example: 'TRC20' }) network!: string;
  @ApiProperty() address!: string;
  @ApiProperty({ nullable: true, type: String }) memo!: string | null;
  @ApiProperty() active!: boolean;
  @ApiProperty() position!: number;
}

export class PaymentMethodAdminDto {
  @ApiProperty({ enum: ['pago-movil', 'binance-pay', 'binance-onchain'] })
  method!: PaymentMethodSlug;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() isAvailable!: boolean;
  @ApiProperty({ type: [String], example: ['phone'] }) missing!: string[];
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  data!: Record<string, string>;
  @ApiPropertyOptional({ type: [PaymentWalletDto] })
  wallets?: PaymentWalletDto[];
  @ApiProperty() version!: number;
  @ApiProperty() updatedAt!: Date;
}

export class PaymentMethodListDto {
  @ApiProperty({ type: [PaymentMethodAdminDto] })
  data!: PaymentMethodAdminDto[];
}

export class PaymentWalletInputDto {
  @ApiPropertyOptional({ description: 'Existing wallet id (optional).' })
  id?: string;
  @ApiProperty({ example: 'USDT' }) asset!: string;
  @ApiProperty({ example: 'TRC20' }) network!: string;
  @ApiProperty() address!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) memo?: string | null;
  @ApiProperty() active!: boolean;
}

export class SavePaymentMethodDto {
  @ApiProperty({
    description: 'Version read before editing (optimistic lock).',
  })
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  baseVersion!: number;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Fields of the method (AD-113); unknown keys are invalid.',
  })
  @IsObject()
  data!: Record<string, unknown>;

  @ApiPropertyOptional({
    type: [PaymentWalletInputDto],
    description:
      'Only binance-onchain (full replacement of the wallet set; any other method => 400).',
  })
  @IsOptional()
  @IsArray()
  wallets?: unknown[];
}

export class PaymentQrResponseDto {
  @ApiProperty({
    example:
      '/uploads/public/payment-methods/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png',
  })
  url!: string;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
  @ApiProperty() bytes!: number;
}

const walletDto = (w: PaymentWalletRecord): PaymentWalletDto => ({
  id: w.id,
  asset: w.asset,
  network: w.network,
  address: w.address,
  memo: w.memo,
  active: w.active,
  position: w.position,
});

export function toAdminDto(r: PaymentMethodRecord): PaymentMethodAdminDto {
  return {
    method: slugOf(r.method),
    enabled: r.enabled,
    isAvailable: r.isAvailable,
    missing: r.missing,
    data: r.data,
    ...(r.wallets ? { wallets: r.wallets.map(walletDto) } : {}),
    version: r.version,
    updatedAt: r.updatedAt,
  };
}

/** Admin view of the card rail (Stripe) switch. */
export class StripeSwitchAdminDto {
  @ApiProperty({ enum: ['stripe'] }) method!: 'stripe';
  @ApiProperty({ description: 'Admin switch (Card_Payment_Settings).' })
  enabled!: boolean;
  @ApiProperty({
    description:
      'False when the server runs with STRIPE_ENABLED=false: the rail stays hidden whatever `enabled` says.',
  })
  configured!: boolean;
  @ApiProperty({ description: '`enabled && configured`: offered in checkout.' })
  isAvailable!: boolean;
  @ApiProperty() version!: number;
  @ApiProperty({ nullable: true, type: Date }) updatedAt!: Date | null;
}

export class SaveStripeSwitchDto {
  @ApiProperty({
    description: 'Version read before editing (optimistic lock).',
  })
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  baseVersion!: number;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;
}
