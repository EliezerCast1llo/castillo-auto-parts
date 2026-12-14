import "server-only";
import type { InvoiceStatus, Prisma } from "@prisma/client";
import { db } from "../db";
import { dteMode } from "./config";
import { lateSealPending } from "./contingency";
import { IN_FLIGHT, dteAccess, dteEvent, ensureOrderDte, resumeDte, settleDte } from "./emit";
import { dteGateway } from "./gateway";

/**
 * Operacion de DTE desde el panel: la cola de lo que necesita atencion, el reintento manual de
 * un documento en vuelo y la reemision de una venta rechazada.
 */

export const DTE_VIEWS = {
  attention: "Requieren atención",
  rejected: "Rechazados",
  contingency: "En contingencia",
  in_flight: "En proceso",
  issued: "Emitidos",
  all: "Todos",
} as const;
export type DteView = keyof typeof DTE_VIEWS;

const CONTINGENCY: InvoiceStatus[] = ["CONTINGENCY_PENDING", "CONTINGENCY_NOTIFIED"];
const ISSUED: InvoiceStatus[] = ["ISSUED", "ISSUED_WITH_OBSERVATIONS", "VOID_PENDING", "VOIDED"];
/** Un rechazo ya reemitido sale de la cola. */
const LIVE_REJECTED: Prisma.InvoiceDteWhereInput = { status: "REJECTED", supersededAt: null };

export function dteViewWhere(view: DteView): Prisma.InvoiceDteWhereInput {
  switch (view) {
    case "attention":
      return {
        OR: [
          LIVE_REJECTED,
          { status: { in: CONTINGENCY } },
          { status: { in: IN_FLIGHT }, lastErrorCode: { not: null } },
        ],
      };
    case "rejected": return LIVE_REJECTED;
    case "contingency": return { status: { in: CONTINGENCY } };
    case "in_flight": return { status: { in: IN_FLIGHT } };
    case "issued": return { status: { in: ISSUED } };
    case "all": return {};
  }
}

export function parseDteView(value: string | undefined): DteView {
  return value && value in DTE_VIEWS ? (value as DteView) : "attention";
}

export async function dteCounts(): Promise<Record<"rejected" | "contingency" | "in_flight", number>> {
  const [rejected, contingency, inFlight] = await Promise.all([
    db.invoiceDte.count({ where: dteViewWhere("rejected") }),
    db.invoiceDte.count({ where: dteViewWhere("contingency") }),
    db.invoiceDte.count({ where: dteViewWhere("in_flight") }),
  ]);
  return { rejected, contingency, in_flight: inFlight };
}

export class DteAdminError extends Error {
  constructor(readonly code: "not_found" | "not_retryable" | "not_reissuable" | "late_seal_pending" | "manual_mode" | "unavailable") {
    super(code);
    this.name = "DteAdminError";
  }
}

/**
 * Reintenta ya un documento en vuelo: libera su toma y lo trabaja. Consultar antes de reenviar
 * lo hace `work`, igual que en el cron.
 */
export async function retryDte(invoiceId: string): Promise<InvoiceStatus> {
  if (dteMode() === "manual") throw new DteAdminError("manual_mode");
  const released = await db.$transaction(async (tx) => {
    const moved = await tx.invoiceDte.updateMany({ where: { id: invoiceId, status: { in: IN_FLIGHT } }, data: { attemptedAt: null } });
    if (moved.count) await dteEvent(tx, invoiceId, "manual_retry");
    return moved.count;
  });
  if (!released) throw new DteAdminError("not_retryable");
  await resumeDte(invoiceId);
  return (await db.invoiceDte.findUniqueOrThrow({ where: { id: invoiceId }, select: { status: true } })).status;
}

export type ReissueOutcome =
  /** El rechazo escondia un sello: el documento quedo emitido y no hizo falta otro. */
  | { kind: "recovered"; invoiceId: string }
  /** Se creo una venta nueva (con su propio codigo y numero de control). */
  | { kind: "reissued"; invoiceId: string | null; status: InvoiceStatus | null };

/**
 * Reemite una venta rechazada. Hacienda no sella un rechazo: el documento nunca tuvo validez y
 * se emite otro, con codigo de generacion y numero de control nuevos, armado con los datos de
 * hoy de la orden y del perfil (corregidos tras el rechazo).
 *
 * Antes de reemplazarla se asegura de que el rechazo no esconda un sello: mientras la
 * reconciliacion aun puede encontrarlo se espera, y se consulta una vez a Hacienda. Asi la
 * orden nunca termina con dos ventas selladas.
 */
export async function reissueRejectedSale(saleId: string, now = new Date()): Promise<ReissueOutcome> {
  if (dteMode() === "manual") throw new DteAdminError("manual_mode");
  const sale = await db.invoiceDte.findUnique({ where: { id: saleId }, include: { order: { select: { orderNumber: true } } } });
  if (!sale) throw new DteAdminError("not_found");
  if (sale.kind !== "SALE" || sale.status !== "REJECTED" || sale.supersededAt) throw new DteAdminError("not_reissuable");
  if (lateSealPending(sale, now)) throw new DteAdminError("late_seal_pending");

  const profile = await db.fiscalProfile.findUnique({ where: { id: "default" } });
  if (!profile?.encryptedCredentials) throw new DteAdminError("unavailable");
  if (sale.generationCode && sale.documentType) {
    let known;
    try {
      const gateway = await dteGateway();
      const access = dteAccess(profile);
      const token = await gateway.token(access.auth);
      known = await gateway.consult({ environment: access.environment, nitEmisor: access.nit, tipoDte: sale.documentType, codigoGeneracion: sale.generationCode, token });
    } catch {
      throw new DteAdminError("unavailable");
    }
    if (known?.selloRecibido) {
      await settleDte(sale, known, "reconcile_consulta", { from: ["REJECTED"] });
      return { kind: "recovered", invoiceId: sale.id };
    }
  }

  const superseded = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${sale.orderId} FOR UPDATE`;
    const moved = await tx.invoiceDte.updateMany({ where: { id: saleId, status: "REJECTED", supersededAt: null }, data: { supersededAt: now } });
    if (moved.count) await dteEvent(tx, saleId, "superseded");
    return moved.count;
  });
  if (!superseded) throw new DteAdminError("not_reissuable");
  // Si la emision falla aqui, el cron la retoma: la orden pagada quedo sin venta viva.
  await ensureOrderDte(sale.order.orderNumber);
  const next = await db.invoiceDte.findFirst({
    where: { orderId: sale.orderId, kind: "SALE", supersededAt: null, status: { not: "VOIDED" } },
    select: { id: true, status: true },
  });
  return { kind: "reissued", invoiceId: next?.id ?? null, status: next?.status ?? null };
}
