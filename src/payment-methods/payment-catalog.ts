/**
 * Story 23.1 (AD-113, A121, A125, A131): closed catalog of (asset, network) pairs and the pure
 * validators of addresses and payment references. No I/O; extend it in code. The chain is never queried.
 */
export const MANUAL_PAYMENT_METHODS = [
  'PAGO_MOVIL',
  'BINANCE_PAY',
  'BINANCE_ONCHAIN',
] as const;
export type ManualPaymentMethodKey = (typeof MANUAL_PAYMENT_METHODS)[number];

export type NetworkFamily = 'EVM' | 'TRON' | 'SOLANA';

export const NETWORK_FAMILY: Readonly<Record<string, NetworkFamily>> = {
  ERC20: 'EVM',
  BEP20: 'EVM',
  POLYGON: 'EVM',
  ARBITRUM: 'EVM',
  OPTIMISM: 'EVM',
  TRC20: 'TRON',
  SOL: 'SOLANA',
};

/** Supported networks per asset (AD-113). */
export const PAYMENT_CATALOG: Readonly<Record<string, readonly string[]>> = {
  USDT: ['TRC20', 'BEP20', 'ERC20', 'POLYGON', 'SOL', 'ARBITRUM', 'OPTIMISM'],
  USDC: ['BEP20', 'ERC20', 'POLYGON', 'SOL', 'ARBITRUM', 'OPTIMISM'],
  FDUSD: ['BEP20', 'ERC20'],
};

const has = (o: object, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);

export function isSupportedPair(asset: string, network: string): boolean {
  return (
    has(PAYMENT_CATALOG, asset) && PAYMENT_CATALOG[asset].includes(network)
  );
}

const ADDRESS_RE: Record<NetworkFamily, RegExp> = {
  EVM: /^0x[0-9a-fA-F]{40}$/,
  TRON: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  SOLANA: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
};

/** EIP-55 checksum is deliberately not validated (A131). */
export function validateAddress(network: string, address: string): boolean {
  if (typeof address !== 'string' || !has(NETWORK_FAMILY, network))
    return false;
  return ADDRESS_RE[NETWORK_FAMILY[network]].test(address);
}

export const MEMO_RE = /^[A-Za-z0-9_.:\- ]{1,64}$/;

const REFERENCE_RULES: Record<
  NetworkFamily,
  { re: RegExp; expected: string; key: (v: string) => string }
> = {
  EVM: {
    re: /^0x[0-9a-fA-F]{64}$/,
    expected: '0x followed by 64 hexadecimal characters',
    key: (v) => v.toLowerCase(),
  },
  TRON: {
    re: /^[0-9a-fA-F]{64}$/,
    expected: '64 hexadecimal characters (no 0x prefix)',
    key: (v) => v.toLowerCase(),
  },
  SOLANA: {
    re: /^[1-9A-HJ-NP-Za-km-z]{64,90}$/,
    expected: '64 to 90 base58 characters',
    key: (v) => v,
  },
};
const BINANCE_PAY_REF = {
  re: /^[A-Za-z0-9]{8,64}$/,
  expected: '8 to 64 alphanumeric characters',
};
const PAGO_MOVIL_REF = { re: /^\d{4,20}$/, expected: '4 to 20 digits' };

export type ReferenceResult =
  { ok: true; key: string } | { ok: false; expected: string };

/** Validates a payment reference and builds its normalized key `<method>[:<network>]:<value>` (trimmed input). */
export function validateReference(
  method: ManualPaymentMethodKey,
  network: string | null,
  value: string,
): ReferenceResult {
  const v = typeof value === 'string' ? value.trim() : '';
  if (method === 'PAGO_MOVIL') {
    return PAGO_MOVIL_REF.re.test(v)
      ? { ok: true, key: `${method}:${v}` }
      : { ok: false, expected: PAGO_MOVIL_REF.expected };
  }
  if (method === 'BINANCE_PAY') {
    return BINANCE_PAY_REF.re.test(v)
      ? { ok: true, key: `${method}:${v.toUpperCase()}` }
      : { ok: false, expected: BINANCE_PAY_REF.expected };
  }
  if (method === 'BINANCE_ONCHAIN') {
    const family =
      network !== null && has(NETWORK_FAMILY, network)
        ? NETWORK_FAMILY[network]
        : null;
    if (!family || network === null)
      return { ok: false, expected: 'a supported network' };
    const rule = REFERENCE_RULES[family];
    return rule.re.test(v)
      ? { ok: true, key: `${method}:${network}:${rule.key(v)}` }
      : { ok: false, expected: rule.expected };
  }
  return { ok: false, expected: 'a supported payment method' };
}
