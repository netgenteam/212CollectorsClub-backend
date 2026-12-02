import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { ApiException } from '../common/api-exception.js';
import {
  isLockWaitExpired,
  lockedTxOptions,
  LockBudget,
} from '../common/lock-timeout.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditCollector } from '../audit/audit.service.js';
import { adminActor, payload } from '../audit/audit-events.js';
import { PaymentMethodsCache } from './payment-methods-cache.js';
import {
  isSupportedPair,
  MANUAL_PAYMENT_METHODS,
  validateAddress,
  type ManualPaymentMethodKey,
} from './payment-catalog.js';
import { evaluateAvailability } from './payment-availability.js';
import {
  isValidMemo,
  validatePaymentMethodData,
} from './payment-method-data.js';

export const PAYMENT_METHOD_LOCK_BUDGET_MS = 5_000;
export const DEFAULT_ONCHAIN_MAX_WALLETS = 5;

const logger = new Logger('PaymentMethods');

/** `PAYMENT_ONCHAIN_MAX_WALLETS` (default 5, integer 1..20; anything else falls back with a warning). */
export function onchainMaxWallets(): number {
  const raw = process.env.PAYMENT_ONCHAIN_MAX_WALLETS;
  if (raw === undefined || raw === '') return DEFAULT_ONCHAIN_MAX_WALLETS;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 20) return n;
  logger.warn(
    `PAYMENT_ONCHAIN_MAX_WALLETS="${raw}" is invalid (integer 1..20); using ${DEFAULT_ONCHAIN_MAX_WALLETS}`,
  );
  return DEFAULT_ONCHAIN_MAX_WALLETS;
}

type Tx = Prisma.TransactionClient;

export interface PaymentWalletRecord {
  id: string;
  asset: string;
  network: string;
  address: string;
  memo: string | null;
  active: boolean;
  position: number;
}

export interface PaymentMethodRecord {
  method: ManualPaymentMethodKey;
  enabled: boolean;
  isAvailable: boolean;
  missing: string[];
  data: Record<string, string>;
  /** Only BINANCE_ONCHAIN (inactive ones included: admin view). */
  wallets: PaymentWalletRecord[] | undefined;
  version: number;
  updatedAt: Date;
}

export interface PaymentWalletInput {
  id?: string;
  asset: string;
  network: string;
  address: string;
  memo?: string | null;
  active: boolean;
}

export interface SavePaymentMethodInput {
  baseVersion: number;
  enabled: boolean;
  data: unknown;
  wallets?: PaymentWalletInput[];
}

export interface SavePaymentMethodResult {
  record: PaymentMethodRecord;
  /** False when nothing changed: no write, `version` not bumped. */
  changed: boolean;
  enabledChanged: boolean;
  /** Names of changed `data` keys (never values). */
  fieldsChanged: string[];
  walletsAdded: number;
  walletsRemoved: number;
  walletsChanged: number;
}

interface ConfigRow {
  method: ManualPaymentMethodKey;
  enabled: boolean;
  data: Prisma.JsonValue;
  version: number;
  updatedAt: Date;
}

const err = (
  status: HttpStatus,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) => new ApiException(status, code, message, details);

const asData = (v: Prisma.JsonValue): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, string>)
    : {};

function toRecord(
  cfg: ConfigRow,
  wallets: PaymentWalletRecord[],
): PaymentMethodRecord {
  const data = asData(cfg.data);
  const onchain = cfg.method === 'BINANCE_ONCHAIN';
  const a = evaluateAvailability(
    cfg.method,
    { enabled: cfg.enabled, data },
    wallets,
  );
  return {
    method: cfg.method,
    enabled: cfg.enabled,
    isAvailable: a.isAvailable,
    missing: a.missing,
    data,
    wallets: onchain ? wallets : undefined,
    version: cfg.version,
    updatedAt: cfg.updatedAt,
  };
}

const pairKey = (w: { asset: string; network: string }) =>
  `${w.asset}/${w.network}`;

