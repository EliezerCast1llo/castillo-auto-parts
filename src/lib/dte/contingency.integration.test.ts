import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { officialSchemaErrors } from "./builders/official-schema";
import { sealDteCredentials } from "./credentials";
import { detectDteAlerts } from "./alerts";
import { ensureOrderDte } from "./emit";
import { runDteMaintenance } from "./maintenance";
import { resetMockDte, setMockDteOutage } from "./mock";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_contingency_${crypto.randomUUID().replaceAll("-", "")}`;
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

async function paidOrder(description = "Filtro de aceite") {
  n += 1;
  const paidAt = new Date();
  return db.order.create({
    data: {
      orderNumber: `CAP-CONT-${n}`, customerName: "María Pérez", customerEmail: "maria@example.com", customerPhone: "7777-8888",
      status: "PAID_PENDING_SHIPMENT", subtotalCents: 2_598, taxCents: 339, shippingCents: 350, totalCents: 2_948, paidAt,
      items: { create: { productId, productNameSnapshot: description, skuSnapshot: "FLT-001", brandSnapshot: "QA", unitPriceCents: 1_299, quantity: 2, taxCents: 299, lineTotalCents: 2_598 } },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-${n}`, paidAt } },
    },
  });
}
const sale = (orderId: string) => db.invoiceDte.findFirstOrThrow({ where: { orderId, kind: "SALE" }, include: { payloads: true, events: { orderBy: { createdAt: "asc" } } } });
/** Hace que todo lo emitido parezca de hace un rato: vencen la toma y la espera de contingencia. */
const age = () => db.invoiceDte.updateMany({ data: { createdAt: new Date(Date.now() - 20 * 60_000), attemptedAt: new Date(Date.now() - 10 * 60_000) } });

/** Una venta que Hacienda no recibio ni al primer envio ni al reintento del cron: queda en contingencia. */
async function intoContingency(description?: string) {
  const order = await paidOrder(description);
  await ensureOrderDte(order.orderNumber);
  await age();
  await runDteMaintenance(50); // reintento: sigue sin respuesta
  await age();
  await runDteMaintenance(50); // pasa a contingencia
  return order;
}

