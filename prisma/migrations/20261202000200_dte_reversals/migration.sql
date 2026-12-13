-- Persona que realiza los eventos de invalidacion ante Hacienda (campos obligatorios del evento).
ALTER TABLE "FiscalProfile"
  ADD COLUMN "eventResponsibleName" TEXT,
  ADD COLUMN "eventResponsibleDocType" TEXT,
  ADD COLUMN "eventResponsibleDocNumber" TEXT;

-- Una sola reversion viva (invalidacion, nota de credito o retorno) por documento de venta.
CREATE UNIQUE INDEX "InvoiceDte_one_live_reversal_per_sale" ON "InvoiceDte"("relatedInvoiceId")
  WHERE "kind" <> 'SALE' AND "status" NOT IN ('REJECTED', 'VOIDED');
