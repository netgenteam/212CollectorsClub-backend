import { buildPaymentInstructions } from './payment-instructions.js';

const base = {
  v: 1,
  configVersion: 3,
  capturedAt: '2026-01-01T00:00:00.000Z',
  amountUsd: '179.98',
};

describe('buildPaymentInstructions (Story 23.3, AD-115)', () => {
  it('pago_movil keeps the Story 4.1 keys and adds the AD-115 ones', () => {
    const out = buildPaymentInstructions({
      id: 'order-1',
      totalVes: '7289.19',
      paymentSnapshot: {
        ...base,
        method: 'pago_movil',
        data: {
          bankName: 'Banco X',
          bankCode: '0105',
          phone: '04121234567',
          holderIdDoc: 'V-12345678',
          holderName: 'Tienda',
          instructions: 'Usa tu nombre',
        },
      },
    });
    expect(out).toEqual({
      method: 'pago_movil',
      bankName: 'Banco X',
      bankCode: '0105',
      idNumber: 'V-12345678',
      holderName: 'Tienda',
      phone: '04121234567',
      reference: 'order-1',
      amountUsd: '179.98',
      amountVes: 7289.19,
      instructions: 'Usa tu nombre',
    });
  });

  it('binance_pay exposes payId, display name, QR and USDT', () => {
    const out = buildPaymentInstructions({
      id: 'o',
      paymentSnapshot: {
        ...base,
        method: 'binance_pay',
        data: { payId: '123456', displayName: 'Tienda' },
      },
    });
    expect(out).toEqual({
      method: 'binance_pay',
      payId: '123456',
      displayName: 'Tienda',
      binanceUser: null,
      qrImageUrl: null,
      amountUsd: '179.98',
      asset: 'USDT',
      instructions: null,
    });
  });

  it('binance_onchain carries the wallet and a non-empty network warning', () => {
    const out = buildPaymentInstructions({
      id: 'o',
      paymentSnapshot: {
        ...base,
        method: 'binance_onchain',
        data: {},
        wallet: {
          asset: 'USDT',
          network: 'TRC20',
          address: 'Tabc',
          memo: null,
        },
      },
    });
    expect(out).toMatchObject({
      method: 'binance_onchain',
      asset: 'USDT',
      network: 'TRC20',
      address: 'Tabc',
      memo: null,
    });
    const w = (out as { networkWarning: string }).networkWarning;
    expect(w).toContain('TRC20');
    expect(w.length).toBeGreaterThan(20);
  });

  it.each([null, undefined, {}, { v: 2 }, 'x', []])(
    'no valid snapshot (%j) => null',
    (paymentSnapshot) => {
      expect(buildPaymentInstructions({ id: 'o', paymentSnapshot })).toBeNull();
    },
  );

  it('on-chain snapshot without wallet => null (never invents an address)', () => {
    expect(
      buildPaymentInstructions({
        id: 'o',
        paymentSnapshot: { ...base, method: 'binance_onchain', data: {} },
      }),
    ).toBeNull();
  });
});
