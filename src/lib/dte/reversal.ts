import "server-only";
import type { InvoiceStatus, Prisma } from "@prisma/client";
import type { CcfDocument } from "./builders/ccf";
import { DteBuildError } from "./builders/common";
import type { FacturaDocument } from "./builders/factura";
import { buildInvalidacion } from "./builders/invalidacion";
import { buildNotaCredito } from "./builders/nota-credito";
import { buildRetorno } from "./builders/retorno";
import { SCHEMA_VERSION, TIPO_DOCUMENTO_IDENTIFICACION, TIPO_DTE } from "./catalogs/codes";
import { ambienteOf } from "./config";
import { dteEvent, emisorOf, environmentOf } from "./emit";
import { invalidationWindow, type InvalidationWindow } from "./invalidation-window";
import { buildNumeroControl, newCodigoGeneracion } from "./numero-control";
import { nextCorrelative } from "./sequence";

/**
 * Reversion fiscal de una venta ya sellada, cuando la orden se cancela o se reembolsa.
 *
 * Tres caminos, segun el documento (Manual Funcional v2.0, secciones VII y X):
 *
 * - Invalidacion: anula el documento. Sirve para Factura y CCF, dentro de su plazo.
 * - Evento de Retorno: documenta el reembolso de una Factura, hasta tres meses despues.
 * - Nota de Credito: ajusta un CCF.
 *
 * Nada de esto es automatico: lo elige una persona de administracion o contabilidad. Aqui
 * solo se crea el borrador, dentro de la transaccion que cambia la orden; firmarlo y
 * transmitirlo es trabajo de `resumeDte`, despues del commit, y del cron si algo falla.
 *
 * Esta version revierte el documento completo. Devoluciones parciales no estan soportadas.
 */
export const FISCAL_REVERSAL_ACTIONS = ["INVALIDATION", "RETURN_EVENT", "CREDIT_NOTE"] as const;
export type FiscalReversalAction = (typeof FISCAL_REVERSAL_ACTIONS)[number];

export type DteReversalErrorCode = "not_sealed" | "action_not_allowed" | "already_reversed" | "profile_incomplete";

export class DteReversalError extends Error {
  constructor(readonly code: DteReversalErrorCode) {
    super(code);
    this.name = "DteReversalError";
  }
}

const SEALED: InvoiceStatus[] = ["ISSUED", "ISSUED_WITH_OBSERVATIONS"];
const IN_FLIGHT: InvoiceStatus[] = ["DRAFT", "SIGNING", "TRANSMITTING", "CONTINGENCY_PENDING", "CONTINGENCY_NOTIFIED"];
/** Una reversion rechazada o invalidada ya no cuenta: el documento original sigue vigente. */
const DEAD_REVERSAL: InvoiceStatus[] = ["REJECTED", "VOIDED"];
const DEFAULT_REASON = "Rescisión de la operación";

export function reversalActionsFor(documentType: string | null): FiscalReversalAction[] {
  if (documentType === TIPO_DTE.FACTURA) return ["INVALIDATION", "RETURN_EVENT"];
  if (documentType === TIPO_DTE.CCF) return ["INVALIDATION", "CREDIT_NOTE"];
  return [];
}

export type OrderFiscalState =
  /** Sin documento vigente: nada que revertir. */
  | { kind: "none" }
  /** El documento de venta aun no tiene respuesta de Hacienda. */
  | { kind: "in_flight" }
  /** Ya hay una reversion en curso o sellada. */
  | { kind: "reversed" }
  /** Venta sellada y sin revertir: hay que decidir que hacer con ella. */
  | { kind: "sealed"; saleId: string; documentType: string | null; actions: FiscalReversalAction[]; invalidationWindow: InvalidationWindow | null };

export async function orderFiscalState(tx: Prisma.TransactionClient, orderId: string, now = new Date()): Promise<OrderFiscalState> {
  const sale = await tx.invoiceDte.findFirst({
    where: { orderId, kind: "SALE", status: { not: "VOIDED" }, supersededAt: null },
    select: { id: true, status: true, documentType: true, issuedAt: true, relatedBy: { where: { status: { notIn: DEAD_REVERSAL } }, select: { id: true } } },
  });
  if (!sale) return { kind: "none" };
  if (IN_FLIGHT.includes(sale.status)) return { kind: "in_flight" };
  if (sale.status === "VOID_PENDING" || (SEALED.includes(sale.status) && sale.relatedBy.length > 0)) return { kind: "reversed" };
  if (!SEALED.includes(sale.status)) return { kind: "none" };
  return {
    kind: "sealed", saleId: sale.id, documentType: sale.documentType, actions: reversalActionsFor(sale.documentType),
    invalidationWindow: sale.documentType ? invalidationWindow(sale.documentType, sale.issuedAt, now) : null,
  };
}

function invalidationReceptor(documentType: string | null, payload: unknown) {
  if (documentType === TIPO_DTE.CCF) {
    const { receptor } = payload as CcfDocument;
    return {
      documentType: receptor.nit.length === 9 ? TIPO_DOCUMENTO_IDENTIFICACION.DUI : TIPO_DOCUMENTO_IDENTIFICACION.NIT,
      documentNumber: receptor.nit, name: receptor.nombre, phone: receptor.telefono, email: receptor.correo,
    };
  }
  const { receptor } = payload as FacturaDocument;
  return receptor
    ? { documentType: receptor.tipoDocumento, documentNumber: receptor.numDocumento, name: receptor.nombre, phone: receptor.telefono, email: receptor.correo }
    : null;
}

