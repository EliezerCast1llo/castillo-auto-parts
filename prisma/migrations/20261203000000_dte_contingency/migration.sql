-- Contingencia: plazo del lote, toma exclusiva del lote y avisos a operaciones.
ALTER TABLE "DteContingencyBatch" ADD COLUMN "eventSealedAt" TIMESTAMP(3),
ADD COLUMN "lockedUntil" TIMESTAMP(3);

-- Hacienda vence la contrasena de la API cada 90 dias: se avisa antes.
ALTER TABLE "FiscalProfile" ADD COLUMN "apiPasswordChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "DteAlert" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "orderNumber" TEXT,
    "detail" TEXT,
    "emailSentAt" TIMESTAMP(3),
    "telegramSentAt" TIMESTAMP(3),
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DteAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DteAlert_createdAt_idx" ON "DteAlert"("createdAt");

-- Un solo lote de contingencia abierto a la vez: el evento y su lote se resuelven en orden.
-- Prisma no modela indices parciales; vive solo en esta migracion.
CREATE UNIQUE INDEX "DteContingencyBatch_one_live" ON "DteContingencyBatch"((true))
WHERE "status" IN ('EVENT_PENDING', 'LOT_PENDING', 'LOT_RECEIVED');
