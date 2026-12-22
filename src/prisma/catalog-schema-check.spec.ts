import { checkCatalogSchema } from './catalog-schema-check.js';
import { PrismaService } from './prisma.service.js';

const logger = () => ({ error: vi.fn(), warn: vi.fn(), log: vi.fn() });
const rawError = (code: string) => ({
  code: 'P2010',
  meta: { driverAdapterError: { cause: { originalCode: code } } },
  message: 'postgresql://user:secret@host/db',
});

describe('catalog schema boot check', () => {
  it('checks the lifecycle, order snapshot and admin box projection without fetching rows', async () => {
    const db = { $queryRaw: vi.fn().mockResolvedValue([]) };
    const log = logger();
    await checkCatalogSchema(db, log);
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    const [statement] = db.$queryRaw.mock.calls[0] as [TemplateStringsArray];
    const sql = statement.join('').trim();
    expect(sql).toMatch(/^SELECT [^;]+ LIMIT 0$/);
    for (const name of [
      'Products',
      'archivedAt',
      'deletedAt',
      'Order_Lines',
      'productImageUrl',
      'Box_Openings',
      'boxProductId',
      'packProductId',
      'packsPerBox',
      'sequence',
    ]) {
      expect(sql).toContain(`"${name}"`);
    }
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each(['42P01', '42703'])(
    'reports missing schema objects (%s)',
    async (code) => {
      const log = logger();
      await checkCatalogSchema(
        { $queryRaw: vi.fn().mockRejectedValue(rawError(code)) },
        log,
      );
      expect(log.error).toHaveBeenCalledWith(
        expect.stringMatching(
          /migrate status.*product_lifecycle.*catalog_formats.*box_openings.*prisma:deploy/,
        ),
      );
      expect(log.error.mock.calls.flat().join('')).not.toContain('secret');
    },
  );

  it('distinguishes missing grants from a missing migration', async () => {
    const log = logger();
    await checkCatalogSchema(
      { $queryRaw: vi.fn().mockRejectedValue(rawError('42501')) },
      log,
    );
    expect(log.error).toHaveBeenCalledWith(
      expect.stringMatching(/42501.*SELECT.*Box_Openings/),
    );
    expect(log.error.mock.calls.flat().join('')).not.toMatch(/secret|migrat/i);
  });

  it('does not diagnose a migration from unrelated error text', async () => {
    const log = logger();
    const error = {
      ...rawError('57014'),
      message: 'timeout on secret host 42703',
    };
    await checkCatalogSchema(
      { $queryRaw: vi.fn().mockRejectedValue(error) },
      log,
    );
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith('Catalog schema check inconclusive.');
  });

  it('does not delay Prisma initialization while the catalog query is waiting for a lock', async () => {
    const now = new Date();
    const db = {
      logger: logger(),
      $connect: vi.fn().mockResolvedValue(undefined),
      $queryRawUnsafe: vi
        .fn()
        .mockResolvedValue([{ n: now, e: now.getTime(), z: 'UTC' }]),
      $queryRaw: vi.fn(() => new Promise(() => {})),
    };
    await PrismaService.prototype.onModuleInit.call(db);
    expect(db.$queryRaw).toHaveBeenCalledOnce();
  });
});
