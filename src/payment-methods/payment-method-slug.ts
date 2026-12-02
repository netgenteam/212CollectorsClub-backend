import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-exception.js';
import type { ManualPaymentMethodKey } from './payment-catalog.js';

export const PAYMENT_METHOD_SLUGS = [
  'pago-movil',
  'binance-pay',
  'binance-onchain',
] as const;
export type PaymentMethodSlug = (typeof PAYMENT_METHOD_SLUGS)[number];

const SLUG_TO_KEY: Readonly<Record<PaymentMethodSlug, ManualPaymentMethodKey>> =
  {
    'pago-movil': 'PAGO_MOVIL',
    'binance-pay': 'BINANCE_PAY',
    'binance-onchain': 'BINANCE_ONCHAIN',
  };

export const slugOf = (key: ManualPaymentMethodKey): PaymentMethodSlug =>
  PAYMENT_METHOD_SLUGS[
    (['PAGO_MOVIL', 'BINANCE_PAY', 'BINANCE_ONCHAIN'] as const).indexOf(key)
  ];

/** `:method` route param => enum key; anything else (including prototype keys) => 404. */
export function keyFromSlug(slug: string): ManualPaymentMethodKey {
  if (!Object.prototype.hasOwnProperty.call(SLUG_TO_KEY, slug))
    throw new ApiException(
      HttpStatus.NOT_FOUND,
      'PAYMENT_METHOD_NOT_FOUND',
      `Payment method ${slug.slice(0, 40)} not found.`,
    );
  return SLUG_TO_KEY[slug as PaymentMethodSlug];
}
