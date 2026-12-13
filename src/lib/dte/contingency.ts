import "server-only";
import { Prisma, type DteKind, type FiscalProfile, type InvoiceStatus } from "@prisma/client";
import { db } from "../db";
import { buildContingencia } from "./builders/contingencia";
import { DteBuildError, contingencyVariant } from "./builders/common";
import { LOT_VERSION, TIPO_CONTINGENCIA } from "./catalogs/codes";
import { ambienteOf } from "./config";
import { queueDteAlert } from "./alerts";
import { IN_FLIGHT, LEASE_MS, dteAccess, dteEvent, emisorOf, sealBehindRejection, settleDte } from "./emit";
import type { DteGateway } from "./gateway";
import { newCodigoGeneracion } from "./numero-control";

/**
 * Contingencia (Manual Funcional v2.0, seccion VIII; Manual Tecnologico v2.0, seccion 3.2).
 *
 * Cuando Hacienda no responde ni tras la politica de reintentos, el documento pasa a
 * contingencia: se guarda su variante en modelo diferido (mismo codigo de generacion y numero
 * de control) y queda `CONTINGENCY_PENDING`. Cuando Hacienda vuelve:
 *
 *   1. Evento de contingencia con los documentos pendientes (`EVENT_PENDING`).
 *   2. Con el sello del evento, los documentos: uno solo por recepcion normal, varios en un
 *      lote (`LOT_PENDING`, `LOT_RECEIVED`).
 *   3. El resultado del lote sella o rechaza cada documento (`PROCESSED`).
 *
 * Cada frontera queda guardada: retomar reenvia el mismo idEnvio y los mismos documentos
 * firmados, nunca algo reconstruido. La excepcion es el evento mientras no tenga sello: se
 * rehace en cada intento con el mismo codigo (ver `refreshEvent`).
 *
 * La invalidacion no entra aqui: es un evento, y se reintenta tal cual.
 */

/** Edad minima de un documento sin respuesta para pasarlo a contingencia. */
export const CONTINGENCY_AFTER_MS = 5 * 60_000;
/** Un evento rechazado se reintenta con un evento nuevo pasado este tiempo. */
const REJECTED_EVENT_RETRY_MS = 2 * 3_600_000;
/** Un rechazo reciente todavia puede esconder un sello: se consulta durante este tiempo. */
const LATE_SEAL_WINDOW_MS = 30 * 60_000;

/**
 * Un rechazo que `recoverLateSeals` aun puede convertir en sello: se envio mas de una vez (o
 * por contingencia) y fue hace menos de media hora. Mientras tanto no se reemite.
 */
export function lateSealPending(
  row: { status: string; attempts: number; contingencyBatchId: string | null; updatedAt: Date }, now = new Date(),
): boolean {
  return row.status === "REJECTED" && (row.attempts > 1 || row.contingencyBatchId !== null)
    && row.updatedAt.getTime() > now.getTime() - LATE_SEAL_WINDOW_MS;
}
/** Hacienda recibe hasta 100 documentos por lote. */
const MAX_LOT = 100;
/** Si las consultas previas tardan mas que esto, Hacienda sigue caida: se deja para despues. */
const CONSULT_BUDGET_MS = 20_000;
const CONTINGENCY_KINDS: DteKind[] = ["SALE", "CREDIT_NOTE", "RETURN_EVENT"];
const IN_CONTINGENCY: InvoiceStatus[] = ["CONTINGENCY_PENDING", "CONTINGENCY_NOTIFIED"];
const LIVE_BATCH = ["EVENT_PENDING", "LOT_PENDING", "LOT_RECEIVED"];

type Gateway = DteGateway;
type Access = ReturnType<typeof dteAccess>;

/**
 * Pasa a contingencia los documentos firmados que Hacienda no recibio: sin respuesta, con al
 * menos un reintento del cron y ya fuera de la toma de quien los estaba transmitiendo.
 */
