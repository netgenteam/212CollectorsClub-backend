import type { Logger } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';

// Prisma wraps raw-query SQLSTATEs in P2010. Never inspect or print the
// driver message, which can include connection details.
function catalogErrorCode(error: unknown): unknown {
  const e = error as {
    code?: unknown;
    meta?: {
      code?: unknown;
      driverAdapterError?: {
        cause?: { originalCode?: unknown; code?: unknown };
      };
    };
  } | null;
  if (e?.code !== 'P2010') return e?.code;
  const cause = e.meta?.driverAdapterError?.cause;
  return cause?.originalCode ?? cause?.code ?? e.meta?.code;
}

/** PostgreSQL checks column names and SELECT privileges even with LIMIT 0. */
export async function checkCatalogSchema(
  db: Pick<PrismaClient, '$queryRaw'>,
  logger: Pick<Logger, 'error' | 'warn'>,
): Promise<void> {
  try {
    await db.$queryRaw`
      SELECT p."archivedAt", p."deletedAt", l."productImageUrl",
             b."boxProductId", b."packProductId", b."packsPerBox", b."sequence"
      FROM "Products" p
      CROSS JOIN "Order_Lines" l
      CROSS JOIN "Box_Openings" b
      LIMIT 0
    `;
  } catch (error) {
    const code = catalogErrorCode(error);
    switch (code) {
      case '42P01':
      case '42703':
      case 'P2021':
      case 'P2022':
        logger.error(
          `Catalog schema incomplete (${code}). Verify the target schema and run pnpm exec prisma migrate status ` +
            'for 20261221100000_product_lifecycle, 20261221110000_catalog_formats and 20261221120000_box_openings. ' +
            'Apply pending migrations with pnpm prisma:deploy as the migration role before deployment.',
        );
        break;
      case '42501':
        logger.error(
          'Catalog access denied (42501). Check schema USAGE and SELECT grants on Products, Order_Lines and Box_Openings for the application role.',
        );
        break;
      default:
        logger.warn('Catalog schema check inconclusive.');
    }
  }
}
