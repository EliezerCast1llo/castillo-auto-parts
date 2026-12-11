import "server-only";
import type { FiscalProfile, InvoiceDte, Prisma } from "@prisma/client";
import { db } from "../db";
import { dteMode } from "./config";
import { drainContingency, markContingency } from "./contingency";
import { ensureOrderDte, environmentOf, resumeDte } from "./emit";
import { dteGateway, type DteGateway } from "./gateway";
import { createReversalDraft, type FiscalReversalAction } from "./reversal";
import {
  CONTINGENCY_GROUP, MINIMUM_TESTS, TEST_SUITE_PREFIX, syntheticFacturaReceptor, syntheticLines, type TestSuiteKind,
} from "./test-suite-data";

/**
 * Pruebas minimas para la acreditacion (Manual Funcional v2.0, seccion XXIV), solo en el
 * ambiente de pruebas (00).
 *
 * Crea ordenes sinteticas (numero `PRUEBA-MH-…`, ya entregadas, sin cliente) y las emite por la
 * misma ruta que una venta real: `ensureOrderDte`, `createReversalDraft` + `resumeDte` y la
 * contingencia del cron. Solo cuentan los documentos con sello, como en Hacienda, y cada
 * corrida completa lo que falta: se puede interrumpir y volver a correr.
 */

export class TestSuiteError extends Error {
  constructor(readonly code: "not_test_environment" | "manual_mode" | "profile_incomplete" | "too_many_rejections", detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "TestSuiteError";
  }
}

type Progress = Record<TestSuiteKind, number>;
export type TestSuiteRow = {
  orderNumber: string; tipo: string; estado: string; numeroControl: string | null; codigoGeneracion: string | null; sello: string | null;
  fecha: string; mensaje: string | null;
};
type Log = (line: string) => void;

const ofSuite = { order: { orderNumber: { startsWith: TEST_SUITE_PREFIX } } } satisfies Prisma.InvoiceDteWhereInput;
const SEALED_SALE = { receptionSeal: { not: null }, supersededAt: null } satisfies Prisma.InvoiceDteWhereInput;
/** Rechazos seguidos tras los que se detiene: algo en los datos o el perfil esta mal. */
const MAX_REJECTIONS_IN_A_ROW = 3;

export async function testSuiteProgress(): Promise<Progress> {
  const count = (where: Prisma.InvoiceDteWhereInput) => db.invoiceDte.count({ where: { ...ofSuite, ...where } });
  const [factura, ccf, notaCredito, invalidacion, retorno, contingencia] = await Promise.all([
    count({ kind: "SALE", documentType: "01", ...SEALED_SALE }),
    count({ kind: "SALE", documentType: "03", ...SEALED_SALE }),
    count({ kind: "CREDIT_NOTE", receptionSeal: { not: null } }),
    count({ kind: "INVALIDATION", receptionSeal: { not: null } }),
    count({ kind: "RETURN_EVENT", receptionSeal: { not: null } }),
    db.dteContingencyBatch.count({ where: { eventSeal: { not: null }, invoices: { some: ofSuite } } }),
  ]);
  return { factura, ccf, notaCredito, invalidacion, contingencia, retorno };
}

/** Todo lo emitido por la herramienta, para el reporte. */
export async function testSuiteRows(): Promise<TestSuiteRow[]> {
  const rows = await db.invoiceDte.findMany({
    where: ofSuite, orderBy: { createdAt: "asc" },
    select: {
      kind: true, documentType: true, status: true, controlNumber: true, generationCode: true, receptionSeal: true, createdAt: true,
      errorMessage: true, contingencyBatch: { select: { eventGenerationCode: true, eventSeal: true } }, order: { select: { orderNumber: true } },
    },
  });
  const tipo = (row: (typeof rows)[number]) =>
    row.kind === "SALE" ? (row.documentType === "03" ? "CCF" : "Factura")
      : row.kind === "CREDIT_NOTE" ? "Nota de crédito" : row.kind === "INVALIDATION" ? "Invalidación" : "Retorno";
  const out: TestSuiteRow[] = rows.map((row) => ({
    orderNumber: row.order.orderNumber, tipo: tipo(row) + (row.contingencyBatch ? " (contingencia)" : ""), estado: row.status,
    numeroControl: row.controlNumber, codigoGeneracion: row.generationCode, sello: row.receptionSeal,
    fecha: row.createdAt.toISOString(), mensaje: row.status === "REJECTED" ? row.errorMessage : null,
  }));
  const events = new Map<string, string | null>();
  for (const row of rows) if (row.contingencyBatch) events.set(row.contingencyBatch.eventGenerationCode, row.contingencyBatch.eventSeal);
  for (const [code, seal] of events) {
    out.push({ orderNumber: "", tipo: "Evento de contingencia", estado: seal ? "ISSUED" : "PENDIENTE", numeroControl: null, codigoGeneracion: code, sello: seal, fecha: "", mensaje: null });
  }
  return out;
}

