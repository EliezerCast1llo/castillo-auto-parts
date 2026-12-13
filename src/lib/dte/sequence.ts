import "server-only";
import type { Prisma } from "@prisma/client";

/**
 * Reserva el siguiente correlativo del numero de control para un tipo de documento,
 * establecimiento y punto de venta. Una sola sentencia atomica: dos emisiones simultaneas
 * nunca reciben el mismo numero, sin bloqueos explicitos.
 *
 * Debe llamarse dentro de la transaccion que crea el documento. Si esa transaccion se
 * revierte, el numero vuelve a quedar libre; si el documento se crea y despues falla, queda
 * un hueco. Hacienda admite huecos, nunca repetidos.
 */
export async function nextCorrelative(
  tx: Prisma.TransactionClient,
  key: { documentType: string; establishmentCode: string; pointOfSaleCode: string },
): Promise<number> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "DteSequence" ("documentType", "establishmentCode", "pointOfSaleCode", "nextValue", "updatedAt")
    VALUES (${key.documentType}, ${key.establishmentCode}, ${key.pointOfSaleCode}, 2, NOW())
    ON CONFLICT ("documentType", "establishmentCode", "pointOfSaleCode")
    DO UPDATE SET "nextValue" = "DteSequence"."nextValue" + 1, "updatedAt" = NOW()
    RETURNING "nextValue" - 1 AS value`;
  return Number(rows[0].value);
}
