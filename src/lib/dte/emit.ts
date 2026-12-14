import "server-only";
import { Prisma, type DteKind, type DtePayloadKind, type FiscalProfile, type InvoiceStatus } from "@prisma/client";
import { db } from "../db";
import { logError, observeOperation } from "../logger";
import { queueDteAlert } from "./alerts";
import { OperationalError } from "../operational-error";
import { buildCcf } from "./builders/ccf";
import { buildFactura, type FacturaLine } from "./builders/factura";
import { DteBuildError, type DteEmisor } from "./builders/common";
import { FORMA_PAGO, SCHEMA_VERSION, TIPO_DTE } from "./catalogs/codes";
import { ambienteOf, dteError, dteMode, type DteEnvironment } from "./config";
import { unsealDteCertificate } from "./certificate";
import { unsealDteCredentials } from "./credentials";
import type { DteEventType } from "./events";
import { dteGateway, type DteGateway } from "./gateway";
import { buildNumeroControl, newCodigoGeneracion } from "./numero-control";
import { nextCorrelative } from "./sequence";
import { parseMhDateTime } from "./sv-time";
import type { DteReceptionResult } from "./transmit";

/**
 * Emision del DTE de una orden pagada.
 *
 * `ensureOrderDte` es idempotente y nunca lanza: corre despues de confirmar el pago y un
 * fallo fiscal no puede afectar la respuesta al proveedor de pagos ni el estado de la orden.
 * Lo que quede a medias lo retoma `runDteMaintenance` (maintenance.ts) desde el cron.
 *
 * Garantias:
 * - Una sola venta viva por orden (indice parcial en la base).
 * - Codigo de generacion y numero de control se asignan una vez, al crear el borrador.
 * - El JSON y su firma son de escritura unica: reintentar reenvia exactamente lo mismo.
 * - Antes de retransmitir un documento que ya salio, se consulta a Hacienda si lo recibio.
 */

/** Tiempo tras el cual un intento sin terminar se considera abandonado y puede retomarse. */
export const LEASE_MS = 2 * 60_000;
/** Cadencia del cron. Una orden pagada más nueva todavía puede emitir sola. */
export const DTE_SWEEP_MS = 5 * 60_000;

export function dteSweepCutoff(now = Date.now()) {
  return new Date(now - DTE_SWEEP_MS);
}
export const IN_FLIGHT: InvoiceStatus[] = ["DRAFT", "SIGNING", "TRANSMITTING"];
export const PAID_ORDER_STATUSES = ["PAID_PENDING_SHIPMENT", "SHIPPED", "DELIVERED"] as const;

/**
 * Wompi no distingue debito de credito en lo que guardamos: se declara tarjeta de credito.
 * Pendiente de ratificar con el contador (docs/dte/README.md).
 */
const CARD_PAYMENT_CODE = FORMA_PAGO.TARJETA_CREDITO;

const orderInclude = {
  items: true, payment: true, fiscalData: true,
  invoices: { where: { kind: "SALE", status: { not: "VOIDED" }, supersededAt: null }, include: { payloads: true } },
} satisfies Prisma.OrderInclude;
type OrderForDte = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

export function emisorOf(profile: FiscalProfile): DteEmisor {
  return {
    legalName: profile.legalName, tradeName: profile.tradeName, nit: profile.nit, nrc: profile.nrc,
    activityCode: profile.activityCode, activityDescription: profile.activityDescription,
    departamento: profile.departamento, municipio: profile.municipio, distrito: profile.distrito,
    addressLine: profile.addressLine, phone: profile.phone, email: profile.email,
    establishmentCode: profile.establishmentCode, pointOfSaleCode: profile.pointOfSaleCode,
  };
}

export const environmentOf = (profile: FiscalProfile): DteEnvironment => profile.environment === "production" ? "production" : "test";

/** Datos de relleno que el checkout pone cuando el perfil del cliente esta incompleto. */
const placeholder = (value: string) => ["Cliente", "00000000"].includes(value.trim());

