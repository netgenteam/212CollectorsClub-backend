import { Injectable } from '@nestjs/common';

export const PAYMENT_METHODS_CACHE_TTL_MS = 30_000;

/**
 * Story 23.2 (AD-114/115): in-memory cache of the PUBLIC payment-methods list (consumed by 23.3).
 * One instance; `PaymentMethodsService.save` calls `clear()` after every effective commit.
 */
@Injectable()
export class PaymentMethodsCache {
  private entry: { value: unknown; at: number } | undefined;

  get<T>(now = Date.now()): T | undefined {
    if (!this.entry) return undefined;
    if (now - this.entry.at > PAYMENT_METHODS_CACHE_TTL_MS) {
      this.entry = undefined;
      return undefined;
    }
    return this.entry.value as T;
  }

  set(value: unknown, now = Date.now()): void {
    this.entry = { value, at: now };
  }

  clear(): void {
    this.entry = undefined;
  }
}
