import "server-only";
import { Prisma, type DteKind, type FiscalProfile, type InvoiceStatus } from "@prisma/client";
import { db } from "../db";
import { logError, observeOperation } from "../logger";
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
 * Lo que quede a medias lo retoma `runDteMaintenance` desde el cron.
 *
 * Garantias:
 * - Una sola venta viva por orden (indice parcial en la base).
 * - Codigo de generacion y numero de control se asignan una vez, al crear el borrador.
 * - El JSON y su firma son de escritura unica: reintentar reenvia exactamente lo mismo.
 * - Antes de retransmitir un documento que ya salio, se consulta a Hacienda si lo recibio.
 */

/** Tiempo tras el cual un intento sin terminar se considera abandonado y puede retomarse. */
const LEASE_MS = 2 * 60_000;
const IN_FLIGHT: InvoiceStatus[] = ["DRAFT", "SIGNING", "TRANSMITTING"];
const PAID_ORDER_STATUSES = ["PAID_PENDING_SHIPMENT", "SHIPPED", "DELIVERED"] as const;

/**
 * Wompi no distingue debito de credito en lo que guardamos: se declara tarjeta de credito.
 * Pendiente de ratificar con el contador (docs/dte/README.md).
 */
const CARD_PAYMENT_CODE = FORMA_PAGO.TARJETA_CREDITO;

