import type { ManualPaymentMethodKey } from './payment-catalog.js';

/**
 * Story 23.3 (AD-112, AD-115): the frozen payment data of an order (`Orders.paymentSnapshot`, `v:1`)
 * and the PURE builder of the `paymentInstructions` union from it. The live configuration is never
 * read here: editing or deleting a method or wallet afterwards cannot change an existing order.
 */
export type SnapshotMethod = 'pago_movil' | 'binance_pay' | 'binance_onchain';

export const SNAPSHOT_METHOD_BY_KEY: Readonly<
  Record<ManualPaymentMethodKey, SnapshotMethod>
> = {
  PAGO_MOVIL: 'pago_movil',
  BINANCE_PAY: 'binance_pay',
  BINANCE_ONCHAIN: 'binance_onchain',
};

export const MANUAL_KEY_BY_SNAPSHOT_METHOD: Readonly<
  Record<SnapshotMethod, ManualPaymentMethodKey>
> = {
  pago_movil: 'PAGO_MOVIL',
  binance_pay: 'BINANCE_PAY',
  binance_onchain: 'BINANCE_ONCHAIN',
};

export interface PaymentSnapshotWallet {
  asset: string;
  network: string;
  address: string;
  memo: string | null;
}

export interface PaymentSnapshot {
  v: 1;
  method: SnapshotMethod;
  configVersion: number;
  capturedAt: string;
  /** Decimal with 2 places, e.g. "179.98". */
  amountUsd: string;
  data: Record<string, string>;
  wallet?: PaymentSnapshotWallet;
}

export interface PagoMovilInstructions {
  method: 'pago_movil';
  bankName: string;
  bankCode: string;
  idNumber: string;
  holderName: string;
  phone: string;
  /** The order id: the buyer cites it on the transfer. */
  reference: string;
  amountUsd: string;
  amountVes: number | null;
  instructions: string | null;
}

export interface BinancePayInstructions {
  method: 'binance_pay';
  payId: string;
  displayName: string;
  binanceUser: string | null;
  qrImageUrl: string | null;
  amountUsd: string;
  asset: 'USDT';
  instructions: string | null;
}

export interface BinanceOnchainInstructions {
  method: 'binance_onchain';
  asset: string;
  network: string;
  address: string;
  memo: string | null;
  amountUsd: string;
  instructions: string | null;
  networkWarning: string;
}

export type PaymentInstructions =
  PagoMovilInstructions | BinancePayInstructions | BinanceOnchainInstructions;

export interface InstructionsOrder {
  id: string;
  paymentSnapshot: unknown;
  totalVes?: { toString(): string } | number | string | null;
}

export function networkWarningText(asset: string, network: string): string {
  return `Envía únicamente ${asset} por la red ${network}. Enviar otro activo o usar otra red puede causar la pérdida permanente de tus fondos.`;
}

const str = (data: Record<string, string>, k: string): string => data[k] ?? '';
const opt = (data: Record<string, string>, k: string): string | null =>
  data[k] !== undefined && data[k] !== '' ? data[k] : null;

function isSnapshot(v: unknown): v is PaymentSnapshot {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const s = v as Partial<PaymentSnapshot>;
  return (
    s.v === 1 &&
    (s.method === 'pago_movil' ||
      s.method === 'binance_pay' ||
      s.method === 'binance_onchain') &&
    typeof s.amountUsd === 'string' &&
    s.data !== null &&
    typeof s.data === 'object'
  );
}

/** `null` when the order has no (valid) snapshot: Stripe orders and orders created before Epic 23. */
export function buildPaymentInstructions(
  order: InstructionsOrder,
): PaymentInstructions | null {
  const snap = order.paymentSnapshot;
  if (!isSnapshot(snap)) return null;
  const d = snap.data;
  switch (snap.method) {
    case 'pago_movil':
      return {
        method: 'pago_movil',
        bankName: str(d, 'bankName'),
        bankCode: str(d, 'bankCode'),
        idNumber: str(d, 'holderIdDoc'),
        holderName: str(d, 'holderName'),
        phone: str(d, 'phone'),
        reference: order.id,
        amountUsd: snap.amountUsd,
        amountVes:
          order.totalVes === null || order.totalVes === undefined
            ? null
            : Number(order.totalVes),
        instructions: opt(d, 'instructions'),
      };
    case 'binance_pay':
      return {
        method: 'binance_pay',
        payId: str(d, 'payId'),
        displayName: str(d, 'displayName'),
        binanceUser: opt(d, 'binanceUser'),
        qrImageUrl: opt(d, 'qrImageUrl'),
        amountUsd: snap.amountUsd,
        asset: 'USDT',
        instructions: opt(d, 'instructions'),
      };
    case 'binance_onchain': {
      const w = snap.wallet;
      if (!w) return null;
      return {
        method: 'binance_onchain',
        asset: w.asset,
        network: w.network,
        address: w.address,
        memo: w.memo ?? null,
        amountUsd: snap.amountUsd,
        instructions: opt(d, 'instructions'),
        networkWarning: networkWarningText(w.asset, w.network),
      };
    }
  }
}
