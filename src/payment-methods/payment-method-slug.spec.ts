import { describe, expect, it } from 'vitest';
import { keyFromSlug, slugOf } from './payment-method-slug.js';
import { PaymentMethodsCache } from './payment-methods-cache.js';
import { toAdminDto } from './dto/payment-method.dto.js';

describe('payment method slugs', () => {
  it('maps the three slugs both ways', () => {
    expect(keyFromSlug('pago-movil')).toBe('PAGO_MOVIL');
    expect(keyFromSlug('binance-pay')).toBe('BINANCE_PAY');
    expect(keyFromSlug('binance-onchain')).toBe('BINANCE_ONCHAIN');
    expect(slugOf('BINANCE_ONCHAIN')).toBe('binance-onchain');
  });
  it('anything else is 404 PAYMENT_METHOD_NOT_FOUND', () => {
    for (const s of ['PAGO_MOVIL', 'stripe', '', '__proto__', 'constructor'])
      expect(() => keyFromSlug(s)).toThrow(
        expect.objectContaining({ status: 404 }) as Error,
      );
  });
});

describe('toAdminDto', () => {
  const base = {
    enabled: false,
    isAvailable: false,
    missing: ['phone'],
    data: {},
    version: 1,
    updatedAt: new Date(0),
  };
  it('omits wallets unless on-chain', () => {
    const a = toAdminDto({ ...base, method: 'PAGO_MOVIL', wallets: undefined });
    expect('wallets' in a).toBe(false);
    expect(a.method).toBe('pago-movil');
    const b = toAdminDto({ ...base, method: 'BINANCE_ONCHAIN', wallets: [] });
    expect(b.wallets).toEqual([]);
  });
});

describe('PaymentMethodsCache', () => {
  it('get/set/clear and 30 s TTL', () => {
    const c = new PaymentMethodsCache();
    expect(c.get()).toBeUndefined();
    c.set([1], 1000);
    expect(c.get(1000 + 30_000)).toEqual([1]);
    expect(c.get(1000 + 30_001)).toBeUndefined();
    c.set([2], 5);
    c.clear();
    expect(c.get(5)).toBeUndefined();
  });
});