const orderInclude = {
  items: true, payment: true, fiscalData: true,
  invoices: { where: { kind: "SALE", status: { not: "VOIDED" } }, include: { payloads: true } },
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
  const fiscal = order.fiscalData;
  try {
    return await db.$transaction(async (tx) => {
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

function verdictJson(result: DteReceptionResult): Prisma.InputJsonValue {
  return {
    outcome: result.outcome, estado: result.estado ?? null, codigoMsg: result.codigoMsg ?? null,
    descripcionMsg: result.descripcionMsg ?? null, observaciones: result.observaciones ?? [],
    fhProcesamiento: result.fhProcesamiento ?? null, attempts: result.attempts,
  };
}

type Settled = { id: string; kind: DteKind; relatedInvoiceId: string | null };

async function settle(invoice: Settled, result: DteReceptionResult, source: "transmit_result" | "reconcile_consulta") {
  const sealed = result.outcome === "processed" || result.outcome === "processed_with_observations";
  await db.$transaction(async (tx) => {
    // Solo un documento en vuelo cambia de estado: un sello ya registrado no se pisa.
    const updated = await tx.invoiceDte.updateMany({
      where: { id: invoice.id, status: { in: IN_FLIGHT } },
      data: sealed
        ? {
            status: result.outcome === "processed" ? "ISSUED" : "ISSUED_WITH_OBSERVATIONS",
            receptionSeal: result.selloRecibido ?? null,
            issuedAt: parseMhDateTime(result.fhProcesamiento) ?? new Date(),
            mhResponse: verdictJson(result), errorMessage: null, lastErrorCode: null,
          }
        : result.outcome === "rejected"
          ? { status: "REJECTED", mhResponse: verdictJson(result), errorMessage: (result.descripcionMsg ?? "RECHAZADO").slice(0, 500), lastErrorCode: "PROVIDER_REJECTED" }
          // Sin respuesta: queda en vuelo para que el cron consulte y reintente.
          : { status: "TRANSMITTING", mhResponse: verdictJson(result), lastErrorCode: "PROVIDER_UNAVAILABLE" },
    });
    if (!updated.count) return;
    await dteEvent(tx, invoice.id, source, verdictJson(result));
    if (invoice.kind !== "INVALIDATION" || !invoice.relatedInvoiceId || result.outcome === "unreachable") return;
    // La invalidacion decide la suerte del documento original: sellada lo anula; rechazada
    // lo deja como estaba, porque para Hacienda conserva su validez.
    const target = await tx.invoiceDte.findUnique({ where: { id: invoice.relatedInvoiceId }, select: { status: true, statusBeforeVoid: true } });
    if (target?.status !== "VOID_PENDING") return;
    await tx.invoiceDte.update({
      where: { id: invoice.relatedInvoiceId },
      data: sealed ? { status: "VOIDED" } : { status: target.statusBeforeVoid ?? "ISSUED", statusBeforeVoid: null },
    });
    await dteEvent(tx, invoice.relatedInvoiceId, "void_result", { outcome: result.outcome, invalidationId: invoice.id });
  });
  return sealed;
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

  const credentials = unsealDteCredentials(profile.encryptedCredentials);
  const auth = { environment, nit: profile.nit.replace(/\D/g, ""), apiPassword: credentials.apiPassword, revision: profile.credentialRevision };
  
  let documento = payload.signedDocument;
  if (!documento) {
    await db.invoiceDte.update({ where: { id: invoiceId }, data: { status: "SIGNING" } });
    try {
      documento = await gateway.sign({
        nit: auth.nit, certPassword: credentials.certPassword, dteJson: payload.payload as Record<string, unknown>,
        certificate: profile.encryptedCertificate ? unsealDteCertificate(profile.encryptedCertificate) : null,
      });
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
    await settle(invoice, await gateway.invalidate({ environment, token, version: invoice.schemaVersion, documento }), "transmit_result");
    return;
  }
  // Factura, CCF, nota de credito y Evento de Retorno (CAT-002 codigo 18) entran por recepcion.
  const target = { environment, nitEmisor: auth.nit, tipoDte: invoice.documentType ?? "", codigoGeneracion: invoice.generationCode };
  if (alreadySent) {
    // Un intento anterior pudo haber llegado: preguntar antes de volver a enviar.
    const known = await gateway.consult({ ...target, token });
    if (known?.selloRecibido) { await settle(invoice, known, "reconcile_consulta"); return; }
  }
  const result = await gateway.transmit({
    ...target, token, version: invoice.schemaVersion, documento,
    refreshToken: () => gateway.token({ ...auth, forceRefresh: true }),
  });
  await settle(invoice, result, "transmit_result");
}

async function fail(invoiceId: string | null, error: unknown) {
  await logError({ context: "dte_issue", outcome: "failed" }, error);
  if (!invoiceId) return;
  const code = error instanceof OperationalError ? error.code : error instanceof DteBuildError ? "CONFIG_INVALID" : "PROVIDER_UNAVAILABLE";
  try {
    await db.invoiceDte.updateMany({ where: { id: invoiceId, status: { in: IN_FLIGHT } }, data: { lastErrorCode: code } });
  } catch { /* El cron vuelve a intentarlo. */ }
}

export async function ensureOrderDte(orderNumber: string): Promise<void> {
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
      await work(invoiceId, profile, await dteGateway());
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

/**
 * Barrido del cron: retoma documentos en vuelo cuyo intento caduco y ordenes pagadas que
 * quedaron sin documento (por ejemplo, si el proceso murio justo despues del pago).
 */
export async function runDteMaintenance(limit = 5): Promise<void> {
  try {
    if (dteMode() === "manual") return;
    const profile = await db.fiscalProfile.findUnique({ where: { id: "default" }, select: { issueOrdersPaidFrom: true } });
    const stale = new Date(Date.now() - LEASE_MS);
    const pending = await db.invoiceDte.findMany({
      where: { status: { in: IN_FLIGHT }, OR: [{ attemptedAt: null }, { attemptedAt: { lt: stale } }] },
      select: { id: true, kind: true, order: { select: { orderNumber: true } } }, orderBy: { attemptedAt: "asc" }, take: limit,
    });
    // Una reversion pendiente se termina aunque la emision de ventas este detenida.
    for (const row of pending) if (row.kind !== "SALE") await resumeDte(row.id);
    if (!profile?.issueOrdersPaidFrom) return;
    const missing = await db.order.findMany({
      where: {
        status: { in: [...PAID_ORDER_STATUSES] }, payment: { status: "PAID" }, paidAt: { gte: profile.issueOrdersPaidFrom, lt: stale },
        invoices: { none: { kind: "SALE" } },
      },
      select: { orderNumber: true }, orderBy: { paidAt: "asc" }, take: limit,
    });
    const sales = pending.filter((row) => row.kind === "SALE").map((row) => row.order.orderNumber);
    for (const orderNumber of new Set([...sales, ...missing.map((row) => row.orderNumber)])) {
      await ensureOrderDte(orderNumber);
    }
  } catch (error) {
    await logError({ context: "dte_reconcile", outcome: "failed" }, error);
  }
}