export function testSuiteCsv(rows: TestSuiteRow[]): string {
  const cell = (value: string | null) => `"${(value ?? "").replaceAll('"', '""')}"`;
  const header = ["orden", "tipo", "estado", "numero_control", "codigo_generacion", "sello", "fecha", "mensaje"];
  return [header.join(","), ...rows.map((r) => [r.orderNumber, r.tipo, r.estado, r.numeroControl, r.codigoGeneracion, r.sello, r.fecha, r.mensaje].map(cell).join(","))].join("\n") + "\n";
}

async function guard(): Promise<FiscalProfile> {
  const mode = dteMode();
  if (mode === "manual") throw new TestSuiteError("manual_mode");
  const profile = await db.fiscalProfile.findUnique({ where: { id: "default" } });
  if (!profile?.encryptedCredentials) throw new TestSuiteError("profile_incomplete", "faltan las credenciales de Hacienda");
  // Nunca en produccion: cada documento ahi es un documento fiscal real.
  if (environmentOf(profile) !== "test") throw new TestSuiteError("not_test_environment");
  if (!profile.issueOrdersPaidFrom || profile.issueOrdersPaidFrom > new Date()) {
    throw new TestSuiteError("profile_incomplete", "la fecha de arranque de la emisión debe estar fijada y en el pasado");
  }
  if (!profile.eventResponsibleName || !profile.eventResponsibleDocType || !profile.eventResponsibleDocNumber) {
    throw new TestSuiteError("profile_incomplete", "falta el responsable de los eventos (invalidación y contingencia)");
  }
  return profile;
}

async function suiteProduct(): Promise<string> {
  const category = await db.productCategory.upsert({
    where: { slug: "pruebas-dte" }, update: {}, create: { name: "Pruebas DTE", slug: "pruebas-dte", isActive: false },
  });
  const product = await db.product.upsert({
    where: { sku: "PRUEBA-DTE" }, update: {},
    create: { name: "Producto de prueba DTE", slug: "producto-prueba-dte", sku: "PRUEBA-DTE", brand: "Pruebas", categoryId: category.id, priceCents: 100, isActive: false },
  });
  return product.id;
}

type Kind = "factura" | "ccf";

/** Crea una orden sintetica pagada y entregada. El indice decide su contenido. */
async function syntheticOrder(profile: FiscalProfile, productId: string, kind: Kind, index: number) {
  const { lines, shippingCents } = syntheticLines(index);
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
  const taxCents = lines.reduce((sum, line) => sum + line.taxCents, 0);
  const paidAt = new Date();
  const orderNumber = `${TEST_SUITE_PREFIX}${kind === "ccf" ? "C" : "F"}${paidAt.getTime().toString(36).toUpperCase()}${index}`;
  const receptor = kind === "factura" ? syntheticFacturaReceptor(index) : null;
  const fiscalData: Prisma.OrderFiscalDataCreateWithoutOrderInput | null = kind === "ccf"
    ? {
        // El receptor del CCF es el propio emisor: un contribuyente que Hacienda conoce.
        requestedDocumentType: "03", receiverName: profile.legalName, receiverDocumentType: "36", receiverDocument: profile.nit.replace(/\D/g, ""),
        receiverNrc: profile.nrc.replace(/\D/g, ""), activityCode: profile.activityCode, activityDescription: profile.activityDescription,
        departamento: profile.departamento, municipio: profile.municipio, distrito: profile.distrito, addressLine: profile.addressLine,
      }
    : receptor ? { requestedDocumentType: "01", ...receptor } : null;
  return db.order.create({
    data: {
      orderNumber, customerName: receptor?.receiverName ?? "Cliente", customerEmail: profile.email, customerPhone: "00000000",
      status: "DELIVERED", subtotalCents, taxCents, shippingCents, totalCents: subtotalCents + shippingCents, paidAt,
      items: {
        create: lines.map((line) => ({
          productId, productNameSnapshot: line.name, skuSnapshot: line.sku, brandSnapshot: "Pruebas",
          unitPriceCents: line.unitPriceCents, quantity: line.quantity, taxCents: line.taxCents, lineTotalCents: line.lineTotalCents,
        })),
      },
      payment: { create: { provider: "pruebas-dte", status: "PAID", amountCents: subtotalCents + shippingCents, externalPaymentId: orderNumber, paidAt } },
      shipment: { create: { method: "PICKUP", deliveryZone: "Warehouse" } },
      ...(fiscalData ? { fiscalData: { create: fiscalData } } : {}),
    },
  });
}

