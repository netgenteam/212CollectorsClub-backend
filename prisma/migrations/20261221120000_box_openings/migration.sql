BEGIN;
CREATE TABLE "Box_Openings" (
    "requestId" UUID PRIMARY KEY,
    "sequence" BIGSERIAL NOT NULL,
    "boxProductId" UUID NOT NULL REFERENCES "Products"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "packProductId" UUID NOT NULL REFERENCES "Products"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "packsPerBox" INTEGER NOT NULL CHECK ("packsPerBox" BETWEEN 1 AND 1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("boxProductId" <> "packProductId")
);
CREATE INDEX "Box_Openings_boxProductId_sequence_idx" ON "Box_Openings" ("boxProductId", "sequence" DESC);
CREATE INDEX "Box_Openings_packProductId_idx" ON "Box_Openings" ("packProductId");
COMMIT;
