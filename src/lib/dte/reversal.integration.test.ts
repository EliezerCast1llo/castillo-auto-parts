import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminOrderStatusError, updateOrderStatusForAdmin, type AdminFiscalAction } from "../admin-orders";
import { db } from "../db";
import { officialSchemaErrors } from "./builders/official-schema";
import { sealDteCredentials } from "./credentials";
import { ensureOrderDte, resumeDte } from "./emit";
import { runDteMaintenance } from "./maintenance";
import { resetMockDte } from "./mock";
import { DteReversalError, createReversalDraft, orderFiscalState, type FiscalReversalAction } from "./reversal";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_reversal_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.DATABASE_URL || "postgresql://localhost/unused");
  url.searchParams.set("schema", schema);
  return { schema, url: url.toString() };
});
vi.mock("../db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: new PrismaClient({ datasources: { db: { url: f.url } } }) };
});

let productId: string;
let n = 0;

/** Una orden pagada y con su documento de venta sellado: 2 x 12.99 + 3.50 de envio = 29.48. */
async function soldOrder(kind: "factura" | "ccf" = "factura", description = "Filtro de aceite") {
  n += 1;
  const paidAt = new Date();
  const order = await db.order.create({
    data: {
      orderNumber: `CAP-REV-${n}`, customerName: "María Pérez", customerEmail: "maria@example.com", customerPhone: "7777-8888",
      status: "PAID_PENDING_SHIPMENT", subtotalCents: 2_598, taxCents: 339, shippingCents: 350, totalCents: 2_948, paidAt,
      items: { create: { productId, productNameSnapshot: description, skuSnapshot: "FLT-001", brandSnapshot: "QA", unitPriceCents: 1_299, quantity: 2, taxCents: 299, lineTotalCents: 2_598 } },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-rev-${n}`, paidAt } },
      shipment: { create: { method: "PICKUP", deliveryZone: "Warehouse" } },
      ...(kind === "ccf" ? {
        fiscalData: { create: {
          requestedDocumentType: "03", receiverName: "Taller El Rápido, S.A. de C.V.", receiverDocumentType: "36", receiverDocument: "06141503901023",
          receiverNrc: "987654", activityCode: "45201", activityDescription: "Reparación mecánica de vehículos automotores",
          departamento: "06", municipio: "22", distrito: "17", addressLine: "Boulevard de prueba #10",
        } },
      } : {}),
    },
  });
  await ensureOrderDte(order.orderNumber);
  const sale = await db.invoiceDte.findFirstOrThrow({ where: { orderId: order.id, kind: "SALE" } });
  return { order, sale };
}
const reverse = async (saleId: string, action: FiscalReversalAction, reason?: string) => {
  const id = await db.$transaction((tx) => createReversalDraft(tx, { saleId, action, reason }));
  await resumeDte(id);
  return db.invoiceDte.findUniqueOrThrow({ where: { id }, include: { payloads: true, events: { orderBy: { createdAt: "asc" } } } });
};
const invoice = (id: string) => db.invoiceDte.findUniqueOrThrow({ where: { id }, include: { events: { orderBy: { createdAt: "asc" } } } });
const setStatus = (orderNumber: string, status: "CANCELLED" | "REFUNDED", fiscalAction?: AdminFiscalAction, fiscalReason?: string) =>
  db.$transaction((tx) => updateOrderStatusForAdmin(tx, { orderNumber, status, fiscalAction, fiscalReason }));
const orderStatus = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id } })).status;

describe.skipIf(!process.env.DATABASE_URL)("DTE reversals", () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
    const category = await db.productCategory.create({ data: { name: "DTE REV", slug: "dte-rev" } });
    productId = (await db.product.create({ data: { name: "QA", sku: "DTE-REV", slug: "dte-rev", brand: "QA", categoryId: category.id, priceCents: 1_299 } })).id;
  }, 60_000);
  beforeEach(async () => {
    vi.stubEnv("DTE_MODE", "mock");
    vi.stubEnv("DTE_CREDENTIALS_KEY", "test-only-dte-credentials-key-32-chars");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const responsible = { eventResponsibleName: "Ana Castillo", eventResponsibleDocType: "13", eventResponsibleDocNumber: "04567890-1" };
    await db.fiscalProfile.upsert({
      where: { id: "default" }, update: { ...responsible, environment: "test" },
      create: {
        legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts", nit: "06140101261010", nrc: "1234567",
        activityCode: "45301", activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
        departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1", phone: "22223333", email: "facturacion@example.com",
        encryptedCredentials: sealDteCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave" }),
        issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"), ...responsible,
      },
    });
  });
  afterEach(() => { resetMockDte(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${f.schema}" CASCADE`);
    await db.$disconnect();
  });

  it("invalidates a sealed Factura", async () => {
    const { order, sale } = await soldOrder();
    expect(await orderFiscalState(db, order.id)).toMatchObject({ kind: "sealed", saleId: sale.id, actions: ["INVALIDATION", "RETURN_EVENT"], invalidationWindow: { expired: false } });

    const invalidation = await reverse(sale.id, "INVALIDATION", "El cliente devolvió el producto");
    expect(invalidation).toMatchObject({ kind: "INVALIDATION", status: "ISSUED", documentType: null, schemaVersion: 3, controlNumber: null, relatedInvoiceId: sale.id, environment: "00" });
    expect(invalidation.receptionSeal).toMatch(/^MOCK/);
    expect(invalidation.events.map((e) => e.type)).toEqual(["created", "signed", "transmit_result"]);
    expect(officialSchemaErrors("v3/invalidacion-schema-v3.json", invalidation.payloads[0].payload)).toEqual([]);
    expect(invalidation.payloads[0].payload).toMatchObject({
      documento: { tipoDte: "01", codigoGeneracion: sale.generationCode, selloRecibido: sale.receptionSeal, numeroControl: sale.controlNumber, nombre: "María Pérez", codigoGeneracionR: null },
      motivo: { tipoAnulacion: 2, motivoAnulacion: "El cliente devolvió el producto", nombreResponsable: "Ana Castillo" },
    });

    const voided = await invoice(sale.id);
    expect(voided).toMatchObject({ status: "VOIDED", statusBeforeVoid: "ISSUED", receptionSeal: sale.receptionSeal });
    expect(voided.events.map((e) => e.type)).toEqual(["created", "signed", "transmit_result", "void_requested", "void_result"]);
    expect(await orderFiscalState(db, order.id)).toEqual({ kind: "none" });
  });

  it("leaves the document valid when Hacienda rejects its invalidation, and lets it be tried again", async () => {
    const { order, sale } = await soldOrder();
    const rejected = await reverse(sale.id, "INVALIDATION", "Prueba MOCK-RECHAZO");
    expect(rejected).toMatchObject({ status: "REJECTED", receptionSeal: null, lastErrorCode: "PROVIDER_REJECTED" });
    expect(await invoice(sale.id)).toMatchObject({ status: "ISSUED", statusBeforeVoid: null });
    expect(await orderFiscalState(db, order.id)).toMatchObject({ kind: "sealed" });

    expect(await reverse(sale.id, "INVALIDATION")).toMatchObject({ status: "ISSUED" });
    expect(await invoice(sale.id)).toMatchObject({ status: "VOIDED" });
  });

  it("keeps an unanswered invalidation pending and resends the same signed event from the cron", async () => {
    const { order, sale } = await soldOrder();
    const first = await reverse(sale.id, "INVALIDATION", "Sin respuesta MOCK-CAIDA");
    expect(first).toMatchObject({ status: "TRANSMITTING", attempts: 1, lastErrorCode: "PROVIDER_UNAVAILABLE" });
    expect(await invoice(sale.id)).toMatchObject({ status: "VOID_PENDING", statusBeforeVoid: "ISSUED" });
    expect(await orderFiscalState(db, order.id)).toEqual({ kind: "reversed" });

    await db.invoiceDte.update({ where: { id: first.id }, data: { attemptedAt: new Date(Date.now() - 10 * 60_000) } });
    // El cron la retoma aunque la emision de ventas este detenida.
    await db.fiscalProfile.update({ where: { id: "default" }, data: { issueOrdersPaidFrom: null } });
    await runDteMaintenance();
    await db.fiscalProfile.update({ where: { id: "default" }, data: { issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z") } });
    const second = await db.invoiceDte.findUniqueOrThrow({ where: { id: first.id }, include: { payloads: true, events: true } });
    expect(second).toMatchObject({ status: "TRANSMITTING", attempts: 2, generationCode: first.generationCode });
    expect(second.payloads[0].signedDocument).toBe(first.payloads[0].signedDocument);
    expect(second.events.filter((e) => e.type === "signed")).toHaveLength(1);
  });

  it("records the refund of a Factura as a return event, once", async () => {
    const { order, sale } = await soldOrder();
    const event = await reverse(sale.id, "RETURN_EVENT");
    expect(event).toMatchObject({ kind: "RETURN_EVENT", status: "ISSUED", documentType: "18", schemaVersion: 1, controlNumber: null, totalCents: 2_948, relatedInvoiceId: sale.id });
    expect(officialSchemaErrors("v1/fe-eret-v1.json", event.payloads[0].payload)).toEqual([]);
    expect(event.payloads[0].payload).toMatchObject({
      identificacion: { tipoEvento: "18", codigoGeneracion: event.generationCode },
      documentoRelacionado: [{ tipoDocumento: "01", codigoGeneracion: sale.generationCode }],
      resumen: { totalPagar: 29.48, totalIva: 3.39 },
    });
    // La Factura sigue vigente: el retorno la ajusta, no la anula.
    expect(await invoice(sale.id)).toMatchObject({ status: "ISSUED" });
    expect(await orderFiscalState(db, order.id)).toEqual({ kind: "reversed" });
    await expect(db.$transaction((tx) => createReversalDraft(tx, { saleId: sale.id, action: "INVALIDATION" }))).rejects.toMatchObject({ code: "already_reversed" });
    expect(await db.invoiceDte.count({ where: { relatedInvoiceId: sale.id } })).toBe(1);
  });

  it("adjusts a CCF with a numbered credit note, and refuses a return event on it", async () => {
    const { order, sale } = await soldOrder("ccf");
    expect(sale).toMatchObject({ status: "ISSUED", documentType: "03" });
    expect(await orderFiscalState(db, order.id)).toMatchObject({ kind: "sealed", actions: ["INVALIDATION", "CREDIT_NOTE"] });
    await expect(db.$transaction((tx) => createReversalDraft(tx, { saleId: sale.id, action: "RETURN_EVENT" }))).rejects.toBeInstanceOf(DteReversalError);

    const note = await reverse(sale.id, "CREDIT_NOTE", "Devolución total");
    expect(note).toMatchObject({ kind: "CREDIT_NOTE", status: "ISSUED", documentType: "05", schemaVersion: 4, receiverDocument: "06141503901023" });
    expect(note.controlNumber).toMatch(/^DTE-05-M001P001-\d{15}$/);
    expect(officialSchemaErrors("v4/fe-nc-v4.json", note.payloads[0].payload)).toEqual([]);
    expect(note.payloads[0].payload).toMatchObject({
      documentoRelacionado: [{ tipoDocumento: "03", tipoGeneracion: 2, numeroDocumento: sale.generationCode }],
      receptor: { tipoDocumento: "36", numDocumento: "06141503901023" },
      resumen: { totalGravada: 26.09, totalIva: 3.39, totalPagar: 29.48, observaciones: "Devolución total" },
    });
    expect(await invoice(sale.id)).toMatchObject({ status: "ISSUED" });
  });

  it("invalidates a CCF from a previous day with the CCF's own date as the event date", async () => {
    const { sale } = await soldOrder("ccf");
    const original = await db.dtePayload.findFirstOrThrow({ where: { invoiceId: sale.id, kind: "ORIGINAL" } });
    const ccfDate = (original.payload as { identificacion: { fecEmi: string } }).identificacion.fecEmi;
    const tomorrow = new Date(Date.now() + 86_400_000);
    const id = await db.$transaction((tx) => createReversalDraft(tx, { saleId: sale.id, action: "INVALIDATION", now: tomorrow }));
    await resumeDte(id);
    const invalidation = await db.invoiceDte.findUniqueOrThrow({ where: { id }, include: { payloads: true } });
    expect(invalidation.status).toBe("ISSUED");
    expect(invalidation.payloads[0].payload).toMatchObject({ identificacion: { fecEmi: ccfDate }, documento: { tipoDte: "03", fecEmi: ccfDate } });
    expect(officialSchemaErrors("v3/invalidacion-schema-v3.json", invalidation.payloads[0].payload)).toEqual([]);
  });

  it("makes cancelling an order with a sealed document a fiscal decision", async () => {
    const { order, sale } = await soldOrder();
    await expect(setStatus(order.orderNumber, "CANCELLED")).rejects.toMatchObject({ code: "fiscal_action_required" });
    await expect(setStatus(order.orderNumber, "CANCELLED", "CREDIT_NOTE")).rejects.toMatchObject({ code: "fiscal_action_invalid" });
    expect(await orderStatus(order.id)).toBe("PAID_PENDING_SHIPMENT");
    expect(await db.invoiceDte.count({ where: { orderId: order.id } })).toBe(1);

    const result = await setStatus(order.orderNumber, "CANCELLED", "INVALIDATION", "Cliente canceló la compra");
    expect(result).toMatchObject({ nextStatus: "CANCELLED", stockRestored: true });
    expect(await orderStatus(order.id)).toBe("CANCELLED");
    // Dentro de la transaccion solo nace el borrador; se transmite despues del commit.
    expect(await invoice(result.fiscalInvoiceId!)).toMatchObject({ kind: "INVALIDATION", status: "DRAFT" });
    expect(await invoice(sale.id)).toMatchObject({ status: "VOID_PENDING" });
    await resumeDte(result.fiscalInvoiceId!);
    expect(await invoice(sale.id)).toMatchObject({ status: "VOIDED" });
    expect(await db.adminAuditLog.findFirstOrThrow({ where: { entityId: order.id }, orderBy: { createdAt: "desc" } })).toMatchObject({ metadata: { fiscalAction: "INVALIDATION" } });
    // Ya revertida: reconciliarla como reembolso no pide otra decision.
    await expect(setStatus(order.orderNumber, "REFUNDED")).resolves.toMatchObject({ fiscalInvoiceId: null });
  });

  it("can defer the decision, leaving the document valid and flagged", async () => {
    const { order, sale } = await soldOrder();
    await expect(setStatus(order.orderNumber, "REFUNDED", "DEFER")).resolves.toMatchObject({ fiscalInvoiceId: null, nextStatus: "REFUNDED" });
    const kept = await invoice(sale.id);
    expect(kept.status).toBe("ISSUED");
    expect(kept.events.at(-1)).toMatchObject({ type: "reversal_deferred", detail: { orderStatus: "REFUNDED" } });
    expect(await orderFiscalState(db, order.id)).toMatchObject({ kind: "sealed" });
  });

  it("blocks the cancellation while the sale awaits Hacienda or the profile cannot sign the event", async () => {
    const pending = await soldOrder("factura", "Pieza MOCK-CAIDA");
    expect(pending.sale.status).toBe("TRANSMITTING");
    await expect(setStatus(pending.order.orderNumber, "CANCELLED", "INVALIDATION")).rejects.toBeInstanceOf(AdminOrderStatusError);
    await expect(setStatus(pending.order.orderNumber, "CANCELLED", "INVALIDATION")).rejects.toMatchObject({ code: "fiscal_in_flight" });

    const { order, sale } = await soldOrder();
    await db.fiscalProfile.update({ where: { id: "default" }, data: { eventResponsibleName: null } });
    await expect(setStatus(order.orderNumber, "CANCELLED", "INVALIDATION")).rejects.toMatchObject({ code: "fiscal_profile_incomplete" });
    expect(await orderStatus(order.id)).toBe("PAID_PENDING_SHIPMENT");
    expect(await invoice(sale.id)).toMatchObject({ status: "ISSUED" });
  });

  it("asks nothing when there is no sealed document or emission is manual", async () => {
    const rejected = await soldOrder("factura", "Pieza MOCK-RECHAZO");
    expect(rejected.sale.status).toBe("REJECTED");
    await expect(setStatus(rejected.order.orderNumber, "CANCELLED")).resolves.toMatchObject({ fiscalInvoiceId: null });

    const { order } = await soldOrder();
    vi.stubEnv("DTE_MODE", "manual");
    await expect(setStatus(order.orderNumber, "CANCELLED")).resolves.toMatchObject({ fiscalInvoiceId: null });
  });
});
