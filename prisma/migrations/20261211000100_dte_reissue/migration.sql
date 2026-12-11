-- Reemision de una venta rechazada: la rechazada queda reemplazada y deja de ser la venta viva.
ALTER TABLE "InvoiceDte" ADD COLUMN "supersededAt" TIMESTAMP(3);

DROP INDEX "InvoiceDte_one_live_sale_per_order";
CREATE UNIQUE INDEX "InvoiceDte_one_live_sale_per_order" ON "InvoiceDte"("orderId")
  WHERE "kind" = 'SALE' AND "status" <> 'VOIDED' AND "supersededAt" IS NULL;
