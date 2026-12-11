-- Entrega del DTE al receptor (PDF y JSON por correo) y aviso de invalidacion.
ALTER TABLE "InvoiceDte" ADD COLUMN "deliveredAt" TIMESTAMP(3),
ADD COLUMN "voidNoticeSentAt" TIMESTAMP(3),
ADD COLUMN "deliveryLease" TIMESTAMP(3);

-- Lo que el cron busca: documentos sellados sin entregar.
CREATE INDEX "InvoiceDte_delivery_pending_idx" ON "InvoiceDte"("status", "deliveredAt");
