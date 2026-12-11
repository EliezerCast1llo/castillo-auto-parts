-- Firma en proceso con el certificado de Hacienda (sellado) y pausa de la emision cuando
-- Hacienda rechaza las credenciales, para no bloquear al usuario con reintentos.
ALTER TABLE "FiscalProfile" ADD COLUMN "authRejectedRevision" INTEGER,
ADD COLUMN "authRejectedAt" TIMESTAMP(3),
ADD COLUMN "encryptedCertificate" TEXT;
