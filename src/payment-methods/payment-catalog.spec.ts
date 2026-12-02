import { describe, expect, it } from 'vitest';
import {
  isSupportedPair,
  validateAddress,
  validateReference,
} from './payment-catalog.js';

const hex = (n: number, c = 'a') => c.repeat(n);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (n: number) => B58.repeat(2).slice(0, n);

describe('isSupportedPair', () => {
  it.each([
    ['USDT', 'TRC20'],
    ['USDT', 'OPTIMISM'],
    ['USDC', 'SOL'],
    ['FDUSD', 'BEP20'],
    ['FDUSD', 'ERC20'],
  ])('accepts %s/%s', (a, n) => expect(isSupportedPair(a, n)).toBe(true));
  it.each([
    ['USDT', 'BTC'],
    ['FDUSD', 'TRC20'],
    ['USDC', 'TRC20'],
    ['BTC', 'ERC20'],
    ['constructor', 'ERC20'],
    ['USDT', ''],
  ])('rejects %s/%s', (a, n) => expect(isSupportedPair(a, n)).toBe(false));
});

describe('validateAddress', () => {
  it('EVM: 40 hex ok (mixed case), 39/41/no 0x invalid', () => {
    expect(validateAddress('ERC20', `0x${hex(40)}`)).toBe(true);
    expect(validateAddress('BEP20', `0x${'aB'.repeat(20)}`)).toBe(true);
    expect(validateAddress('POLYGON', `0x${hex(39)}`)).toBe(false);
    expect(validateAddress('ARBITRUM', `0x${hex(41)}`)).toBe(false);
    expect(validateAddress('OPTIMISM', hex(40))).toBe(false);
    expect(validateAddress('ERC20', `0x${hex(39)}g`)).toBe(false);
  });
  it('TRC20: T + 33 base58 (no 0OIl), 34 chars', () => {
    expect(validateAddress('TRC20', `T${b58(33)}`)).toBe(true);
    expect(validateAddress('TRC20', `A${b58(33)}`)).toBe(false);
    expect(validateAddress('TRC20', `T${b58(32)}`)).toBe(false);
    expect(validateAddress('TRC20', `T${b58(34)}`)).toBe(false);
    for (const ch of '0OIl')
      expect(validateAddress('TRC20', `T${b58(32)}${ch}`)).toBe(false);
  });
  it('SOL: 31 invalid, 32 and 44 valid, 45 invalid', () => {
    expect(validateAddress('SOL', b58(31))).toBe(false);
    expect(validateAddress('SOL', b58(32))).toBe(true);
    expect(validateAddress('SOL', b58(44))).toBe(true);
    expect(validateAddress('SOL', b58(45))).toBe(false);
    expect(validateAddress('SOL', `${b58(31)}0`)).toBe(false);
  });
  it('unknown network or non-string is invalid', () => {
    expect(validateAddress('BTC', `0x${hex(40)}`)).toBe(false);
    expect(validateAddress('ERC20', undefined as unknown as string)).toBe(
      false,
    );
  });
});

describe('validateReference', () => {
  it('EVM: 0x + 64 hex; same key for different case', () => {
    const lo = validateReference('BINANCE_ONCHAIN', 'ERC20', `0x${hex(64)}`);
    const up = validateReference(
      'BINANCE_ONCHAIN',
      'ERC20',
      ` 0x${hex(64, 'A')} `,
    );
    expect(lo).toEqual({ ok: true, key: `BINANCE_ONCHAIN:ERC20:0x${hex(64)}` });
    expect(up).toEqual(lo);
    expect(validateReference('BINANCE_ONCHAIN', 'BEP20', hex(64)).ok).toBe(
      false,
    );
    expect(
      validateReference('BINANCE_ONCHAIN', 'BEP20', `0x${hex(63)}`).ok,
    ).toBe(false);
    expect(
      validateReference('BINANCE_ONCHAIN', 'BEP20', `0x${hex(65)}`).ok,
    ).toBe(false);
  });
  it('TRON: 64 hex without 0x, lowercased', () => {
    expect(validateReference('BINANCE_ONCHAIN', 'TRC20', hex(64, 'F'))).toEqual(
      {
        ok: true,
        key: `BINANCE_ONCHAIN:TRC20:${hex(64, 'f')}`,
      },
    );
    expect(
      validateReference('BINANCE_ONCHAIN', 'TRC20', `0x${hex(64)}`).ok,
    ).toBe(false);
    expect(validateReference('BINANCE_ONCHAIN', 'TRC20', hex(63)).ok).toBe(
      false,
    );
  });
  it('SOL: 64..90 base58, exact case', () => {
    expect(validateReference('BINANCE_ONCHAIN', 'SOL', b58(63)).ok).toBe(false);
    expect(validateReference('BINANCE_ONCHAIN', 'SOL', b58(64)).ok).toBe(true);
    const r = validateReference('BINANCE_ONCHAIN', 'SOL', b58(90));
    expect(r).toEqual({ ok: true, key: `BINANCE_ONCHAIN:SOL:${b58(90)}` });
    if (r.ok) expect(r.key.length).toBeLessThanOrEqual(110);
    expect(validateReference('BINANCE_ONCHAIN', 'SOL', b58(91)).ok).toBe(false);
    expect(validateReference('BINANCE_ONCHAIN', 'SOL', `${b58(63)}0`).ok).toBe(
      false,
    );
  });
  it('on-chain needs a known network', () => {
    expect(validateReference('BINANCE_ONCHAIN', null, hex(64)).ok).toBe(false);
    expect(validateReference('BINANCE_ONCHAIN', 'BTC', hex(64)).ok).toBe(false);
  });
  it('Binance Pay: 8..64 alphanumeric, uppercased key', () => {
    expect(validateReference('BINANCE_PAY', null, 'abcd1234')).toEqual({
      ok: true,
      key: 'BINANCE_PAY:ABCD1234',
    });
    expect(validateReference('BINANCE_PAY', null, 'abcd123').ok).toBe(false);
    expect(validateReference('BINANCE_PAY', null, 'a'.repeat(64)).ok).toBe(
      true,
    );
    expect(validateReference('BINANCE_PAY', null, 'a'.repeat(65)).ok).toBe(
      false,
    );
    expect(validateReference('BINANCE_PAY', null, 'abcd-1234').ok).toBe(false);
  });
  it('Pago Movil: 4..20 digits', () => {
    expect(validateReference('PAGO_MOVIL', null, '1234')).toEqual({
      ok: true,
      key: 'PAGO_MOVIL:1234',
    });
    expect(validateReference('PAGO_MOVIL', null, '123').ok).toBe(false);
    expect(validateReference('PAGO_MOVIL', null, '1'.repeat(20)).ok).toBe(true);
    expect(validateReference('PAGO_MOVIL', null, '1'.repeat(21)).ok).toBe(
      false,
    );
    expect(validateReference('PAGO_MOVIL', null, '12a4').ok).toBe(false);
    const bad = validateReference('PAGO_MOVIL', null, '');
    expect(bad).toEqual({ ok: false, expected: '4 to 20 digits' });
  });
});
