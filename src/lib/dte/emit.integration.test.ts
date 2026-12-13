import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { officialSchemaErrors } from "./builders/official-schema";
import { sealDteCredentials } from "./credentials";
import { ensureOrderDte } from "./emit";
import { runDteMaintenance } from "./maintenance";
import { mockDteGateway, resetMockDte } from "./mock";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_emit_${crypto.randomUUID().replaceAll("-", "")}`;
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

/** Una orden pagada: 2 x 12.99 + 3.50 de envio = 29.48. */
async function paidOrder(description = "Filtro de aceite", paidAt = new Date()) {
  n += 1;
  return db.order.create({
    data: {
      orderNumber: `CAP-EMIT-${n}`, customerName: "María Pérez", customerEmail: "maria@example.com", customerPhone: "7777-8888",
      status: "PAID_PENDING_SHIPMENT", subtotalCents: 2_598, taxCents: 339, shippingCents: 350, totalCents: 2_948, paidAt,
      items: { create: { productId, productNameSnapshot: description, skuSnapshot: "FLT-001", brandSnapshot: "QA", unitPriceCents: 1_299, quantity: 2, taxCents: 299, lineTotalCents: 2_598 } },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-${n}`, paidAt } },
    },
  });
}
const sales = (orderId: string) => db.invoiceDte.findMany({ where: { orderId, kind: "SALE" }, include: { payloads: true, events: { orderBy: { createdAt: "asc" } } } });
const expireLease = (orderId: string) => db.invoiceDte.updateMany({ where: { orderId }, data: { attemptedAt: new Date(Date.now() - 10 * 60_000) } });