@Injectable()
export class PaymentMethodsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: PaymentMethodsCache,
  ) {}

  /** The three methods in fixed order. */
  async getAll(): Promise<PaymentMethodRecord[]> {
    const [cfgs, wallets] = await Promise.all([
      this.prisma.paymentMethodConfig.findMany(),
      this.prisma.paymentMethodWallet.findMany({
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);
    return MANUAL_PAYMENT_METHODS.map((m) => {
      const cfg = cfgs.find((c) => c.method === m);
      if (!cfg) throw this.notFound(m);
      return toRecord(cfg, m === 'BINANCE_ONCHAIN' ? wallets : []);
    });
  }

  async get(method: ManualPaymentMethodKey): Promise<PaymentMethodRecord> {
    const cfg = await this.prisma.paymentMethodConfig.findUnique({
      where: { method },
    });
    if (!cfg) throw this.notFound(method);
    const wallets =
      method === 'BINANCE_ONCHAIN'
        ? await this.prisma.paymentMethodWallet.findMany({
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
          })
        : [];
    return toRecord(cfg, wallets);
  }

  /**
   * Full replacement of one method (AD-114): row lock under a 5 s budget, optimistic `baseVersion`,
   * FR-163 completeness rule, atomic wallet replacement. No change => no write, no version bump.
   * Audit events (23.2, values never included) are emitted inside this same transaction.
   */
  async save(
    method: ManualPaymentMethodKey,
    input: SavePaymentMethodInput,
    adminId: string | null,
  ): Promise<SavePaymentMethodResult> {
    try {
      const result = await this.audit.transaction(
        async (tx, auditLog) => {
          const budget = new LockBudget(tx, PAYMENT_METHOD_LOCK_BUDGET_MS);
          await budget.arm();
          const rows = await tx.$queryRaw<ConfigRow[]>`
            SELECT "method", "enabled", "data", "version", "updatedAt"
            FROM "Payment_Method_Configs" WHERE "method" = ${method}::"ManualPaymentMethod" FOR UPDATE`;
          await budget.release();
          const cur = rows[0];
          if (!cur) throw this.notFound(method);
          if (cur.version !== input.baseVersion)
            throw err(
              HttpStatus.CONFLICT,
              'PAYMENT_METHOD_VERSION_CONFLICT',
              'The payment method was modified by someone else; reload and retry.',
              { currentVersion: cur.version },
            );
          return this.apply(tx, auditLog, method, cur, input, adminId);
        },
        {
          ...lockedTxOptions(PAYMENT_METHOD_LOCK_BUDGET_MS),
          onTimeout: 'rethrow',
        },
      );
      // Post-commit invalidation of the public cache (story 23.3 reads it); only on effective writes.
      if (result.changed) this.cache.clear();
      return result;
    } catch (e) {
      if (isLockWaitExpired(e))
        throw err(
          HttpStatus.CONFLICT,
          'PAYMENT_METHOD_BUSY',
          'The payment method is being modified by another request; retry shortly.',
        );
      throw e;
    }
  }

  /** Story 23.3 (AD-115): snapshot resolution at checkout. Signature only. */
  /* eslint-disable @typescript-eslint/no-unused-vars -- signature-only stub */
  resolveForCheckout(
    _tx: Tx,
    _rail: string,
    _asset?: string,
    _network?: string,
  ): Promise<never> {
    return Promise.reject(
      new Error('PaymentMethodsService.resolveForCheckout: story 23.3'),
    );
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */

  private async apply(
    tx: Tx,
    auditLog: AuditCollector,
    method: ManualPaymentMethodKey,
    cur: ConfigRow,
    input: SavePaymentMethodInput,
    adminId: string | null,
  ): Promise<SavePaymentMethodResult> {
    const parsed = validatePaymentMethodData(method, input.data);
    if (!parsed.ok)
      throw err(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PAYMENT_METHOD_DATA_INVALID',
        'The payment method data is invalid.',
        { fields: parsed.fields },
      );
    const data = parsed.data;

    const existing: PaymentWalletRecord[] =
      method === 'BINANCE_ONCHAIN'
        ? await tx.paymentMethodWallet.findMany({
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
          })
        : [];
    const finalWallets = this.validateWallets(method, input.wallets, existing);

    const availability = evaluateAvailability(
      method,
      { enabled: input.enabled, data },
      finalWallets,
    );
    if (input.enabled && availability.missing.length > 0)
      throw err(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PAYMENT_METHOD_INCOMPLETE',
        'The payment method is incomplete and cannot be enabled.',
        { missing: availability.missing },
      );

    // Diff against the stored state.
    const curData = asData(cur.data);
    const fieldsChanged = [
      ...new Set([...Object.keys(curData), ...Object.keys(data)]),
    ].filter((k) => curData[k] !== data[k]);
    const enabledChanged = cur.enabled !== input.enabled;
    const byPair = new Map(existing.map((w) => [pairKey(w), w]));
    const finalKeys = new Set(finalWallets.map(pairKey));
    const toRemove = existing.filter((w) => !finalKeys.has(pairKey(w)));
    const toAdd = finalWallets.filter((w) => !byPair.has(pairKey(w)));
    const toUpdate = finalWallets.filter((w) => {
      const o = byPair.get(pairKey(w));
      return (
        o &&
        (o.address !== w.address ||
          o.memo !== w.memo ||
          o.active !== w.active ||
          o.position !== w.position)
      );
    });

    const result = (
      record: PaymentMethodRecord,
      changed: boolean,
    ): SavePaymentMethodResult => ({
      record,
      changed,
      enabledChanged,
      fieldsChanged,
      walletsAdded: toAdd.length,
      walletsRemoved: toRemove.length,
      walletsChanged: toUpdate.length,
    });

    if (
      !enabledChanged &&
      fieldsChanged.length === 0 &&
      !toRemove.length &&
      !toAdd.length &&
      !toUpdate.length
    )
      return result(toRecord(cur, existing), false);

    // Order matters for the UNIQUE(asset, network): delete first, then update, then create.
    if (toRemove.length)
      await tx.paymentMethodWallet.deleteMany({
        where: { id: { in: toRemove.map((w) => w.id) } },
      });
    for (const w of toUpdate) {
      await tx.paymentMethodWallet.update({
        where: { asset_network: { asset: w.asset, network: w.network } },
        data: {
          address: w.address,
          memo: w.memo,
          active: w.active,
          position: w.position,
        },
      });
    }
    if (toAdd.length)
      await tx.paymentMethodWallet.createMany({
        data: toAdd.map((w) => ({
          asset: w.asset,
          network: w.network,
          address: w.address,
          memo: w.memo,
          active: w.active,
          position: w.position,
        })),
      });
    const updated = await tx.paymentMethodConfig.update({
      where: { method },
      data: {
        enabled: input.enabled,
        data,
        version: { increment: 1 },
        updatedByAdminId: adminId,
      },
    });
    const fresh =
      method === 'BINANCE_ONCHAIN'
        ? await tx.paymentMethodWallet.findMany({
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
          })
        : [];
    const actor = adminActor(adminId ? { id: adminId } : null);
    const base = {
      method,
      fieldsChanged,
      walletsAdded: toAdd.length,
      walletsRemoved: toRemove.length,
      walletsChanged: toUpdate.length,
    };
    if (enabledChanged)
      auditLog.add({
        ...actor,
        action: input.enabled
          ? 'PAYMENT_METHOD_ENABLED'
          : 'PAYMENT_METHOD_DISABLED',
        entityType: 'PaymentMethod',
        entityId: method,
        after: payload(base),
      });
    if (
      fieldsChanged.length > 0 ||
      toAdd.length > 0 ||
      toRemove.length > 0 ||
      toUpdate.length > 0
    )
      auditLog.add({
        ...actor,
        action: 'PAYMENT_METHOD_CONFIG_UPDATED',
        entityType: 'PaymentMethod',
        entityId: method,
        after: payload(base),
      });
    return result(toRecord(updated, fresh), true);
  }

  /** Validates the final wallet set in memory (AD-114) and returns it normalized, positions = input order. */
  private validateWallets(
    method: ManualPaymentMethodKey,
    wallets: PaymentWalletInput[] | undefined,
    existing: PaymentWalletRecord[],
  ): PaymentWalletRecord[] {
    if (method !== 'BINANCE_ONCHAIN') {
      if (wallets !== undefined)
        throw err(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'PAYMENT_METHOD_DATA_INVALID',
          'Wallets only apply to BINANCE_ONCHAIN.',
          { fields: ['wallets'] },
        );
      return [];
    }
    const list = wallets ?? [];
    const max = onchainMaxWallets();
    if (list.length > max)
      throw err(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PAYMENT_WALLETS_LIMIT',
        `At most ${max} wallets are allowed.`,
        { max },
      );
    const ids = new Set(existing.map((w) => w.id));
    const seen = new Set<string>();
    return list.map((w, index) => {
      const bad = (reason: string) =>
        err(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'PAYMENT_WALLET_INVALID',
          'The wallet is invalid.',
          { index, reason },
        );
      if (!w || typeof w !== 'object') throw bad('shape');
      const asset = typeof w.asset === 'string' ? w.asset : '';
      const network = typeof w.network === 'string' ? w.network : '';
      if (!isSupportedPair(asset, network)) throw bad('pair');
      const address = typeof w.address === 'string' ? w.address.trim() : '';
      if (!validateAddress(network, address)) throw bad('address');
      let memo: string | null = null;
      if (w.memo !== undefined && w.memo !== null) {
        const m = typeof w.memo === 'string' ? w.memo.trim() : '';
        if (m !== '') {
          if (!isValidMemo(m)) throw bad('memo');
          memo = m;
        }
      }
      if (typeof w.active !== 'boolean') throw bad('active');
      if (w.id !== undefined && !ids.has(w.id)) throw bad('id');
      const key = pairKey({ asset, network });
      if (seen.has(key))
        throw err(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'PAYMENT_WALLET_DUPLICATE',
          'Only one wallet per asset and network is allowed.',
          { index },
        );
      seen.add(key);
      return {
        id: w.id ?? '',
        asset,
        network,
        address,
        memo,
        active: w.active,
        position: index,
      };
    });
  }

  private notFound(method: string): ApiException {
    return err(
      HttpStatus.NOT_FOUND,
      'PAYMENT_METHOD_NOT_FOUND',
      `Payment method ${method} not found.`,
    );
  }
}
