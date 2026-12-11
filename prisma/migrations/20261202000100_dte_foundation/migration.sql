-- Cimientos de facturacion electronica (DTE) directa a Hacienda.
-- CreateEnum
CREATE TYPE "DteKind" AS ENUM ('SALE', 'CREDIT_NOTE', 'INVALIDATION', 'RETURN_EVENT');

-- CreateEnum
CREATE TYPE "DtePayloadKind" AS ENUM ('ORIGINAL', 'CONTINGENCY');

-- CreateEnum
CREATE TYPE "TaxTreatment" AS ENUM ('GRAVADO', 'EXENTO', 'NO_SUJETO');

-- DropIndex
DROP INDEX "InvoiceDte_orderId_key";

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "taxTreatment" "TaxTreatment" NOT NULL DEFAULT 'GRAVADO';

-- AlterTable
ALTER TABLE "InvoiceDte" ADD COLUMN     "attemptedAt" TIMESTAMP(3),
ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "contingencyBatchId" TEXT,
ADD COLUMN     "environment" TEXT,
ADD COLUMN     "kind" "DteKind" NOT NULL DEFAULT 'SALE',
ADD COLUMN     "lastErrorCode" TEXT,
ADD COLUMN     "mhResponse" JSONB,
ADD COLUMN     "relatedInvoiceId" TEXT,
ADD COLUMN     "schemaVersion" INTEGER,
ADD COLUMN     "statusBeforeVoid" "InvoiceStatus",
ADD COLUMN     "totalCents" INTEGER;

-- CreateTable
CREATE TABLE "DtePayload" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "kind" "DtePayloadKind" NOT NULL DEFAULT 'ORIGINAL',
    "payload" JSONB NOT NULL,
    "signedDocument" TEXT,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DtePayload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DteEvent" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "detail" JSONB,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DteEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DteSequence" (
    "documentType" TEXT NOT NULL,
    "establishmentCode" TEXT NOT NULL,
    "pointOfSaleCode" TEXT NOT NULL,
    "nextValue" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DteSequence_pkey" PRIMARY KEY ("documentType","establishmentCode","pointOfSaleCode")
);

-- CreateTable
CREATE TABLE "DteContingencyBatch" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'EVENT_PENDING',
    "eventGenerationCode" TEXT NOT NULL,
    "eventPayload" JSONB NOT NULL,
    "signedEvent" TEXT,
    "eventSeal" TEXT,
    "lotShipmentId" TEXT,
    "lotCode" TEXT,
    "reasonType" INTEGER NOT NULL,
    "reason" TEXT,
    "outageStartedAt" TIMESTAMP(3) NOT NULL,
    "outageEndedAt" TIMESTAMP(3) NOT NULL,
    "lastMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DteContingencyBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FiscalProfile" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "legalName" TEXT NOT NULL,
    "tradeName" TEXT,
    "nit" TEXT NOT NULL,
    "nrc" TEXT NOT NULL,
    "activityCode" TEXT NOT NULL,
    "activityDescription" TEXT NOT NULL,
    "departamento" TEXT NOT NULL,
    "municipio" TEXT NOT NULL,
    "distrito" TEXT NOT NULL,
    "addressLine" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "establishmentCode" TEXT NOT NULL DEFAULT 'M001',
    "pointOfSaleCode" TEXT NOT NULL DEFAULT 'P001',
    "environment" TEXT NOT NULL DEFAULT 'test',
    "encryptedCredentials" TEXT,
    "credentialRevision" INTEGER NOT NULL DEFAULT 0,
    "certificateExpiresAt" TIMESTAMP(3),
    "issueOrdersPaidFrom" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FiscalProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderFiscalData" (
    "orderId" TEXT NOT NULL,
    "requestedDocumentType" TEXT NOT NULL DEFAULT '01',
    "receiverName" TEXT,
    "receiverDocumentType" TEXT,
    "receiverDocument" TEXT,
    "receiverNrc" TEXT,
    "activityCode" TEXT,
    "activityDescription" TEXT,
    "departamento" TEXT,
    "municipio" TEXT,
    "distrito" TEXT,
    "addressLine" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderFiscalData_pkey" PRIMARY KEY ("orderId")
);

-- CreateIndex
CREATE UNIQUE INDEX "DtePayload_invoiceId_kind_key" ON "DtePayload"("invoiceId", "kind");

-- CreateIndex
CREATE INDEX "DteEvent_invoiceId_createdAt_idx" ON "DteEvent"("invoiceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DteContingencyBatch_eventGenerationCode_key" ON "DteContingencyBatch"("eventGenerationCode");

-- CreateIndex
CREATE INDEX "DteContingencyBatch_status_idx" ON "DteContingencyBatch"("status");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDte_generationCode_key" ON "InvoiceDte"("generationCode");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDte_controlNumber_key" ON "InvoiceDte"("controlNumber");

-- CreateIndex
CREATE INDEX "InvoiceDte_orderId_idx" ON "InvoiceDte"("orderId");

-- CreateIndex
CREATE INDEX "InvoiceDte_status_attemptedAt_idx" ON "InvoiceDte"("status", "attemptedAt");

-- CreateIndex
CREATE INDEX "InvoiceDte_relatedInvoiceId_idx" ON "InvoiceDte"("relatedInvoiceId");

-- CreateIndex
CREATE INDEX "InvoiceDte_contingencyBatchId_idx" ON "InvoiceDte"("contingencyBatchId");

-- AddForeignKey
ALTER TABLE "InvoiceDte" ADD CONSTRAINT "InvoiceDte_relatedInvoiceId_fkey" FOREIGN KEY ("relatedInvoiceId") REFERENCES "InvoiceDte"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceDte" ADD CONSTRAINT "InvoiceDte_contingencyBatchId_fkey" FOREIGN KEY ("contingencyBatchId") REFERENCES "DteContingencyBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DtePayload" ADD CONSTRAINT "DtePayload_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "InvoiceDte"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DteEvent" ADD CONSTRAINT "DteEvent_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "InvoiceDte"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderFiscalData" ADD CONSTRAINT "OrderFiscalData_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Una orden tiene a lo sumo una venta viva (Factura o CCF). Una invalidada deja de
-- contar para que pueda emitirse su reemplazo. Prisma no expresa indices parciales.
CREATE UNIQUE INDEX "InvoiceDte_one_live_sale_per_order" ON "InvoiceDte"("orderId") WHERE "kind" = 'SALE' AND "status" <> 'VOIDED';

-- El documento firmado es de escritura unica: reintentar reenvia el mismo JWS.
CREATE FUNCTION "DtePayload_signed_document_write_once"() RETURNS trigger AS $$
BEGIN
  IF OLD."signedDocument" IS NOT NULL AND NEW."signedDocument" IS DISTINCT FROM OLD."signedDocument" THEN
    RAISE EXCEPTION 'DtePayload.signedDocument is write-once';
  END IF;
  IF NEW."payload" IS DISTINCT FROM OLD."payload" THEN
    RAISE EXCEPTION 'DtePayload.payload is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "DtePayload_write_once" BEFORE UPDATE ON "DtePayload"
FOR EACH ROW EXECUTE FUNCTION "DtePayload_signed_document_write_once"();
