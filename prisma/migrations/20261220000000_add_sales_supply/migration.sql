-- CreateTable
CREATE TABLE "SalesSupply" (
    "id" SERIAL NOT NULL,
    "soId" INTEGER NOT NULL,
    "lineId" INTEGER NOT NULL,
    "itemId" INTEGER NOT NULL,
    "warehouseId" INTEGER,
    "quantity" DECIMAL(20,8) NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL,
    "userId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalesSupply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalesSupply_soId_idx" ON "SalesSupply"("soId");

-- CreateIndex
CREATE INDEX "SalesSupply_createdAt_idx" ON "SalesSupply"("createdAt");

-- AddForeignKey
ALTER TABLE "SalesSupply" ADD CONSTRAINT "SalesSupply_soId_fkey" FOREIGN KEY ("soId") REFERENCES "SalesOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesSupply" ADD CONSTRAINT "SalesSupply_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "SalesLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesSupply" ADD CONSTRAINT "SalesSupply_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;
