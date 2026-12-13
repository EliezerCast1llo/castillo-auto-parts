-- Estados de la emision directa de DTE a Hacienda.
-- Van solos: PostgreSQL no deja usar un valor de enum en la misma transaccion que lo crea,
-- y la migracion siguiente no los usa todavia pero el codigo si.
ALTER TYPE "InvoiceStatus" ADD VALUE 'DRAFT';
ALTER TYPE "InvoiceStatus" ADD VALUE 'SIGNING';
ALTER TYPE "InvoiceStatus" ADD VALUE 'TRANSMITTING';
ALTER TYPE "InvoiceStatus" ADD VALUE 'ISSUED_WITH_OBSERVATIONS';
ALTER TYPE "InvoiceStatus" ADD VALUE 'REJECTED';
ALTER TYPE "InvoiceStatus" ADD VALUE 'CONTINGENCY_PENDING';
ALTER TYPE "InvoiceStatus" ADD VALUE 'CONTINGENCY_NOTIFIED';
ALTER TYPE "InvoiceStatus" ADD VALUE 'VOID_PENDING';
