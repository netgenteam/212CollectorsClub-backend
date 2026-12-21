import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-exception.js';
import type { Prisma, Product } from '../generated/prisma/client.js';
import { SEEDED_TAXONOMY, STANDARD_ROOTS } from './seeded-taxonomy.js';

type Item = Pick<Product, 'id' | 'franchise' | 'productType'>;
type Tag = { productId: string; id: string; slug: string; dimension: string };

export async function assertBoxPair(
  tx: Prisma.TransactionClient,
  box: Item,
  pack: Item,
) {
  const invalid = () =>
    new ApiException(
      HttpStatus.CONFLICT,
      'INVALID_BOX_PAIR',
      'Choose a booster box and a pack of the same franchise.',
    );
  if (
    box.productType !== 'BOOSTER_BOX' ||
    pack.productType !== 'BOOSTER_PACK' ||
    box.franchise !== pack.franchise
  )
    throw invalid();

  // Both the main category and tags can describe a format or franchise.
  // Resolve inherited dimensions even when the subcategory has no dimension.
  const tags = await tx.$queryRaw<Tag[]>`
    WITH RECURSIVE categories(id, slug, dimension, root) AS (
      SELECT id, slug, dimension, slug FROM "Categories" WHERE "parentId" IS NULL
      UNION ALL
      SELECT c.id, c.slug, c.dimension, parent.root FROM "Categories" c
      JOIN categories parent ON c."parentId" = parent.id
    ), assigned AS (
      SELECT id AS "productId", "categoryId" FROM "Products" WHERE id IN (${box.id}::uuid, ${pack.id}::uuid)
      UNION
      SELECT "productId", "categoryId" FROM "Product_Categories" WHERE "productId" IN (${box.id}::uuid, ${pack.id}::uuid)
    )
    SELECT a."productId", c.id, c.slug,
      CASE c.root
        WHEN ${STANDARD_ROOTS.FRANCHISE.slug} THEN 'FRANCHISE'
        WHEN ${STANDARD_ROOTS.SEALED_FORMAT.slug} THEN 'SEALED_FORMAT'
        ELSE c.dimension::text END AS dimension
    FROM assigned a JOIN categories c ON c.id = a."categoryId"
    WHERE c.slug <> c.root`;
  if (
    tags.some(
      (tag) =>
        tag.productId === box.id &&
        tag.dimension === 'SEALED_FORMAT' &&
        tag.slug !== SEEDED_TAXONOMY.productType.BOOSTER_BOX,
    )
  )
    throw invalid();
  if (box.franchise === 'OTHER') {
    const franchises = tags.filter((tag) => tag.dimension === 'FRANCHISE');
    if (franchises.length !== 2 || franchises[0].id !== franchises[1].id)
      throw invalid();
  }
}