export async function markContingency(now = new Date(), limit = 50, only?: string[]): Promise<number> {
  // `only`: la herramienta de pruebas minimas marca ya los documentos que envio sin conexion.
  const ready = only
    ? { id: { in: only } }
    : {
        attempts: { gte: 2 },
        createdAt: { lt: new Date(now.getTime() - CONTINGENCY_AFTER_MS) }, attemptedAt: { lt: new Date(now.getTime() - LEASE_MS) },
      };
  const rows = await db.invoiceDte.findMany({
    where: {
      status: { in: IN_FLIGHT }, kind: { in: CONTINGENCY_KINDS }, lastErrorCode: "PROVIDER_UNAVAILABLE", ...ready,
      // Sin firma no hay documento que entregar: eso es un problema del firmador, no de Hacienda.
      payloads: { some: { kind: "ORIGINAL", signedDocument: { not: null } } },
    },
    select: { id: true, attemptedAt: true, payloads: { where: { kind: "ORIGINAL" }, select: { payload: true } } },
    orderBy: { createdAt: "asc" }, take: limit,
  });
  let marked = 0;
  for (const row of rows) {
    const original = row.payloads[0]?.payload as { identificacion: Record<string, unknown> } | undefined;
    if (!original?.identificacion) continue;
    const payload = contingencyVariant(original, { type: TIPO_CONTINGENCIA.MH_NO_DISPONIBLE, reason: null });
    marked += await db.$transaction(async (tx) => {
      // Solo si nadie lo retomo desde que se leyo.
      const moved = await tx.invoiceDte.updateMany({
        where: { id: row.id, status: { in: IN_FLIGHT }, attemptedAt: row.attemptedAt },
        data: { status: "CONTINGENCY_PENDING" },
      });
      if (!moved.count) return 0;
      await tx.dtePayload.createMany({ data: { invoiceId: row.id, kind: "CONTINGENCY", payload: payload as unknown as Prisma.InputJsonValue }, skipDuplicates: true });
      await dteEvent(tx, row.id, "contingency_marked", { tipoContingencia: TIPO_CONTINGENCIA.MH_NO_DISPONIBLE });
      return 1;
    });
  }
  return marked;
}

const consultTarget = (access: Access, token: string, row: { documentType: string | null; generationCode: string | null }) => ({
  environment: access.environment, token, nitEmisor: access.nit, tipoDte: row.documentType ?? "", codigoGeneracion: row.generationCode ?? "",
});

/** Momento de emision que declara el documento (`fecEmi` y `horEmi`, hora de El Salvador). */
function emittedAt(payload: unknown, fallback: Date): Date {
  const id = (payload as { identificacion?: { fecEmi?: unknown; horEmi?: unknown } } | null)?.identificacion;
  const at = new Date(`${String(id?.fecEmi)}T${String(id?.horEmi)}-06:00`);
  return Number.isNaN(at.getTime()) ? fallback : at;
}

type Candidate = Awaited<ReturnType<typeof candidates>>[number];

/** Documentos pendientes que todavia no estan en un evento vivo. */
function candidates(ambiente: string, now: Date, take: number) {
  return db.invoiceDte.findMany({
    where: {
      status: "CONTINGENCY_PENDING", kind: { in: CONTINGENCY_KINDS }, environment: ambiente,
      OR: [
        { contingencyBatchId: null },
        { contingencyBatch: { status: "REJECTED", updatedAt: { lt: new Date(now.getTime() - REJECTED_EVENT_RETRY_MS) } } },
      ],
    },
    include: { payloads: { where: { kind: "CONTINGENCY" } }, order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "asc" }, take,
  });
}

/**
 * Consulta cada candidato antes de informarlo: el ultimo envio normal pudo haber llegado aunque
 * su respuesta se perdiera, y un documento ya sellado no se informa en contingencia. Null si
 * las consultas se tardan demasiado (Hacienda sigue caida).
 */
