import { describe, expect, it } from 'vitest';
import {
  normalizeHolderIdDoc,
  validatePaymentMethodData,
} from './payment-method-data.js';

const pm = {
  bankName: 'Banesco',
  bankCode: '0134',
  phone: '04121234567',
  holderIdDoc: 'V-12345678',
  holderName: 'Juan Perez',
};
const bad = (
  m: Parameters<typeof validatePaymentMethodData>[0],
  d: unknown,
) => {
  const r = validatePaymentMethodData(m, d);
  return r.ok ? [] : r.fields;
};

describe('Pago Movil data', () => {
  it('accepts a valid payload and normalizes', () => {
    const r = validatePaymentMethodData('PAGO_MOVIL', {
      ...pm,
      phone: '0412-1234567',
      holderIdDoc: 'v12.345.678',
      instructions: ' hola ',
    });
    expect(r).toEqual({
      ok: true,
      data: {
        ...pm,
        instructions: 'hola',
      },
    });
  });
  it('bankCode must be 4 digits', () => {
    expect(bad('PAGO_MOVIL', { ...pm, bankCode: '134' })).toEqual(['bankCode']);
    expect(bad('PAGO_MOVIL', { ...pm, bankCode: '01345' })).toEqual([
      'bankCode',
    ]);
  });
  it.each([
    '04121234567',
    '04141234567',
    '04161234567',
    '04241234567',
    '04261234567',
  ])('phone %s valid', (p) =>
    expect(bad('PAGO_MOVIL', { ...pm, phone: p })).toEqual([]),
  );
  it.each(['04201234567', '0412123456', '041212345678', '4121234567'])(
    'phone %s invalid',
    (p) => expect(bad('PAGO_MOVIL', { ...pm, phone: p })).toEqual(['phone']),
  );
  it('holderIdDoc bounds', () => {
    expect(normalizeHolderIdDoc('V-123456')).toBe('V-123456');
    expect(normalizeHolderIdDoc('J-1234567890')).toBe('J-1234567890');
    expect(normalizeHolderIdDoc('V-12345')).toBeNull();
    expect(normalizeHolderIdDoc('V-12345678901')).toBeNull();
    expect(normalizeHolderIdDoc('X-12345678')).toBeNull();
    expect(normalizeHolderIdDoc('12345678')).toBeNull();
    expect(normalizeHolderIdDoc('e 12345678')).toBe('E-12345678');
  });
  it('length limits', () => {
    expect(bad('PAGO_MOVIL', { ...pm, bankName: 'x'.repeat(81) })).toEqual([
      'bankName',
    ]);
    expect(bad('PAGO_MOVIL', { ...pm, bankName: 'x'.repeat(80) })).toEqual([]);
    expect(bad('PAGO_MOVIL', { ...pm, holderName: 'x'.repeat(121) })).toEqual([
      'holderName',
    ]);
    expect(bad('PAGO_MOVIL', { ...pm, instructions: 'x'.repeat(501) })).toEqual(
      ['instructions'],
    );
  });
  it('unknown keys, non-strings and non-objects are invalid; blanks are dropped', () => {
    expect(bad('PAGO_MOVIL', { ...pm, payId: '123456' })).toEqual(['payId']);
    expect(bad('PAGO_MOVIL', { ...pm, bankName: 5 })).toEqual(['bankName']);
    expect(bad('PAGO_MOVIL', null)).toEqual(['data']);
    expect(bad('PAGO_MOVIL', [])).toEqual(['data']);
    expect(validatePaymentMethodData('PAGO_MOVIL', { phone: '  ' })).toEqual({
      ok: true,
      data: {},
    });
  });
});

describe('Binance Pay data', () => {
  it('payId numeric 6..20', () => {
    expect(bad('BINANCE_PAY', { payId: '12345' })).toEqual(['payId']);
    expect(bad('BINANCE_PAY', { payId: '123456' })).toEqual([]);
    expect(bad('BINANCE_PAY', { payId: '1'.repeat(20) })).toEqual([]);
    expect(bad('BINANCE_PAY', { payId: '1'.repeat(21) })).toEqual(['payId']);
    expect(bad('BINANCE_PAY', { payId: '12345a' })).toEqual(['payId']);
  });
  it('lengths and qrImageUrl only own path', () => {
    expect(bad('BINANCE_PAY', { displayName: 'x'.repeat(81) })).toEqual([
      'displayName',
    ]);
    expect(bad('BINANCE_PAY', { binanceUser: 'x'.repeat(101) })).toEqual([
      'binanceUser',
    ]);
    expect(
      bad('BINANCE_PAY', {
        qrImageUrl:
          '/uploads/public/payment-methods/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png',
      }),
    ).toEqual([]);
    for (const u of [
      'https://evil.test/q.png',
      '/uploads/public/other/a.png',
      '/uploads/public/payment-methods/../a.png/x',
      '//evil.test/uploads/public/payment-methods/a.png',
      '/uploads/public/payment-methods/.',
      '/uploads/public/payment-methods/..',
      '/uploads/public/payment-methods/a_b-1.png',
      '/uploads/public/payment-methods/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.exe',
      '/uploads/public/payment-methods/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png?x=1',
    ])
      expect(bad('BINANCE_PAY', { qrImageUrl: u })).toEqual(['qrImageUrl']);
  });
});

describe('Binance on-chain data', () => {
  it('only instructions', () => {
    expect(bad('BINANCE_ONCHAIN', { instructions: 'ok' })).toEqual([]);
    expect(bad('BINANCE_ONCHAIN', { payId: '123456' })).toEqual(['payId']);
  });
});
