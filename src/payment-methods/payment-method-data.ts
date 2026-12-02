import { MEMO_RE, type ManualPaymentMethodKey } from './payment-catalog.js';

/**
 * Story 23.1 (AD-113, NFR-23.2): validators of the free-form `data` of each method. Pure. Strings are
 * trimmed; empty strings count as absent (so required ones feed `missing[]`, see payment-availability);
 * unknown keys are invalid. Returns the normalized data to store, or the list of invalid field names.
 */
export type PaymentDataResult =
  { ok: true; data: Record<string, string> } | { ok: false; fields: string[] };

/** Only what the QR upload generates: `<uuid>.<ext>` (so never `.`/`..`; QA observation of 23.1). */
export const QR_URL_RE =
  /^\/uploads\/public\/payment-methods\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|png|jpg|avif)$/;

type FieldRule = (v: string) => string | null; // normalized value or null when invalid
const maxLen =
  (n: number): FieldRule =>
  (v) =>
    v.length <= n ? v : null;
const regex =
  (re: RegExp, map: (v: string) => string = (v) => v): FieldRule =>
  (v) =>
    re.test(v) ? map(v) : null;

/** Cedula / RIF / passport: `V-12345678`; accepts missing hyphen, dots, spaces, lowercase. */
export function normalizeHolderIdDoc(v: string): string | null {
  const m = /^([VEJGP])[\s.-]?(\d[\d.\s]*)$/i.exec(v);
  if (!m) return null;
  const digits = m[2].replace(/[.\s]/g, '');
  const out = `${m[1].toUpperCase()}-${digits}`;
  return /^[VEJGP]-\d{6,10}$/.test(out) ? out : null;
}

const PHONE = regex(/^04(12|14|16|24|26)\d{7}$/);

const RULES: Record<ManualPaymentMethodKey, Record<string, FieldRule>> = {
  PAGO_MOVIL: {
    bankName: maxLen(80),
    bankCode: regex(/^\d{4}$/),
    phone: (v) => PHONE(v.replace(/-/g, '')),
    holderIdDoc: normalizeHolderIdDoc,
    holderName: maxLen(120),
    instructions: maxLen(500),
  },
  BINANCE_PAY: {
    payId: regex(/^\d{6,20}$/),
    displayName: maxLen(80),
    binanceUser: maxLen(100),
    qrImageUrl: regex(QR_URL_RE),
    instructions: maxLen(500),
  },
  BINANCE_ONCHAIN: {
    instructions: maxLen(500),
  },
};

export const REQUIRED_FIELDS: Record<
  ManualPaymentMethodKey,
  readonly string[]
> = {
  PAGO_MOVIL: ['bankName', 'bankCode', 'phone', 'holderIdDoc', 'holderName'],
  BINANCE_PAY: ['payId', 'displayName'],
  BINANCE_ONCHAIN: [],
};

export function validatePaymentMethodData(
  method: ManualPaymentMethodKey,
  raw: unknown,
): PaymentDataResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, fields: ['data'] };
  const rules = RULES[method];
  const out: Record<string, string> = {};
  const bad: string[] = [];
  for (const [k, val] of Object.entries(raw as Record<string, unknown>)) {
    const rule = Object.prototype.hasOwnProperty.call(rules, k)
      ? rules[k]
      : undefined;
    if (!rule) {
      bad.push(k);
      continue;
    }
    if (val === undefined || val === null) continue;
    if (typeof val !== 'string') {
      bad.push(k);
      continue;
    }
    const t = val.trim();
    if (t === '') continue;
    const norm = rule(t);
    if (norm === null) bad.push(k);
    else out[k] = norm;
  }
  return bad.length ? { ok: false, fields: bad } : { ok: true, data: out };
}

export const isValidMemo = (memo: string): boolean => MEMO_RE.test(memo);
