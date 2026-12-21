-- Epic 24.1. Diagnóstico previo al borrado. Ejecutar con psql -X -v ON_ERROR_STOP=1 -f scripts/abudi-inventory.sql
-- Contrastar los UUID con el responsable de la tienda y verificar la restauración
-- de los respaldos de PostgreSQL y uploads antes de cualquier intervención.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT current_database() AS database,
       (SELECT count(*) FROM "Orders") AS orders,
       (SELECT count(*) FROM "Products" WHERE "isActive") AS visible,
       (SELECT count(*) FROM "Products" WHERE NOT "isActive") AS inactive;

-- Prisma almacena createdAt en UTC sin zona. Octubre comercial de Caracas.
SELECT o.id, o."createdAt", o.status, o."paymentRail", o."totalUsd", o."customerId",
       (SELECT count(*) FROM "Orders" other WHERE other."customerId" = o."customerId"
          AND other.id <> o.id) AS other_customer_orders,
       (SELECT array_agg(DISTINCT "productId") FROM "Order_Lines" WHERE "orderId" = o.id) AS products,
       (SELECT count(*) FROM "Proof_Of_Payments" WHERE "orderId" = o.id) AS proofs,
       (SELECT count(*) FROM "Stripe_Webhook_Events" WHERE "orderId" = o.id) AS stripe_events,
       (SELECT count(*) FROM "Stock_Holds" WHERE "orderId" = o.id) AS holds,
       (SELECT count(*) FROM "Stock_Holds" WHERE "orderId" = o.id AND "releasedAt" IS NULL) AS open_holds,
       (SELECT count(*) FROM "Consent_Records" WHERE "orderId" = o.id) AS consents,
       (SELECT count(*) FROM "Audit_Events" WHERE "entityType" = 'Order' AND "entityId" = o.id::text) AS order_events,
       (SELECT count(*) FROM "Audit_Events" WHERE "entityType" = 'Customer' AND "entityId" = o."customerId"::text) AS customer_events
FROM "Orders" o
WHERE o."createdAt" >= timestamp '2026-10-01 04:00'
  AND o."createdAt" <  timestamp '2026-11-01 04:00'
ORDER BY o."createdAt", o.id;

-- Compatible también con el esquema anterior al archivo y la papelera.
SELECT p.id, p.name, p.slug, p.stock, p."heldQty",
       (SELECT array_agg(DISTINCT "orderId") FROM "Order_Lines" WHERE "productId" = p.id) AS orders,
       (SELECT count(*) FROM "Cart_Items" WHERE "productId" = p.id) AS carts,
       (SELECT count(*) FROM "Wishlist_Items" WHERE "productId" = p.id) AS wishlists,
       (SELECT count(*) FROM "Contact_Inquiries" WHERE "productId" = p.id) AS inquiries,
       (SELECT count(*) FROM "Audit_Events" WHERE "entityType" = 'Product' AND "entityId" = p.id::text) AS product_events
FROM "Products" p
WHERE NOT p."isActive"
  AND to_jsonb(p)->>'archivedAt' IS NULL
  AND to_jsonb(p)->>'deletedAt' IS NULL
ORDER BY p.name, p.id;

ROLLBACK;