function facturaLines(order: OrderForDte): FacturaLine[] {
  if (order.items.some((item) => item.taxTreatment !== "GRAVADO")) throw new DteBuildError("only taxed items are supported");
  const lines: FacturaLine[] = order.items.map((item) => ({
    code: item.skuSnapshot, description: item.productNameSnapshot, quantity: item.quantity,
    unitPriceCents: item.unitPriceCents, lineTotalCents: item.lineTotalCents, kind: "goods",
  }));
  if (order.shippingCents > 0) {
    lines.push({ code: "ENVIO", description: "Envío a domicilio", quantity: 1, unitPriceCents: order.shippingCents, lineTotalCents: order.shippingCents, kind: "service" });
  }
  return lines;
}

export async function dteEvent(tx: Prisma.TransactionClient | typeof db, invoiceId: string, type: DteEventType, detail?: Prisma.InputJsonValue) {
  await tx.dteEvent.create({ data: { invoiceId, type, ...(detail === undefined ? {} : { detail }) } });
}

/** Crea el borrador con su correlativo y su JSON. Null si otra ejecucion lo creo primero. */
async function createDraft(order: OrderForDte, profile: FiscalProfile) {
  const requested = order.fiscalData?.requestedDocumentType ?? TIPO_DTE.FACTURA;
  if (requested !== TIPO_DTE.FACTURA && requested !== TIPO_DTE.CCF) throw new DteBuildError("document type not supported");
  const environment = environmentOf(profile);
  const emisor = emisorOf(profile);
  try {
    return await db.$transaction(async (tx) => {
      // La corrección fiscal bloquea la misma fila. Releer aquí usa el dato ya confirmado.
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      const fiscal = await tx.orderFiscalData.findUnique({ where: { orderId: order.id } });
      const correlative = await nextCorrelative(tx, {
        documentType: requested, establishmentCode: profile.establishmentCode, pointOfSaleCode: profile.pointOfSaleCode,
      });
      const numeroControl = buildNumeroControl({ tipoDte: requested, establishmentCode: profile.establishmentCode, pointOfSaleCode: profile.pointOfSaleCode, correlative });
      const codigoGeneracion = newCodigoGeneracion();
      const receiverName = fiscal?.receiverName ?? (placeholder(order.customerName) ? null : order.customerName);
      const phone = fiscal?.phone ?? (placeholder(order.customerPhone) ? null : order.customerPhone);
      const email = fiscal?.email ?? order.customerEmail;
      const address = fiscal?.departamento && fiscal.municipio && fiscal.distrito && fiscal.addressLine
        ? { departamento: fiscal.departamento, municipio: fiscal.municipio, distrito: fiscal.distrito, complemento: fiscal.addressLine }
        : null;
      const shared = {
        ambiente: ambienteOf(environment), numeroControl, codigoGeneracion, issuedAt: new Date(), emisor,
        lines: facturaLines(order),
        totalCents: order.totalCents,
        payment: { code: CARD_PAYMENT_CODE, reference: order.payment?.externalPaymentId ?? order.orderNumber },
      };
      let payload: object;
      if (requested === TIPO_DTE.CCF) {
        // El checkout valida estos datos; si faltan, la orden no puede salir como credito fiscal.
        if (!fiscal?.receiverDocument || !fiscal.receiverNrc || !receiverName || !fiscal.activityCode || !fiscal.activityDescription || !address) {
          throw new DteBuildError("taxpayer data is incomplete for a CCF");
        }
        payload = buildCcf({
          ...shared,
          receptor: {
            nit: fiscal.receiverDocument, nrc: fiscal.receiverNrc, name: receiverName,
            activityCode: fiscal.activityCode, activityDescription: fiscal.activityDescription, address, phone, email,
          },
        });
      } else {
        payload = buildFactura({
          ...shared,
          receptor: { name: receiverName, documentType: fiscal?.receiverDocumentType ?? null, document: fiscal?.receiverDocument ?? null, phone, email, address },
        });
      }
      const invoice = await tx.invoiceDte.create({
        data: {
          orderId: order.id, kind: "SALE", status: "DRAFT", documentType: requested, schemaVersion: SCHEMA_VERSION[requested],
          environment: ambienteOf(environment), generationCode: codigoGeneracion, controlNumber: numeroControl,
          totalCents: order.totalCents, receiverName, receiverDocument: fiscal?.receiverDocument ?? null,
          receiverEmail: fiscal?.email ?? order.customerEmail,
          payloads: { create: { kind: "ORIGINAL", payload: payload as unknown as Prisma.InputJsonValue } },
        },
      });
      await dteEvent(tx, invoice.id, "created", { numeroControl });
      return invoice.id;
    });
  } catch (error) {
    // El indice parcial rechazo una segunda venta viva: otra ejecucion gano la carrera.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

/**
 * Toma el documento para trabajarlo. Devuelve false si esta terminado o si otra ejecucion
 * lo tiene (un intento reciente sin terminar).
 */
async function claim(invoiceId: string) {
  const taken = await db.invoiceDte.updateMany({
    where: {
      id: invoiceId, status: { in: IN_FLIGHT },
      OR: [{ attemptedAt: null }, { attemptedAt: { lt: new Date(Date.now() - LEASE_MS) } }],
    },
    data: { attemptedAt: new Date(), attempts: { increment: 1 }, lastErrorCode: null },
  });
  return taken.count === 1;
}

function verdictJson(result: DteReceptionResult, via: DtePayloadKind): Prisma.InputJsonValue {
  return {
    outcome: result.outcome, estado: result.estado ?? null, codigoMsg: result.codigoMsg ?? null,
    descripcionMsg: result.descripcionMsg ?? null, observaciones: result.observaciones ?? [],
    fhProcesamiento: result.fhProcesamiento ?? null, attempts: result.attempts,
    // Cual de los dos JSON firmados sello Hacienda: el normal o su variante de contingencia.
    via,
  };
}

export type SettleInput = { id: string; kind: DteKind; relatedInvoiceId: string | null };
export type SettleSource = "transmit_result" | "reconcile_consulta" | "contingency_lot_result";

/**
 * Registra el veredicto de Hacienda. Solo cambia un documento que siga en uno de los estados
 * `from`: un sello ya registrado nunca se pisa. Devuelve true si el documento quedo sellado
 * por esta llamada.
 */
export async function settleDte(
  invoice: SettleInput, result: DteReceptionResult, source: SettleSource,
  options: { from?: InvoiceStatus[]; via?: DtePayloadKind } = {},
): Promise<boolean> {
  const from = options.from ?? IN_FLIGHT;
  const via = options.via ?? "ORIGINAL";
  const sealed = result.outcome === "processed" || result.outcome === "processed_with_observations";
  return db.$transaction(async (tx) => {
    const updated = await tx.invoiceDte.updateMany({
      where: { id: invoice.id, status: { in: from } },
      data: sealed
        ? {
            status: result.outcome === "processed" ? "ISSUED" : "ISSUED_WITH_OBSERVATIONS",
            receptionSeal: result.selloRecibido ?? null,
            issuedAt: parseMhDateTime(result.fhProcesamiento) ?? new Date(),
            mhResponse: verdictJson(result, via), errorMessage: null, lastErrorCode: null,
          }
        : result.outcome === "rejected"
          ? { status: "REJECTED", mhResponse: verdictJson(result, via), errorMessage: (result.descripcionMsg ?? "RECHAZADO").slice(0, 500), lastErrorCode: "PROVIDER_REJECTED" }
          // Sin respuesta: queda en vuelo para que el cron consulte y reintente.
          : { status: "TRANSMITTING", mhResponse: verdictJson(result, via), lastErrorCode: "PROVIDER_UNAVAILABLE" },
    });
    if (!updated.count) return false;
    await dteEvent(tx, invoice.id, source, verdictJson(result, via));
    if (result.outcome === "rejected") {
      const row = await tx.invoiceDte.findUnique({ where: { id: invoice.id }, select: { order: { select: { orderNumber: true } } } });
      await queueDteAlert(tx, {
        id: `rejected:${invoice.id}`, code: "DTE_REJECTED", orderNumber: row?.order.orderNumber ?? null,
        detail: `${invoice.kind}: ${result.codigoMsg ?? ""} ${result.descripcionMsg ?? ""}`.trim(),
      });
    }
    if (invoice.kind !== "INVALIDATION" || !invoice.relatedInvoiceId || result.outcome === "unreachable") return sealed;
    // La invalidacion decide la suerte del documento original: sellada lo anula; rechazada
    // lo deja como estaba, porque para Hacienda conserva su validez.
    const target = await tx.invoiceDte.findUnique({ where: { id: invoice.relatedInvoiceId }, select: { status: true, statusBeforeVoid: true } });
    if (target?.status !== "VOID_PENDING") return sealed;
    await tx.invoiceDte.update({
      where: { id: invoice.relatedInvoiceId },
      data: sealed ? { status: "VOIDED" } : { status: target.statusBeforeVoid ?? "ISSUED", statusBeforeVoid: null },
    });
    await dteEvent(tx, invoice.relatedInvoiceId, "void_result", { outcome: result.outcome, invalidationId: invoice.id });
    return sealed;
  });
}

/**
 * Un rechazo sobre un documento que ya se habia enviado antes puede ser solo "duplicado": el
 * primer envio si llego y Hacienda lo sello. Antes de darlo por rechazado se consulta; el
 * sello, si existe, manda.
 */
export async function sealBehindRejection(
  gateway: DteGateway, target: Parameters<DteGateway["consult"]>[0], result: DteReceptionResult,
): Promise<DteReceptionResult | null> {
  if (result.outcome !== "rejected") return null;
  const known = await gateway.consult(target);
  return known?.selloRecibido ? known : null;
}

/** Credenciales y destino de las llamadas a Hacienda para el perfil vigente. */
export function dteAccess(profile: FiscalProfile) {
  const environment = environmentOf(profile);
  const credentials = unsealDteCredentials(profile.encryptedCredentials);
  const nit = profile.nit.replace(/\D/g, "");
  return {
    environment, nit, certPassword: credentials.certPassword,
    certificate: profile.encryptedCertificate ? unsealDteCertificate(profile.encryptedCertificate) : null,
    auth: { environment, nit, apiPassword: credentials.apiPassword, revision: profile.credentialRevision },
  };
}

async function work(invoiceId: string, profile: FiscalProfile, gateway: DteGateway) {
  if (!(await claim(invoiceId))) return;
  const invoice = await db.invoiceDte.findUniqueOrThrow({ where: { id: invoiceId }, include: { payloads: { where: { kind: "ORIGINAL" } } } });
  const payload = invoice.payloads[0];
  if (!payload || !invoice.generationCode || !invoice.schemaVersion) throw dteError();
  if (invoice.kind !== "INVALIDATION" && !invoice.documentType) throw dteError();
  // El documento se firmo para un ambiente: nunca se transmite a otro.
  const environment = environmentOf(profile);
  if (invoice.environment !== ambienteOf(environment)) throw dteError();

  const { auth, certPassword, certificate } = dteAccess(profile);

  let documento = payload.signedDocument;
  if (!documento) {
    await db.invoiceDte.update({ where: { id: invoiceId }, data: { status: "SIGNING" } });
    try {
      documento = await gateway.sign({ nit: auth.nit, certPassword, certificate, dteJson: payload.payload as Record<string, unknown> });
    } catch (error) {
      await dteEvent(db, invoiceId, "sign_failed", { code: error instanceof OperationalError ? error.code : "INTERNAL_ERROR" });
      throw error;
    }
    await db.dtePayload.update({ where: { id: payload.id }, data: { signedDocument: documento, signedAt: new Date() } });
    await dteEvent(db, invoiceId, "signed");
  }

  const token = await gateway.token(auth);
  const alreadySent = invoice.status === "TRANSMITTING";
  await db.invoiceDte.update({ where: { id: invoiceId }, data: { status: "TRANSMITTING" } });
  if (invoice.kind === "INVALIDATION") {
    // El evento se reenvia tal cual, con su mismo codigo: Hacienda no ofrece consulta de eventos.
    await settleDte(invoice, await gateway.invalidate({ environment, token, version: invoice.schemaVersion, documento }), "transmit_result");
    return;
  }
  // Factura, CCF, nota de credito y Evento de Retorno (CAT-002 codigo 18) entran por recepcion.
  const target = { environment, nitEmisor: auth.nit, tipoDte: invoice.documentType ?? "", codigoGeneracion: invoice.generationCode };
  if (alreadySent) {
    // Un intento anterior pudo haber llegado: preguntar antes de volver a enviar.
    const known = await gateway.consult({ ...target, token });
    if (known?.selloRecibido) { await settleDte(invoice, known, "reconcile_consulta"); return; }
  }
  const result = await gateway.transmit({
    ...target, token, version: invoice.schemaVersion, documento,
    refreshToken: () => gateway.token({ ...auth, forceRefresh: true }),
  });
  // Reenviado al menos una vez: un rechazo puede esconder el sello del primer envio.
  const late = alreadySent || result.attempts > 1 ? await sealBehindRejection(gateway, { ...target, token }, result) : null;
  if (late) await settleDte(invoice, late, "reconcile_consulta");
  else await settleDte(invoice, result, "transmit_result");
}

async function fail(invoiceId: string | null, error: unknown) {
  await logError({ context: "dte_issue", outcome: "failed" }, error);
  if (!invoiceId) return;
  const code = error instanceof OperationalError ? error.code : error instanceof DteBuildError ? "CONFIG_INVALID" : "PROVIDER_UNAVAILABLE";
  try {
    await db.invoiceDte.updateMany({ where: { id: invoiceId, status: { in: IN_FLIGHT } }, data: { lastErrorCode: code } });
  } catch { /* El cron vuelve a intentarlo. */ }
}

/** `gateway` solo para la herramienta de pruebas minimas (ver `test-suite.ts`). */
export async function ensureOrderDte(orderNumber: string, options: { gateway?: DteGateway } = {}): Promise<void> {
  let invoiceId: string | null = null;
  try {
    if (dteMode() === "manual") return;
    await observeOperation("dte_issue", async () => {
      const order = await db.order.findUnique({ where: { orderNumber }, include: orderInclude });
      if (!order || order.payment?.status !== "PAID" || !(PAID_ORDER_STATUSES as readonly string[]).includes(order.status)) return;
      const profile = await db.fiscalProfile.findUnique({ where: { id: "default" } });
      if (!profile) throw dteError("CONFIG_MISSING");
      // Sin fecha de arranque, o con una orden anterior a ella, no se emite: el historial
      // previo a la puesta en marcha se resolvio por otra via.
      if (!profile.issueOrdersPaidFrom || !order.paidAt || order.paidAt < profile.issueOrdersPaidFrom) return;

      invoiceId = order.invoices[0]?.id ?? await createDraft(order, profile);
      if (!invoiceId) return;
      await work(invoiceId, profile, options.gateway ?? await dteGateway());
    });
  } catch (error) {
    try { await fail(invoiceId, error); } catch { /* Nunca hacia el camino de pago. */ }
  }
}

/**
 * Retoma un documento que no es la venta de una orden: una invalidacion, nota de credito o
 * retorno ya creado por `createReversalDraft`. Igual que `ensureOrderDte`, nunca lanza.
 */
export async function resumeDte(invoiceId: string): Promise<void> {
  try {
    if (dteMode() === "manual") return;
    await observeOperation("dte_issue", async () => {
      const profile = await db.fiscalProfile.findUnique({ where: { id: "default" } });
      if (!profile) throw dteError("CONFIG_MISSING");
      await work(invoiceId, profile, await dteGateway());
    });
  } catch (error) {
    try { await fail(invoiceId, error); } catch { /* Nunca hacia quien llama. */ }
  }
}
