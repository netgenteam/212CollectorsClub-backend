import { describe, expect, it } from 'vitest';
import { evaluateAvailability } from './payment-availability.js';

const pm = {
  bankName: 'Banesco',
  bankCode: '0134',
  phone: '04121234567',
  holderIdDoc: 'V-12345678',
  holderName: 'Juan',
};

describe('evaluateAvailability', () => {
  it('disabled and empty: unavailable with informative missing', () => {
    const r = evaluateAvailability(
      'PAGO_MOVIL',
      { enabled: false, data: {} },
      [],
    );
    expect(r.isAvailable).toBe(false);
    expect(r.missing).toEqual([
      'bankName',
      'bankCode',
      'phone',
      'holderIdDoc',
      'holderName',
    ]);
  });
  it('disabled but complete: unavailable, missing empty', () => {
    expect(
      evaluateAvailability('PAGO_MOVIL', { enabled: false, data: pm }, []),
    ).toEqual({ isAvailable: false, missing: [] });
  });
  it('Pago Movil without phone', () => {
    const { phone: _p, ...rest } = pm;
    void _p;
    expect(
      evaluateAvailability('PAGO_MOVIL', { enabled: true, data: rest }, []),
    ).toEqual({ isAvailable: false, missing: ['phone'] });
  });
  it('Pago Movil complete and enabled', () => {
    expect(
      evaluateAvailability('PAGO_MOVIL', { enabled: true, data: pm }, []),
    ).toEqual({ isAvailable: true, missing: [] });
  });
  it('Binance Pay needs payId and displayName', () => {
    expect(
      evaluateAvailability('BINANCE_PAY', { enabled: true, data: {} }, []),
    ).toEqual({ isAvailable: false, missing: ['payId', 'displayName'] });
    expect(
      evaluateAvailability(
        'BINANCE_PAY',
        { enabled: true, data: { payId: '123456', displayName: 'Shop' } },
        [],
      ),
    ).toEqual({ isAvailable: true, missing: [] });
  });
  it('on-chain needs at least one active wallet', () => {
    const cfg = { enabled: true, data: {} };
    expect(evaluateAvailability('BINANCE_ONCHAIN', cfg, [])).toEqual({
      isAvailable: false,
      missing: ['wallets'],
    });
    expect(
      evaluateAvailability('BINANCE_ONCHAIN', cfg, [{ active: false }]),
    ).toEqual({ isAvailable: false, missing: ['wallets'] });
    expect(
      evaluateAvailability('BINANCE_ONCHAIN', cfg, [
        { active: false },
        { active: true },
      ]),
    ).toEqual({ isAvailable: true, missing: [] });
  });
  it('blank strings count as missing', () => {
    expect(
      evaluateAvailability(
        'BINANCE_PAY',
        { enabled: true, data: { payId: ' ', displayName: 'x' } },
        [],
      ).missing,
    ).toEqual(['payId']);
  });
});