describe.skipIf(!process.env.DATABASE_URL)("DTE emission", () => {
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
    await db.fiscalProfile.upsert({
      where: { id: "default" }, update: { issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"), environment: "test" },
      create: {
        legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts", nit: "06140101261010", nrc: "1234567",
        activityCode: "45301", activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
        departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1", phone: "22223333", email: "facturacion@example.com",
        encryptedCredentials: sealDteCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave" }),
        issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"),
      },
    });
  });
  afterEach(() => { resetMockDte(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${f.schema}" CASCADE`);
    await db.$disconnect();
  });

  it("issues a sealed Factura that satisfies the official schema", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    const [invoice, ...rest] = await sales(order.id);
    expect(rest).toHaveLength(0);
    expect(invoice).toMatchObject({
      status: "ISSUED", documentType: "01", schemaVersion: 2, environment: "00", totalCents: 2_948,
      receiverName: "María Pérez", receiverEmail: "maria@example.com", attempts: 1, lastErrorCode: null,
    });
    expect(invoice.controlNumber).toMatch(/^DTE-01-M001P001-\d{15}$/);
    expect(invoice.receptionSeal).toMatch(/^MOCK/);
    expect(invoice.issuedAt).toBeInstanceOf(Date);
    expect(invoice.events.map((e) => e.type)).toEqual(["created", "signed", "transmit_result"]);
    const [payload] = invoice.payloads;
    expect(payload.signedDocument).toMatch(/^mock-jws\./);
    expect(officialSchemaErrors("v2/fe-f-v2.json", payload.payload)).toEqual([]);
    expect(payload.payload).toMatchObject({
      identificacion: { numeroControl: invoice.controlNumber, codigoGeneracion: invoice.generationCode },
      resumen: { totalPagar: 29.48, totalIva: 3.39, pagos: [{ codigo: "03", referencia: `pay-${n}` }] },
      cuerpoDocumento: [{ descripcion: "Filtro de aceite", ventaGravada: 25.98 }, { descripcion: "Envío a domicilio", tipoItem: 2, ventaGravada: 3.5 }],
    });
  });

  it("issues a Comprobante de Crédito Fiscal when the buyer asked for one", async () => {
    const order = await paidOrder();
    await db.orderFiscalData.create({
      data: {
        orderId: order.id, requestedDocumentType: "03", receiverName: "Taller El Rápido, S.A. de C.V.", receiverDocumentType: "36",
        receiverDocument: "06141503901023", receiverNrc: "987654", activityCode: "45201",
        activityDescription: "Reparación mecánica de vehículos automotores",
        departamento: "06", municipio: "22", distrito: "17", addressLine: "Boulevard de prueba #10",
      },
    });
    await ensureOrderDte(order.orderNumber);
    const [invoice] = await sales(order.id);
    expect(invoice).toMatchObject({ status: "ISSUED", documentType: "03", schemaVersion: 4, receiverName: "Taller El Rápido, S.A. de C.V.", receiverDocument: "06141503901023" });
    expect(invoice.controlNumber).toMatch(/^DTE-03-M001P001-0{14}1$/);
    expect(officialSchemaErrors("v4/fe-ccf-v4.json", invoice.payloads[0].payload)).toEqual([]);
    expect(invoice.payloads[0].payload).toMatchObject({
      receptor: { nit: "06141503901023", nrc: "987654", correo: "maria@example.com" },
      resumen: { totalGravada: 26.09, tributos: [{ codigo: "20", valor: 3.39 }], totalPagar: 29.48 },
    });
  });

  it("does not downgrade an incomplete crédito fiscal to a Factura", async () => {
    const order = await paidOrder();
    await db.orderFiscalData.create({ data: { orderId: order.id, requestedDocumentType: "03", receiverName: "Sin datos" } });
    await expect(ensureOrderDte(order.orderNumber)).resolves.toBeUndefined();
    expect(await sales(order.id)).toHaveLength(0);
    expect(await db.dteSequence.findUnique({ where: { documentType_establishmentCode_pointOfSaleCode: { documentType: "03", establishmentCode: "M001", pointOfSaleCode: "P001" } } }))
      .toMatchObject({ nextValue: 2 });
  });

  it("is idempotent, also under concurrent calls", async () => {
    const order = await paidOrder();
    await Promise.all(Array.from({ length: 6 }, () => ensureOrderDte(order.orderNumber)));
    await ensureOrderDte(order.orderNumber);
    const invoices = await sales(order.id);
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ status: "ISSUED", attempts: 1 });
    expect(invoices[0].events.filter((e) => e.type === "transmit_result")).toHaveLength(1);
  });

  it("records a rejection and does not resend it", async () => {
    const order = await paidOrder("Pieza MOCK-RECHAZO");
    await ensureOrderDte(order.orderNumber);
    await expireLease(order.id);
    await ensureOrderDte(order.orderNumber);
    const [invoice] = await sales(order.id);
    expect(invoice).toMatchObject({ status: "REJECTED", receptionSeal: null, lastErrorCode: "PROVIDER_REJECTED", attempts: 1 });
    expect(invoice.errorMessage).toMatch(/CALCULO INCORRECTO/);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "PAID_PENDING_SHIPMENT" });
  });

  it("keeps an unanswered document in flight and resends the very same signed document later", async () => {
    const order = await paidOrder("Pieza MOCK-CAIDA");
    await ensureOrderDte(order.orderNumber);
    const [first] = await sales(order.id);
    expect(first).toMatchObject({ status: "TRANSMITTING", receptionSeal: null, lastErrorCode: "PROVIDER_UNAVAILABLE" });
    await ensureOrderDte(order.orderNumber); // intento reciente: nadie lo retoma todavia
    expect((await sales(order.id))[0].attempts).toBe(1);
    await expireLease(order.id);
    await runDteMaintenance();
    const [second] = await sales(order.id);
    expect(second).toMatchObject({ attempts: 2, generationCode: first.generationCode, controlNumber: first.controlNumber });
    expect(second.payloads[0].signedDocument).toBe(first.payloads[0].signedDocument);
    expect(second.events.filter((e) => e.type === "signed")).toHaveLength(1);
  });

  it("picks up a paid order that never got a document", async () => {
    const order = await paidOrder("Bujía", new Date(Date.now() - 10 * 60_000));
    await runDteMaintenance(50);
    expect(await sales(order.id)).toMatchObject([{ status: "ISSUED" }]);
  });

  it("stays out of the way: manual mode, unpaid orders, history before go-live, missing profile or bad credentials", async () => {
    const order = await paidOrder();
    vi.stubEnv("DTE_MODE", "manual");
    await ensureOrderDte(order.orderNumber);
    expect(await sales(order.id)).toHaveLength(0);
    vi.stubEnv("DTE_MODE", "mock");

    const unpaid = await paidOrder();
    await db.payment.update({ where: { orderId: unpaid.id }, data: { status: "PENDING" } });
    await ensureOrderDte(unpaid.orderNumber);
    expect(await sales(unpaid.id)).toHaveLength(0);

    const old = await paidOrder("Histórico", new Date("2025-06-01T00:00:00Z"));
    await ensureOrderDte(old.orderNumber);
    await runDteMaintenance(50);
    expect(await sales(old.id)).toHaveLength(0);

    await db.fiscalProfile.update({ where: { id: "default" }, data: { issueOrdersPaidFrom: null } });
    await ensureOrderDte(order.orderNumber);
    expect(await sales(order.id)).toHaveLength(0);

    await db.fiscalProfile.update({ where: { id: "default" }, data: { issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"), encryptedCredentials: sealDteCredentials({ apiPassword: "ok", certPassword: "MOCK-BAD" }) } });
    await expect(ensureOrderDte(order.orderNumber)).resolves.toBeUndefined();
    const [unsigned] = await sales(order.id);
    expect(unsigned).toMatchObject({ status: "SIGNING", lastErrorCode: "PROVIDER_REJECTED" });
    expect(unsigned.payloads[0].signedDocument).toBeNull();
    expect(unsigned.events.map((e) => e.type)).toEqual(["created", "sign_failed"]);
    await db.fiscalProfile.update({ where: { id: "default" }, data: { encryptedCredentials: sealDteCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave" }) } });
    await db.invoiceDte.deleteMany({ where: { orderId: order.id, id: { not: unsigned.id } } });
  });

  it("refuses to transmit a document to a different environment than it was built for", async () => {
    const order = await paidOrder("Pieza MOCK-CAIDA");
    await ensureOrderDte(order.orderNumber);
    await expireLease(order.id);
    await db.fiscalProfile.update({ where: { id: "default" }, data: { environment: "production" } });
    await ensureOrderDte(order.orderNumber);
    expect((await sales(order.id))[0]).toMatchObject({ status: "TRANSMITTING", receptionSeal: null, lastErrorCode: "CONFIG_INVALID" });
  });

  it("spends one failed login per credential revision and pauses until new credentials arrive", async () => {
    const good = sealDteCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave" });
    const profile = await db.fiscalProfile.update({
      where: { id: "default" },
      data: { encryptedCredentials: sealDteCredentials({ apiPassword: "MOCK-BAD", certPassword: "clave" }), credentialRevision: { increment: 1 } },
    });
    const logins = vi.spyOn(mockDteGateway, "token");
    const first = await paidOrder();
    const second = await paidOrder("Bujía");
    await ensureOrderDte(first.orderNumber);
    await ensureOrderDte(second.orderNumber);
    for (let pass = 0; pass < 3; pass += 1) {
      await expireLease(first.id); await expireLease(second.id);
      await runDteMaintenance(50);
    }
    expect(logins).toHaveBeenCalledTimes(1);
    expect(await db.dteAlert.count({ where: { code: "AUTH_REJECTED" } })).toBe(1);
    expect(await db.fiscalProfile.findUniqueOrThrow({ where: { id: "default" } })).toMatchObject({ authRejectedRevision: profile.credentialRevision, authRejectedAt: expect.any(Date) });
    // Firmados y esperando: nada se perdio.
    for (const order of [first, second]) {
      const [invoice] = await sales(order.id);
      expect(invoice).toMatchObject({ status: "SIGNING", lastErrorCode: "PROVIDER_REJECTED", receptionSeal: null });
      expect(invoice.payloads[0].signedDocument).toMatch(/^mock-jws\./);
    }

    // Credenciales nuevas: otra revision, la emision sigue sola.
    await db.fiscalProfile.update({ where: { id: "default" }, data: { encryptedCredentials: good, credentialRevision: { increment: 1 } } });
    await expireLease(first.id); await expireLease(second.id);
    await runDteMaintenance(50);
    for (const order of [first, second]) expect((await sales(order.id))[0]).toMatchObject({ status: "ISSUED" });
  });
});