class Run {
  private rejectionsInARow = 0;
  constructor(private readonly log: Log) {}

  /** Lleva la cuenta de rechazos seguidos: con varios, algo esta mal y se detiene. */
  check(invoice: Pick<InvoiceDte, "status" | "errorMessage" | "controlNumber" | "generationCode">, label: string) {
    const id = invoice.controlNumber ?? invoice.generationCode;
    if (invoice.status === "REJECTED") {
      this.log(`  ✗ ${label} ${id} rechazado: ${invoice.errorMessage ?? ""}`);
      this.rejectionsInARow += 1;
      if (this.rejectionsInARow >= MAX_REJECTIONS_IN_A_ROW) throw new TestSuiteError("too_many_rejections", invoice.errorMessage ?? undefined);
      return;
    }
    this.rejectionsInARow = 0;
    this.log(`  ${invoice.status === "ISSUED" || invoice.status === "ISSUED_WITH_OBSERVATIONS" ? "✓" : "…"} ${label} ${id} ${invoice.status}`);
  }
}

const sale = (orderId: string) => db.invoiceDte.findFirstOrThrow({ where: { orderId, kind: "SALE", supersededAt: null } });

/** Ventas selladas de la herramienta sin reversion, para notas de credito, invalidaciones y retornos. */
const reversible = (documentType: "01" | "03", take: number) => db.invoiceDte.findMany({
  where: {
    ...ofSuite, kind: "SALE", documentType, status: { in: ["ISSUED", "ISSUED_WITH_OBSERVATIONS"] }, contingencyBatchId: null,
    relatedBy: { none: { status: { notIn: ["REJECTED", "VOIDED"] } } },
  },
  orderBy: { createdAt: "asc" }, take, select: { id: true },
});

