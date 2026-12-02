import { REQUIRED_FIELDS } from './payment-method-data.js';
import type { ManualPaymentMethodKey } from './payment-catalog.js';

/**
 * Story 23.1 (AD-113, FR-163): pure availability rule. `isAvailable = enabled AND missing = []`;
 * `missing` names the fields that stop the method from being offered (informative even when disabled).
 */
export interface AvailabilityConfig {
  enabled: boolean;
  data: unknown;
}
export interface AvailabilityWallet {
  active: boolean;
}
export interface Availability {
  isAvailable: boolean;
  missing: string[];
}

const present = (data: unknown, k: string): boolean => {
  if (data === null || typeof data !== 'object') return false;
  const v = (data as Record<string, unknown>)[k];
  return typeof v === 'string' && v.trim() !== '';
};

export function evaluateAvailability(
  method: ManualPaymentMethodKey,
  config: AvailabilityConfig,
  wallets: readonly AvailabilityWallet[],
): Availability {
  const missing = REQUIRED_FIELDS[method].filter(
    (f) => !present(config.data, f),
  );
  if (method === 'BINANCE_ONCHAIN' && !wallets.some((w) => w.active))
    missing.push('wallets');
  return { isAvailable: config.enabled && missing.length === 0, missing };
}
