import {
  PaymentMethodsCache,
  PAYMENT_METHODS_CACHE_TTL_MS,
} from './payment-methods-cache.js';

describe('PaymentMethodsCache (Story 23.3)', () => {
  it('returns the value until the TTL, then expires', () => {
    const c = new PaymentMethodsCache();
    c.set([1], 1000);
    expect(c.get(1000 + PAYMENT_METHODS_CACHE_TTL_MS)).toEqual([1]);
    expect(c.get(1001 + PAYMENT_METHODS_CACHE_TTL_MS)).toBeUndefined();
  });

  it('clear() drops the entry immediately', () => {
    const c = new PaymentMethodsCache();
    c.set([1]);
    c.clear();
    expect(c.get()).toBeUndefined();
  });

  it('a read that started before clear() cannot re-populate stale data', () => {
    const c = new PaymentMethodsCache();
    const gen = c.generation;
    c.clear(); // a config commit lands while the read is in flight
    c.set(['stale'], Date.now(), gen);
    expect(c.get()).toBeUndefined();
    c.set(['fresh'], Date.now(), c.generation);
    expect(c.get()).toEqual(['fresh']);
  });
});