async function consultFirst(gateway: Gateway, access: Access, token: string, rows: Candidate[]): Promise<Candidate[] | null> {
  const started = Date.now();
  const pending: Candidate[] = [];
  for (const row of rows) {
    if (Date.now() - started > CONSULT_BUDGET_MS) return null;
    const known = await gateway.consult(consultTarget(access, token, row));
    if (known?.selloRecibido) await settleDte(row, known, "reconcile_consulta", { from: IN_CONTINGENCY });
    else if (row.payloads[0] && row.generationCode && row.documentType) pending.push(row);
  }
  return Date.now() - started > CONSULT_BUDGET_MS ? null : pending;
}

type EventDocument = { createdAt: Date; generationCode: string | null; documentType: string | null; payloads: { payload: Prisma.JsonValue }[] };

/** El evento que informa estos documentos, transmitido ahora. Null si falta el responsable. */
async function eventFor(profile: FiscalProfile, ambiente: "00" | "01", codigoGeneracion: string, rows: EventDocument[], now: Date) {
  if (!profile.eventResponsibleName || !profile.eventResponsibleDocType || !profile.eventResponsibleDocNumber) {
    await queueDteAlert(db, { id: `contingency-blocked:${now.toISOString().slice(0, 10)}`, code: "CONTINGENCY_BLOCKED" });
    return null;
  }
  const outageStartedAt = new Date(Math.min(...rows.map((row) => emittedAt(row.payloads[0]?.payload, row.createdAt).getTime())));
  const payload = buildContingencia({
    ambiente, codigoGeneracion, transmittedAt: now, emisor: emisorOf(profile),
    responsible: { name: profile.eventResponsibleName, documentType: profile.eventResponsibleDocType, documentNumber: profile.eventResponsibleDocNumber },
    documents: rows.map((row) => ({ tipoDte: row.documentType ?? "", codigoGeneracion: row.generationCode ?? "" })),
    outageStartedAt, outageEndedAt: now, type: TIPO_CONTINGENCIA.MH_NO_DISPONIBLE,
  });
  return { payload, outageStartedAt };
}

/** Abre un lote con los documentos pendientes. Null si no hay nada que abrir o no se puede todavia. */
async function openBatch(profile: FiscalProfile, gateway: Gateway, access: Access, token: string, now: Date) {
  const ambiente = ambienteOf(access.environment);
  const rows = await candidates(ambiente, now, MAX_LOT);
  if (!rows.length) return null;
  const pending = await consultFirst(gateway, access, token, rows);
  if (!pending?.length) return null;

  const eventGenerationCode = newCodigoGeneracion();
  const event = await eventFor(profile, ambiente, eventGenerationCode, pending, now);
  if (!event) return null;
  const ids = pending.map((row) => row.id);
  try {
    return await db.$transaction(async (tx) => {
      const batch = await tx.dteContingencyBatch.create({
        data: {
          status: "EVENT_PENDING", eventGenerationCode, eventPayload: event.payload as unknown as Prisma.InputJsonValue,
          lotShipmentId: crypto.randomUUID().toUpperCase(), reasonType: TIPO_CONTINGENCIA.MH_NO_DISPONIBLE,
          outageStartedAt: event.outageStartedAt, outageEndedAt: now,
        },
      });
      const taken = await tx.invoiceDte.updateMany({ where: { id: { in: ids }, status: "CONTINGENCY_PENDING" }, data: { contingencyBatchId: batch.id } });
      // El evento lista exactamente estos documentos: si alguno cambio, no se abre.
      if (taken.count !== ids.length) throw new BatchRace();
      await queueDteAlert(tx, {
        id: `contingency:${batch.id}`, code: "CONTINGENCY_OPEN", orderNumber: pending.length === 1 ? pending[0].order.orderNumber : null,
        detail: `${pending.length} documento${pending.length === 1 ? "" : "s"} sin sello. Se transmiten solos cuando Hacienda responda.`,
      });
      return batch;
    });
  } catch (error) {
    // Otra ejecucion abrio un lote primero (indice parcial) o movio un documento.
    if (error instanceof BatchRace || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) return null;
    throw error;
  }
}

