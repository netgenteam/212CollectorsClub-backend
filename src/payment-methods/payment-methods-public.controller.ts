import { Controller, Get, Header, Inject } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { STRIPE_CLIENT } from '../payments-stripe/stripe-client.interface.js';
import type { StripeClient } from '../payments-stripe/stripe-client.interface.js';
import {
  PaymentMethodsService,
  type PublicPaymentMethod,
} from './payment-methods.service.js';

export class PublicPaymentMethodOptionDto {
  @ApiProperty({ example: 'USDT' })
  asset: string;
  @ApiProperty({ example: 'TRC20' })
  network: string;
  @ApiProperty({ example: 'USDT (TRC20)' })
  label: string;
}

export class PublicPaymentMethodDto {
  @ApiProperty({
    enum: ['pago_movil', 'binance_pay', 'binance_onchain', 'stripe'],
    example: 'binance_onchain',
  })
  code: string;
  @ApiProperty({ example: 'Binance (blockchain)' })
  label: string;
  @ApiPropertyOptional({
    type: [PublicPaymentMethodOptionDto],
    description: 'Only binance_onchain: the active (asset, network) pairs.',
  })
  options?: PublicPaymentMethodOptionDto[];
}

export class PublicPaymentMethodsResponseDto {
  @ApiProperty({ type: [PublicPaymentMethodDto] })
  data: PublicPaymentMethodDto[];
}

/** Story 23.3 (AD-115, A128): public list of the methods a buyer can use right now. */
@ApiTags('checkout')
@ApiExtraModels(PublicPaymentMethodOptionDto)
@Controller('checkout')
export class PaymentMethodsPublicController {
  constructor(
    private readonly methods: PaymentMethodsService,
    @Inject(STRIPE_CLIENT) private readonly stripeClient: StripeClient,
  ) {}

  @Get('payment-methods')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Payment methods available for checkout',
    description:
      'No authentication. Only methods that are enabled AND complete are listed, in the fixed order pago_movil, binance_pay, binance_onchain, stripe (stripe only when STRIPE_ENABLED and the admin switch in «Métodos de pago» is on). `options` (binance_onchain only) lists the active (asset, network) pairs by position. Never contains IDs, addresses, Pay IDs, phones or inactive wallets. Answers `{data: []}` when nothing is configured. The manual part is cached in memory for 30 s and invalidated on every configuration change; the response is `Cache-Control: no-store`.',
  })
  @ApiOkResponse({
    type: PublicPaymentMethodsResponseDto,
    schema: {
      example: {
        data: [
          { code: 'pago_movil', label: 'Pago Móvil' },
          {
            code: 'binance_onchain',
            label: 'Binance (blockchain)',
            options: [
              { asset: 'USDT', network: 'TRC20', label: 'USDT (TRC20)' },
            ],
          },
          { code: 'stripe', label: 'Tarjeta (Stripe)' },
        ],
      },
    },
  })
  async list(): Promise<PublicPaymentMethodsResponseDto> {
    const data: PublicPaymentMethod[] = [
      ...(await this.methods.listPublicManual()),
    ];
    if (
      this.stripeClient.disabled !== true &&
      (await this.methods.getStripeSwitch()).enabled
    )
      data.push({ code: 'stripe', label: 'Tarjeta (Stripe)' });
    return { data };
  }
}
