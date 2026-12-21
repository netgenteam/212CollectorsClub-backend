-- Epic 24.2. Reuse any equivalent categories already created by the shop.
-- Their IDs, custom slugs, visibility and product assignments must survive.
BEGIN;
WITH additions(root_slug, dimension, slug, name, sort_order) AS (
    VALUES
      ('franquicia-tcg', 'FRANCHISE', 'franchise-riftbound', 'Riftbound', 7),
      ('formato-sellado', 'SEALED_FORMAT', 'format-elite-trainer-box', 'Elite Trainer Box', 5),
      ('formato-sellado', 'SEALED_FORMAT', 'format-booster-bundle', 'Booster Bundle', 6),
      ('formato-sellado', 'SEALED_FORMAT', 'format-special-collection', 'Colección especial', 7),
      ('formato-sellado', 'SEALED_FORMAT', 'format-loose-pack', 'Sobres sueltos', 8)
)
INSERT INTO "Categories" (id, name, slug, type, dimension, "sortOrder", "parentId", "updatedAt")
SELECT gen_random_uuid(), a.name, a.slug, 'SUBCATEGORY', a.dimension::"CategoryDimension",
       a.sort_order, root.id, CURRENT_TIMESTAMP
FROM additions a
JOIN "Categories" root ON root.slug = a.root_slug AND root.type = 'ROOT'
WHERE NOT EXISTS (
    SELECT 1 FROM "Categories" c
    WHERE c."parentId" = root.id AND lower(trim(c.name)) = lower(a.name)
)
ON CONFLICT (slug) DO NOTHING;

UPDATE "Categories" SET name = 'Naruto', "updatedAt" = CURRENT_TIMESTAMP
WHERE slug = 'franchise-naruto' AND lower(trim(name)) = 'naruto kayou';
-- Remove only the old tag derived from this product's own enum when an
-- active, more precise sealed format already classifies it. The primary
-- category, custom tags and disabled branches are not rewritten.
WITH RECURSIVE active_tree(id, format_root) AS (
  SELECT id, slug = 'formato-sellado' FROM "Categories"
  WHERE "parentId" IS NULL AND "isActive"
  UNION
  SELECT child.id, t.format_root
  FROM "Categories" child JOIN active_tree t ON t.id = child."parentId"
  WHERE child."isActive"
), specific_formats AS (
  SELECT c.id FROM "Categories" c JOIN active_tree t ON t.id = c.id
  WHERE c.type = 'SUBCATEGORY'
    AND (t.format_root OR c.dimension = 'SEALED_FORMAT')
    AND c.slug NOT IN ('format-booster-pack', 'format-booster-box', 'format-starter-deck',
                       'format-collector-tin', 'format-accessory')
)
DELETE FROM "Product_Categories" derived
USING "Products" p, "Categories" fallback
WHERE derived."productId" = p.id AND derived."categoryId" = fallback.id
  AND p."productType" IN ('BOOSTER_PACK', 'BOOSTER_BOX', 'STARTER_DECK', 'COLLECTOR_TIN', 'ACCESSORY')
  AND fallback.slug = 'format-' || replace(lower(p."productType"::text), '_', '-')
  AND (p."categoryId" IN (SELECT id FROM specific_formats) OR EXISTS (
    SELECT 1 FROM "Product_Categories" pc
    JOIN specific_formats f ON f.id = pc."categoryId"
    WHERE pc."productId" = p.id
  ));
COMMIT;