/**
 * Deja el evento listo para este intento. El lote casi siempre se abre con Hacienda todavia
 * caida, y el evento declara cuando se transmite y cuando termino la caida: un evento firmado
 * horas antes llegaria con esas fechas vencidas. Por eso, mientras no tenga sello, se rehace y
 * se vuelve a firmar en cada intento, con el mismo codigo, sumando los documentos que entraron
 * a contingencia entretanto (hasta llenar el lote).
 *
 * Si un intento anterior si llego y su respuesta se perdio, Hacienda rechazara este por
 * duplicado: el lote queda rechazado y sus documentos se informan en un evento nuevo.
 *
 * Devuelve el evento firmado, o null si no hay que enviar nada en esta pasada.
 */
async function refreshEvent(
  profile: FiscalProfile, gateway: Gateway, access: Access, token: string,
  batch: { id: string; eventGenerationCode: string }, now: Date,
): Promise<string | null> {
  const ambiente = ambienteOf(access.environment);
  const current = await batchRows(batch.id, "CONTINGENCY_PENDING");
  const room = MAX_LOT - current.length;
  const joining = room > 0 ? await consultFirst(gateway, access, token, await candidates(ambiente, now, room)) : [];
  if (joining?.length) {
    await db.invoiceDte.updateMany({ where: { id: { in: joining.map((row) => row.id) }, status: "CONTINGENCY_PENDING" }, data: { contingencyBatchId: batch.id } });
  }
  const rows = await batchRows(batch.id, "CONTINGENCY_PENDING");
  if (!rows.length) {
    // Todos aparecieron sellados al consultar: no queda nada que informar.
    await db.dteContingencyBatch.updateMany({ where: { id: batch.id, status: "EVENT_PENDING" }, data: { status: "PROCESSED" } });
    return null;
  }
  const event = await eventFor(profile, ambiente, batch.eventGenerationCode, rows, now);
  if (!event) return null;
  const signedEvent = await gateway.sign({ nit: access.nit, certPassword: access.certPassword, certificate: access.certificate, dteJson: event.payload as unknown as Record<string, unknown> });
  await db.dteContingencyBatch.update({
    where: { id: batch.id },
    data: { eventPayload: event.payload as unknown as Prisma.InputJsonValue, signedEvent, outageStartedAt: event.outageStartedAt, outageEndedAt: now },
  });
  return signedEvent;
}
class BatchRace extends Error {}

const batchRows = (batchId: string, status: InvoiceStatus) => db.invoiceDte.findMany({
  where: { contingencyBatchId: batchId, status },
  include: { payloads: { where: { kind: "CONTINGENCY" } } }, orderBy: { createdAt: "asc" },
});
type BatchRow = Awaited<ReturnType<typeof batchRows>>[number];

async function eachEvent(rows: { id: string }[], type: "contingency_event_result" | "contingency_lot_sent", detail: Prisma.InputJsonValue) {
  if (rows.length) await db.dteEvent.createMany({ data: rows.map((row) => ({ invoiceId: row.id, type, detail })) });
}

/** Cierra el lote cuando ya ningun documento suyo espera veredicto. */
async function closeIfSettled(batchId: string) {
  const waiting = await db.invoiceDte.count({ where: { contingencyBatchId: batchId, status: { in: IN_CONTINGENCY } } });
  if (!waiting) await db.dteContingencyBatch.updateMany({ where: { id: batchId, status: { in: LIVE_BATCH } }, data: { status: "PROCESSED" } });
}

/** Registra el veredicto de un documento de contingencia; un rechazo se contrasta antes con la consulta. */
async function settleContingency(gateway: Gateway, access: Access, token: string, row: BatchRow, result: Parameters<typeof settleDte>[1]) {
  const late = await sealBehindRejection(gateway, consultTarget(access, token, row), result);
  if (late) await settleDte(row, late, "reconcile_consulta", { from: IN_CONTINGENCY });
  else await settleDte(row, result, "contingency_lot_result", { from: IN_CONTINGENCY, via: "CONTINGENCY" });
}