async function reverse(saleId: string, action: FiscalReversalAction, run: Run, label: string) {
  const id = await db.$transaction((tx) => createReversalDraft(tx, { saleId, action, reason: "Prueba de acreditación" }));
  await resumeDte(id);
  run.check(await db.invoiceDte.findUniqueOrThrow({ where: { id } }), label);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type TestSuiteOptions = {
  log?: Log;
  /** Tope de documentos nuevos en esta corrida. */
  limit?: number;
  /** Espera entre consultas del lote de contingencia. */
  pollMs?: number;
  /** Tiempo maximo esperando el resultado de un lote. */
  lotTimeoutMs?: number;
};

export async function runTestSuite(options: TestSuiteOptions = {}): Promise<Progress> {
  const log = options.log ?? (() => {});
  const profile = await guard();
  const run = new Run(log);
  const productId = await suiteProduct();
  const gateway = await dteGateway();
  let budget = options.limit ?? Number.POSITIVE_INFINITY;
  let index = await db.order.count({ where: { orderNumber: { startsWith: TEST_SUITE_PREFIX } } });
  const take = (wanted: number) => { const n = Math.max(0, Math.min(wanted, budget)); budget -= n; return n; };

  const sell = async (kind: Kind, label: string, offline?: DteGateway) => {
    const order = await syntheticOrder(profile, productId, kind, index++);
    await ensureOrderDte(order.orderNumber, offline ? { gateway: offline } : {});
    const invoice = await sale(order.id);
    if (!offline) run.check(invoice, label);
    return invoice;
  };

  let progress = await testSuiteProgress();
  const missingEvents = MINIMUM_TESTS.contingencia - progress.contingencia;
  log(`Avance: ${JSON.stringify(progress)}`);

  // Facturas y CCF por la via normal. Las facturas de contingencia cuentan para la meta.
  const facturas = take(MINIMUM_TESTS.factura - progress.factura - Math.max(0, missingEvents) * CONTINGENCY_GROUP);
  if (facturas) log(`Facturas: ${facturas}`);
  for (let i = 0; i < facturas; i++) await sell("factura", "Factura");
  const ccfs = take(MINIMUM_TESTS.ccf - progress.ccf);
  if (ccfs) log(`CCF: ${ccfs}`);
  for (let i = 0; i < ccfs; i++) await sell("ccf", "CCF");

  // Notas de credito sobre CCF, invalidaciones y retornos sobre facturas.
  progress = await testSuiteProgress();
  const notes = take(MINIMUM_TESTS.notaCredito - progress.notaCredito);
  if (notes) log(`Notas de crédito: ${notes}`);
  const ccfTargets = await reversible("03", notes);
  for (let i = ccfTargets.length; i < notes; i++) ccfTargets.push(await sell("ccf", "CCF"));
  for (const target of ccfTargets) await reverse(target.id, "CREDIT_NOTE", run, "Nota de crédito");

  const voids = take(MINIMUM_TESTS.invalidacion - progress.invalidacion);
  const returns = take(MINIMUM_TESTS.retorno - progress.retorno);
  if (voids || returns) log(`Invalidaciones: ${voids}, retornos: ${returns}`);
  const facturaTargets = await reversible("01", voids + returns);
  for (let i = facturaTargets.length; i < voids + returns; i++) facturaTargets.push(await sell("factura", "Factura"));
  for (const [i, target] of facturaTargets.entries()) {
    await reverse(target.id, i < voids ? "INVALIDATION" : "RETURN_EVENT", run, i < voids ? "Invalidación" : "Retorno");
  }

  // Contingencia: documentos firmados que "no llegaron", su evento y su lote. Uno por evento.
  const offline: DteGateway = { ...gateway, transmit: async () => ({ outcome: "unreachable", attempts: 1 }) };
  const events = Math.max(0, missingEvents);
  for (let e = 0; e < events && budget >= CONTINGENCY_GROUP; e++) {
    budget -= CONTINGENCY_GROUP;
    log(`Evento de contingencia ${e + 1} de ${events}`);
    const group: string[] = [];
    for (let i = 0; i < CONTINGENCY_GROUP; i++) group.push((await sell("factura", "Factura", offline)).id);
    await markContingency(new Date(), CONTINGENCY_GROUP, group);
    const deadline = Date.now() + (options.lotTimeoutMs ?? 10 * 60_000);
    for (;;) {
      await drainContingency(profile, gateway);
      const rows = await db.invoiceDte.findMany({ where: { id: { in: group } } });
      const batch = rows[0]?.contingencyBatchId ? await db.dteContingencyBatch.findUnique({ where: { id: rows[0].contingencyBatchId } }) : null;
      if (batch?.status === "REJECTED") throw new TestSuiteError("too_many_rejections", `evento de contingencia: ${batch.lastMessage ?? ""}`);
      if (rows.every((row) => !["CONTINGENCY_PENDING", "CONTINGENCY_NOTIFIED"].includes(row.status))) {
        log(`  ✓ evento ${batch?.eventGenerationCode} sello ${batch?.eventSeal}`);
        for (const row of rows) run.check(row, "Factura (contingencia)");
        break;
      }
      if (Date.now() > deadline) {
        log("  … Hacienda aún no da el resultado del lote: la próxima corrida (o el cron) lo termina.");
        break;
      }
      await sleep(options.pollMs ?? 15_000);
    }
  }

  progress = await testSuiteProgress();
  log(`Avance: ${JSON.stringify(progress)}`);
  return progress;
}
