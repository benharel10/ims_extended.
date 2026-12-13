-- BOM snapshot per production run (used to reverse runs accurately)
CREATE TABLE "ProductionRunComponent" (
    "id" SERIAL NOT NULL,
    "runId" INTEGER NOT NULL,
    "itemId" INTEGER NOT NULL,
    "qtyPerUnit" DECIMAL(20,8) NOT NULL,

    CONSTRAINT "ProductionRunComponent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProductionRunComponent_runId_idx" ON "ProductionRunComponent"("runId");

ALTER TABLE "ProductionRunComponent" ADD CONSTRAINT "ProductionRunComponent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ProductionRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProductionRunComponent" ADD CONSTRAINT "ProductionRunComponent_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;