/**
 * Crea el borrador de la reversion y devuelve su id. Quien llama debe tener bloqueada la
 * orden (`SELECT ... FOR UPDATE`), que es lo que impide dos reversiones simultaneas; el
 * indice parcial de la base es la ultima defensa.
 */
export async function createReversalDraft(
  tx: Prisma.TransactionClient,
  input: { saleId: string; action: FiscalReversalAction; reason?: string | null; now?: Date },
): Promise<string> {
  const sale = await tx.invoiceDte.findUnique({
    where: { id: input.saleId },
    include: { payloads: { where: { kind: "ORIGINAL" } }, relatedBy: { where: { status: { notIn: DEAD_REVERSAL } }, select: { id: true } } },
  });
  const original = sale?.payloads[0]?.payload;
  if (!sale || sale.kind !== "SALE" || !SEALED.includes(sale.status) || !sale.receptionSeal || !sale.generationCode || !original) {
    throw new DteReversalError("not_sealed");
  }
  if (sale.relatedBy.length > 0) throw new DteReversalError("already_reversed");
  if (!reversalActionsFor(sale.documentType).includes(input.action)) throw new DteReversalError("action_not_allowed");

  const profile = await tx.fiscalProfile.findUnique({ where: { id: "default" } });
  // La reversion va al mismo ambiente donde se sello el documento.
  if (!profile || sale.environment !== ambienteOf(environmentOf(profile))) throw new DteReversalError("profile_incomplete");
  const ambiente = ambienteOf(environmentOf(profile));
  const emisor = emisorOf(profile);
  const issuedAt = input.now ?? new Date();
  const codigoGeneracion = newCodigoGeneracion();
  const reason = input.reason?.trim() || DEFAULT_REASON;

  let payload: object;
  let controlNumber: string | null = null;
  let documentType: string | null = null;
  let schemaVersion: number;
  try {
    if (input.action === "INVALIDATION") {
      if (!profile.eventResponsibleName || !profile.eventResponsibleDocType || !profile.eventResponsibleDocNumber) {
        throw new DteReversalError("profile_incomplete");
      }
      schemaVersion = SCHEMA_VERSION.INVALIDACION;
      payload = buildInvalidacion({
        ambiente, codigoGeneracion, issuedAt, emisor, reason,
        target: {
          tipoDte: sale.documentType ?? "", codigoGeneracion: sale.generationCode, selloRecibido: sale.receptionSeal,
          numeroControl: sale.controlNumber, fecEmi: (original as unknown as FacturaDocument).identificacion.fecEmi,
          receptor: invalidationReceptor(sale.documentType, original),
        },
        responsible: { name: profile.eventResponsibleName, documentType: profile.eventResponsibleDocType, documentNumber: profile.eventResponsibleDocNumber },
      });
    } else if (input.action === "CREDIT_NOTE") {
      documentType = TIPO_DTE.NOTA_CREDITO;
      schemaVersion = SCHEMA_VERSION["05"];
      const correlative = await nextCorrelative(tx, { documentType, establishmentCode: profile.establishmentCode, pointOfSaleCode: profile.pointOfSaleCode });
      controlNumber = buildNumeroControl({ tipoDte: documentType, establishmentCode: profile.establishmentCode, pointOfSaleCode: profile.pointOfSaleCode, correlative });
      payload = buildNotaCredito({ ambiente, numeroControl: controlNumber, codigoGeneracion, issuedAt, emisor, original: original as unknown as CcfDocument, observations: reason });
    } else {
      documentType = TIPO_DTE.RETORNO;
      schemaVersion = SCHEMA_VERSION.RETORNO;
      payload = buildRetorno({ ambiente, codigoGeneracion, issuedAt, emisor, original: original as unknown as FacturaDocument });
    }
  } catch (error) {
    if (error instanceof DteBuildError) throw new DteReversalError("profile_incomplete");
    throw error;
  }

  const reversal = await tx.invoiceDte.create({
    data: {
      orderId: sale.orderId, status: "DRAFT", documentType, schemaVersion, environment: ambiente,
      kind: input.action, generationCode: codigoGeneracion, controlNumber, totalCents: sale.totalCents, relatedInvoiceId: sale.id,
      receiverName: sale.receiverName, receiverDocument: sale.receiverDocument, receiverEmail: sale.receiverEmail,
      payloads: { create: { kind: "ORIGINAL", payload: payload as unknown as Prisma.InputJsonValue } },
    },
  });
  await dteEvent(tx, reversal.id, "created", { action: input.action, saleId: sale.id });
  if (input.action === "INVALIDATION") {
    // La venta queda en espera del veredicto: sellada la invalidacion pasa a anulada;
    // rechazada, vuelve al estado que tenia.
    await tx.invoiceDte.update({ where: { id: sale.id }, data: { status: "VOID_PENDING", statusBeforeVoid: sale.status } });
    await dteEvent(tx, sale.id, "void_requested", { invalidationId: reversal.id });
  }
  return reversal.id;
}
