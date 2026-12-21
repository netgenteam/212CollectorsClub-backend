BEGIN;
ALTER TABLE "Products"
  ADD COLUMN "archivedAt" TIMESTAMPTZ(3),
  ADD COLUMN "deletedAt" TIMESTAMPTZ(3),
  ADD CONSTRAINT "Products_lifecycle_check" CHECK (
    ("archivedAt" IS NULL AND "deletedAt" IS NULL)
    OR (NOT "isActive" AND num_nonnulls("archivedAt", "deletedAt") = 1)
  );

ALTER TABLE "Order_Lines" ADD COLUMN "productImageUrl" TEXT;

-- Older orders have no known purchase-time photo. Use today's cover if present.
UPDATE "Order_Lines" AS line
SET "productImageUrl" = cover.url
FROM (
  SELECT DISTINCT ON ("productId") "productId", url
  FROM "Product_Images"
  ORDER BY "productId", "sortOrder", "createdAt", id
) AS cover
WHERE line."productId" = cover."productId";
COMMIT;
