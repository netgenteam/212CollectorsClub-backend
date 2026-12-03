import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  Param,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdminAuthGuard } from '../common/admin-auth.guard.js';
import type { RequestWithAdminUser } from '../common/admin-auth.guard.js';
import {
  PaymentMethodAdminDto,
  PaymentMethodListDto,
  SavePaymentMethodDto,
  SaveStripeSwitchDto,
  StripeSwitchAdminDto,
  toAdminDto,
} from './dto/payment-method.dto.js';
import { STRIPE_CLIENT } from '../payments-stripe/stripe-client.interface.js';
import type { StripeClient } from '../payments-stripe/stripe-client.interface.js';
import type { StripeSwitchRecord } from './payment-methods.service.js';
import { keyFromSlug, PAYMENT_METHOD_SLUGS } from './payment-method-slug.js';
import {
  PaymentMethodsService,
  type PaymentWalletInput,
} from './payment-methods.service.js';

const E401 = {
  status: HttpStatus.UNAUTHORIZED,
  description: 'INVALID_ADMIN_TOKEN',
} as const;
const E404 = {
  status: HttpStatus.NOT_FOUND,
  description: 'errorCode PAYMENT_METHOD_NOT_FOUND',
} as const;
const METHOD_PARAM = {
  name: 'method',
  enum: [...PAYMENT_METHOD_SLUGS],
} as const;

/** Story 23.2 (AD-114, FR-162/163/169): admin API of the manual payment methods. */
@ApiTags('admin-payment-methods')
@ApiBearerAuth('admin-jwt')
@UseGuards(AdminAuthGuard)
@Controller('admin/payment-methods')
export class PaymentMethodsAdminController {
  constructor(
    private readonly methods: PaymentMethodsService,
    @Inject(STRIPE_CLIENT) private readonly stripeClient: StripeClient,
  ) {}

  private stripeDto(r: StripeSwitchRecord): StripeSwitchAdminDto {
    const configured = this.stripeClient.disabled !== true;
    return {
      method: 'stripe',
      enabled: r.enabled,
      configured,
      isAvailable: r.enabled && configured,
      version: r.version,
      updatedAt: r.updatedAt,
    };
  }

  @Get()
  @ApiOperation({
    summary:
      'The three payment methods (pago-movil, binance-pay, binance-onchain)',
    description:
      'Fixed order. On-chain wallets include inactive ones (admin only).',
  })
  @ApiOkResponse({ type: PaymentMethodListDto })
  @ApiResponse(E401)
  async list(): Promise<PaymentMethodListDto> {
    return { data: (await this.methods.getAll()).map(toAdminDto) };
  }

  // Declared BEFORE `:method` so `stripe` is not taken as a manual method slug.
  @Get('stripe')
  @ApiOperation({
    summary: 'Card rail (Stripe) switch',
    description:
      'Whether card payments (Stripe) are offered in checkout. Effective only when the server also runs with STRIPE_ENABLED (`configured`).',
  })
  @ApiOkResponse({ type: StripeSwitchAdminDto })
  @ApiResponse(E401)
  async getStripe(): Promise<StripeSwitchAdminDto> {
    return this.stripeDto(await this.methods.getStripeSwitch());
  }

  @Put('stripe')
  @ApiOperation({
    summary: 'Turn the card rail (Stripe) on/off in checkout',
    description:
      'Optimistic `baseVersion`. Same value => 200 without writing. Emits PAYMENT_METHOD_ENABLED/DISABLED (entityId STRIPE).',
  })
  @ApiOkResponse({ type: StripeSwitchAdminDto })
  @ApiResponse(E401)
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'errorCode PAYMENT_METHOD_VERSION_CONFLICT (details.currentVersion) | PAYMENT_METHOD_BUSY.',
  })
  async saveStripe(
    @Body() dto: SaveStripeSwitchDto,
    @Req() req: RequestWithAdminUser,
  ): Promise<StripeSwitchAdminDto> {
    return this.stripeDto(
      await this.methods.saveStripeSwitch(
        { enabled: dto.enabled, baseVersion: dto.baseVersion },
        req.user.id,
      ),
    );
  }

  @Get(':method')
  @ApiOperation({ summary: 'One payment method' })
  @ApiParam(METHOD_PARAM)
  @ApiOkResponse({ type: PaymentMethodAdminDto })
  @ApiResponse(E401)
  @ApiResponse(E404)
  async get(@Param('method') method: string): Promise<PaymentMethodAdminDto> {
    return toAdminDto(await this.methods.get(keyFromSlug(method)));
  }

  @Put(':method')
  @ApiOperation({
    summary: 'Replace the configuration of a payment method',
    description:
      'Full replacement with optimistic `baseVersion`. `wallets` only for binance-onchain (else 400). An identical PUT answers 200 without writing (no version bump, no audit event). Emits PAYMENT_METHOD_ENABLED/DISABLED/CONFIG_UPDATED (field names and counters only).',
  })
  @ApiParam(METHOD_PARAM)
  @ApiOkResponse({ type: PaymentMethodAdminDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Standard validation error (incl. `wallets` on a non on-chain method).',
  })
  @ApiResponse(E401)
  @ApiResponse(E404)
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'errorCode PAYMENT_METHOD_VERSION_CONFLICT (details.currentVersion) | PAYMENT_METHOD_BUSY.',
  })
  @ApiResponse({
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'errorCode PAYMENT_METHOD_INCOMPLETE (details.missing) | PAYMENT_METHOD_DATA_INVALID (details.fields) | PAYMENT_WALLET_INVALID (details.index) | PAYMENT_WALLET_DUPLICATE | PAYMENT_WALLETS_LIMIT.',
  })
  async save(
    @Param('method') method: string,
    @Body() dto: SavePaymentMethodDto,
    @Req() req: RequestWithAdminUser,
  ): Promise<PaymentMethodAdminDto> {
    const key = keyFromSlug(method);
    if (dto.wallets !== undefined && key !== 'BINANCE_ONCHAIN')
      throw new BadRequestException(
        '`wallets` is only allowed for binance-onchain.',
      );
    const { record } = await this.methods.save(
      key,
      {
        baseVersion: dto.baseVersion,
        enabled: dto.enabled,
        data: dto.data,
        wallets: dto.wallets as PaymentWalletInput[] | undefined,
      },
      req.user.id,
    );
    return toAdminDto(record);
  }
}