/**
 * Un paso del proceso de contingencia. Idempotente: cada ejecucion avanza hasta donde Hacienda
 * responda y la siguiente continua desde ahi. Lanza si la firma o la autenticacion fallan;
 * quien llama lo registra.
 */
export async function drainContingency(profile: FiscalProfile, gateway: Gateway, now = new Date()): Promise<void> {
  const waiting = await db.invoiceDte.count({ where: { status: { in: IN_CONTINGENCY } } });
  if (!waiting && !(await db.dteContingencyBatch.count({ where: { status: { in: LIVE_BATCH } } }))) return;

  const access = dteAccess(profile);
  const ambiente = ambienteOf(access.environment);
  const token = await gateway.token(access.auth);
  let batch = await db.dteContingencyBatch.findFirst({ where: { status: { in: LIVE_BATCH } } })
    ?? await openBatch(profile, gateway, access, token, now);
  if (!batch) return;
  // El evento se firmo para un ambiente: nunca se transmite a otro.
  if ((batch.eventPayload as { identificacion?: { ambiente?: string } }).identificacion?.ambiente !== ambiente) return;

  const claimed = await db.dteContingencyBatch.updateMany({
    where: { id: batch.id, status: { in: LIVE_BATCH }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return;
  const batchId = batch.id;
  try {
    if (batch.status === "EVENT_PENDING") {
      const signedEvent = await refreshEvent(profile, gateway, access, token, batch, now);
      if (!signedEvent) return;
      const rows = await batchRows(batchId, "CONTINGENCY_PENDING");
      const result = await gateway.contingencyEvent({ environment: access.environment, token, nit: access.nit, documento: signedEvent });
      const message = [result.mensaje, ...(result.observaciones ?? [])].filter(Boolean).join(" · ").slice(0, 500) || null;
      await eachEvent(rows, "contingency_event_result", { outcome: result.outcome, estado: result.estado ?? null, mensaje: message, evento: batch.eventGenerationCode });
      if (result.outcome === "unreachable") return;
      if (result.outcome === "rejected") {
        // Los documentos siguen pendientes; pasado un tiempo se informan en un evento nuevo.
        await db.$transaction(async (tx) => {
          await tx.dteContingencyBatch.update({ where: { id: batchId }, data: { status: "REJECTED", lastMessage: message } });
          await queueDteAlert(tx, { id: `contingency-event-rejected:${batchId}`, code: "CONTINGENCY_EVENT_REJECTED", detail: message });
        });
        return;
      }
      await db.$transaction(async (tx) => {
        await tx.dteContingencyBatch.update({ where: { id: batchId }, data: { status: "LOT_PENDING", eventSeal: result.selloRecibido ?? null, eventSealedAt: now, lastMessage: message } });
        await tx.invoiceDte.updateMany({ where: { contingencyBatchId: batchId, status: "CONTINGENCY_PENDING" }, data: { status: "CONTINGENCY_NOTIFIED" } });
      });
      batch = { ...batch, status: "LOT_PENDING" };
    }

    if (batch.status === "LOT_PENDING") {
      const rows = await batchRows(batchId, "CONTINGENCY_NOTIFIED");
      const documentos: string[] = [];
      for (const row of rows) {
        const payload = row.payloads[0];
        if (!payload || !row.generationCode || !row.documentType || !row.schemaVersion) throw new DteBuildError("contingency document is incomplete");
        let documento = payload.signedDocument;
        if (!documento) {
          documento = await gateway.sign({ nit: access.nit, certPassword: access.certPassword, certificate: access.certificate, dteJson: payload.payload as Record<string, unknown> });
          await db.dtePayload.update({ where: { id: payload.id }, data: { signedDocument: documento, signedAt: new Date() } });
        }
        documentos.push(documento);
      }
      if (rows.length === 1) {
        // Un documento solo va por la recepcion normal, con su politica de consulta y reenvio.
        const [row] = rows;
        const target = consultTarget(access, token, row);
        const result = await gateway.transmit({
          ...target, version: row.schemaVersion ?? 0, documento: documentos[0],
          refreshToken: () => gateway.token({ ...access.auth, forceRefresh: true }),
        });
        await eachEvent(rows, "contingency_lot_sent", { modo: "uno", outcome: result.outcome });
        if (result.outcome === "unreachable") return;
        await settleContingency(gateway, access, token, row, result);
      } else if (rows.length > 1) {
        const lot = await gateway.lot({
          environment: access.environment, token, nitEmisor: access.nit, idEnvio: batch.lotShipmentId ?? "", version: LOT_VERSION, documentos,
        });
        if (lot.outcome === "unreachable") return;
        if (lot.outcome !== "received" || !lot.codigoLote) {
          const message = (lot.descripcionMsg ?? lot.estado ?? "Lote rechazado").slice(0, 500);
          await db.dteContingencyBatch.update({ where: { id: batchId }, data: { lastMessage: message } });
          await queueDteAlert(db, { id: `contingency-lot-rejected:${batchId}`, code: "CONTINGENCY_LOT_REJECTED", detail: message });
          return;
        }
        await db.dteContingencyBatch.update({ where: { id: batchId }, data: { status: "LOT_RECEIVED", lotCode: lot.codigoLote, lastMessage: lot.descripcionMsg ?? null } });
        await eachEvent(rows, "contingency_lot_sent", { modo: "lote", codigoLote: lot.codigoLote });
        batch = { ...batch, status: "LOT_RECEIVED", lotCode: lot.codigoLote };
      }
    }

    if (batch.status === "LOT_RECEIVED" && batch.lotCode) {
      // Hacienda procesa el lote en minutos: sin resultado todavia, se consulta en la proxima pasada.
      const results = await gateway.consultLot({ environment: access.environment, token, codigoLote: batch.lotCode });
      if (!results) return;
      for (const row of await batchRows(batchId, "CONTINGENCY_NOTIFIED")) {
        const result = results.get((row.generationCode ?? "").toUpperCase());
        if (result && result.outcome !== "unreachable") await settleContingency(gateway, access, token, row, result);
      }
    }
    await closeIfSettled(batchId);
  } finally {
    await db.dteContingencyBatch.updateMany({ where: { id: batchId }, data: { lockedUntil: null } });
  }
}

/**
 * Un documento recien rechazado tras mas de un envio puede estar sellado en Hacienda (el
 * rechazo fue por duplicado y la consulta de ese momento fallo). Se consulta durante media
 * hora; si aparece el sello, el documento se recupera en vez de quedar como rechazado.
 */
export async function recoverLateSeals(profile: FiscalProfile, gateway: Gateway, now = new Date(), limit = 5): Promise<number> {
  const access = dteAccess(profile);
  const rows = await db.invoiceDte.findMany({
    where: {
      status: "REJECTED", kind: { in: CONTINGENCY_KINDS }, environment: ambienteOf(access.environment), supersededAt: null,
      updatedAt: { gt: new Date(now.getTime() - LATE_SEAL_WINDOW_MS) },
      OR: [{ attempts: { gt: 1 } }, { contingencyBatchId: { not: null } }],
    },
    orderBy: { updatedAt: "asc" }, take: limit,
  });
  if (!rows.length) return 0;
  const token = await gateway.token(access.auth);
  let recovered = 0;
  for (const row of rows) {
    if (!row.generationCode || !row.documentType) continue;
    const known = await gateway.consult(consultTarget(access, token, row));
    if (!known?.selloRecibido) continue;
    try {
      if (await settleDte(row, known, "reconcile_consulta", { from: ["REJECTED"] })) recovered += 1;
    } catch (error) {
      // Una reversion nueva ya ocupa su lugar (indice parcial): se deja como esta.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    }
  }
  return recovered;
}