describe.skipIf(!process.env.DATABASE_URL)("DTE contingency", () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
    const category = await db.productCategory.create({ data: { name: "DTE QA", slug: "dte-qa" } });
    productId = (await db.product.create({ data: { name: "QA", sku: "DTE-QA", slug: "dte-qa", brand: "QA", categoryId: category.id, priceCents: 1_299 } })).id;
  }, 60_000);
  beforeEach(async () => {
    vi.stubEnv("DTE_MODE", "mock");
    vi.stubEnv("DTE_CREDENTIALS_KEY", "test-only-dte-credentials-key-32-chars");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const responsible = { eventResponsibleName: "Ana Castillo", eventResponsibleDocType: "13", eventResponsibleDocNumber: "04567890-1" };
    await db.fiscalProfile.upsert({
      where: { id: "default" }, update: responsible,
      create: {
        legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts", nit: "06140101261010", nrc: "1234567",
        activityCode: "45301", activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
        departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1", phone: "22223333", email: "facturacion@example.com",
        encryptedCredentials: sealDteCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave" }),
        issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"), ...responsible,
      },
    });
    setMockDteOutage(true);
  });
  afterEach(async () => {
    resetMockDte(); vi.unstubAllEnvs(); vi.restoreAllMocks();
    // Cada prueba arranca sin documentos ni lotes de la anterior.
    await db.dteEvent.deleteMany(); await db.dtePayload.deleteMany(); await db.invoiceDte.deleteMany({ where: { kind: { not: "SALE" } } }); await db.invoiceDte.deleteMany();
    await db.dteContingencyBatch.deleteMany(); await db.dteAlert.deleteMany();
  });
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${f.schema}" CASCADE`);
    await db.$disconnect();
  });

  it("reports what Hacienda never received and transmits it in a lot once it is back", async () => {
    const first = await intoContingency();
    const second = await intoContingency("Bujía de iridio");
    const [a, b] = [await sale(first.id), await sale(second.id)];
    for (const invoice of [a, b]) {
      expect(invoice).toMatchObject({ status: "CONTINGENCY_PENDING", receptionSeal: null, contingencyBatchId: expect.any(String) });
      const variant = invoice.payloads.find((p) => p.kind === "CONTINGENCY")!;
      expect(variant.payload).toMatchObject({
        identificacion: { tipoModelo: 2, tipoOperacion: 2, tipoContingencia: 1, codigoGeneracion: invoice.generationCode, numeroControl: invoice.controlNumber },
      });
      expect(officialSchemaErrors("v2/fe-f-v2.json", variant.payload)).toEqual([]);
    }
    // Un solo lote vivo, que suma al segundo documento aunque llego despues.
    const [batch, ...others] = await db.dteContingencyBatch.findMany();
    expect(others).toHaveLength(0);
    expect(batch).toMatchObject({ status: "EVENT_PENDING", eventSeal: null });
    expect(a.contingencyBatchId).toBe(batch.id);
    expect(b.contingencyBatchId).toBe(batch.id);
    expect(await db.dteAlert.findMany({ select: { code: true } })).toEqual([{ code: "CONTINGENCY_OPEN" }]);

    setMockDteOutage(false);
    await runDteMaintenance(50);

    const done = await db.dteContingencyBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(done).toMatchObject({ status: "PROCESSED", eventSeal: expect.stringMatching(/^MOCK/), lotCode: expect.any(String) });
    expect(done.eventSealedAt).toBeInstanceOf(Date);
    expect(officialSchemaErrors("v4/contingencia-schema-v4.json", done.eventPayload)).toEqual([]);
    expect(done.eventPayload).toMatchObject({
      identificacion: { codigoGeneracion: batch.eventGenerationCode },
      detalleDTE: [{ codigoGeneracion: a.generationCode }, { codigoGeneracion: b.generationCode }],
    });
    for (const order of [first, second]) {
      const invoice = await sale(order.id);
      expect(invoice).toMatchObject({ status: "ISSUED", receptionSeal: expect.stringMatching(/^MOCK/), mhResponse: { via: "CONTINGENCY" } });
      expect(invoice.events.map((e) => e.type)).toEqual(expect.arrayContaining(["contingency_marked", "contingency_event_result", "contingency_lot_sent", "contingency_lot_result"]));
    }
  });

  it("refreshes the unsealed event on every attempt instead of resending a stale one", async () => {
    const order = await intoContingency();
    const before = await db.dteContingencyBatch.findFirstOrThrow();
    await db.dteContingencyBatch.update({ where: { id: before.id }, data: { lockedUntil: null } });
    await runDteMaintenance(50);
    const after = await db.dteContingencyBatch.findFirstOrThrow();
    expect(after.eventGenerationCode).toBe(before.eventGenerationCode);
    expect(after.outageEndedAt.getTime()).toBeGreaterThanOrEqual(before.outageEndedAt.getTime());
    expect(after.signedEvent).toMatch(/^mock-jws\./);

    setMockDteOutage(false);
    await runDteMaintenance(50);
    // Un documento solo va por la recepcion normal, sin lote.
    expect(await db.dteContingencyBatch.findFirstOrThrow()).toMatchObject({ status: "PROCESSED", lotCode: null });
    expect(await sale(order.id)).toMatchObject({ status: "ISSUED", mhResponse: { via: "CONTINGENCY" } });
  });

  it("holds the event and warns operations when the profile has no responsible", async () => {
    await db.fiscalProfile.update({ where: { id: "default" }, data: { eventResponsibleName: null } });
    const order = await intoContingency();
    setMockDteOutage(false);
    await runDteMaintenance(50);
    expect(await sale(order.id)).toMatchObject({ status: "CONTINGENCY_PENDING", contingencyBatchId: null });
    expect(await db.dteContingencyBatch.count()).toBe(0);
    expect(await db.dteAlert.findMany({ select: { code: true } })).toEqual([{ code: "CONTINGENCY_BLOCKED" }]);
  });

  it("does not report a document whose last regular send did arrive", async () => {
    const order = await intoContingency();
    const invoice = await sale(order.id);
    // El ultimo envio normal si llego: Hacienda lo tiene sellado aunque nunca respondio.
    await db.invoiceDte.updateMany({ data: { contingencyBatchId: null } });
    await db.dteContingencyBatch.deleteMany();
    setMockDteOutage(false);
    const { mockDteGateway } = await import("./mock");
    const original = invoice.payloads.find((p) => p.kind === "ORIGINAL")!;
    await mockDteGateway.transmit({
      environment: "test", token: "t", nitEmisor: "06140101261010", tipoDte: "01", codigoGeneracion: invoice.generationCode!,
      version: 2, documento: original.signedDocument!,
    });
    await runDteMaintenance(50);
    expect(await sale(order.id)).toMatchObject({ status: "ISSUED", mhResponse: { via: "ORIGINAL" } });
    expect(await db.dteContingencyBatch.count()).toBe(0);
  });

  it("warns before the API password and the certificate expire, once per threshold", async () => {
    const now = new Date("2026-12-11T12:00:00Z");
    await db.fiscalProfile.update({
      where: { id: "default" },
      data: { apiPasswordChangedAt: new Date("2026-09-15T12:00:00Z"), certificateExpiresAt: new Date("2027-03-01T06:00:00Z") },
    });
    await detectDteAlerts(now);
    await detectDteAlerts(now);
    expect(await db.dteAlert.findMany({ select: { id: true, code: true, detail: true } })).toEqual([
      { id: "api-password:2026-12-14:3", code: "API_PASSWORD_EXPIRING", detail: "Vence en 3 días." },
    ]);
    await detectDteAlerts(new Date("2027-02-25T12:00:00Z"));
    expect(await db.dteAlert.findMany({ where: { code: "CERTIFICATE_EXPIRING" }, select: { id: true } })).toEqual([{ id: "certificate:2027-03-01:7" }]);
    expect(await db.dteAlert.count({ where: { code: "API_PASSWORD_EXPIRING", detail: { contains: "ya venció" } } })).toBe(1);
  });
});
