import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { hashOrderAccessToken } from "../order-access-token";
import { reissueRejectedSale } from "./admin";
import { officialSchemaErrors } from "./builders/official-schema";
import { actividadEconomica } from "./catalogs/actividades-economicas";
import { correctOrderFiscalData, FiscalCorrectionError } from "./correct-fiscal-data";
import { sealDteCredentials } from "./credentials";
import { ensureOrderDte } from "./emit";
import { resetMockDte } from "./mock";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_corr_${crypto.randomUUID().replaceAll("-", "")}`;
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
const actor = { id: "admin-correccion", email: "conta@example.com", role: "ACCOUNTING" as const };
const activity = actividadEconomica("45201");
if (!activity) throw new Error("CAT-019 no tiene 45201");

const correctedCcf = {
  receiverName: "Taller Corregido",
  receiverDocument: "06140101261010",
  receiverNrc: "22222222",
  activityCode: "45201",
  distrito: "06-23-14",
  addressLine: "Boulevard corregido 10",
  phone: "22223333",
  email: "taller@example.com",
};

async function paidOrder(options: { productName?: string; customerName?: string; fiscal?: Record<string, string | null> | null } = {}) {
  n += 1;
  const paidAt = new Date();
  const fiscal = options.fiscal === undefined ? {
    requestedDocumentType: "03",
    receiverName: "Taller MOCK-RECHAZO",
    receiverDocumentType: "36",
    receiverDocument: "06140101261010",
    receiverNrc: "11111111",
    activityCode: "45301",
    activityDescription: "descripcion escrita a mano",
    departamento: "06",
    municipio: "23",
    distrito: "14",
    addressLine: "Calle vieja 1",
  } : options.fiscal;
  return db.order.create({
    data: {
      orderNumber: `CAP-CORR-${n}`, customerName: options.customerName ?? "Cliente QA", customerEmail: "receptor@example.com", customerPhone: "7777-8888",
      status: "PAID_PENDING_SHIPMENT", subtotalCents: 2_598, taxCents: 339, shippingCents: 350, totalCents: 2_948, paidAt,
      accessTokenHash: hashOrderAccessToken(`token-corr-${n}`),
      items: { create: { productId, productNameSnapshot: options.productName ?? "Filtro de aceite", skuSnapshot: "FLT-001", brandSnapshot: "QA", unitPriceCents: 1_299, quantity: 2, taxCents: 299, lineTotalCents: 2_598 } },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-corr-${n}`, paidAt } },
      ...(fiscal ? { fiscalData: { create: fiscal } } : {}),
    },
  });
}

const sales = (orderId: string) => db.invoiceDte.findMany({ where: { orderId, kind: "SALE" }, orderBy: { createdAt: "asc" } });

describe.skipIf(!process.env.DATABASE_URL)("correct order fiscal data", () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
    const category = await db.productCategory.create({ data: { name: "DTE CORR", slug: "dte-corr" } });
    productId = (await db.product.create({ data: { name: "QA", sku: "DTE-CORR", slug: "dte-corr", brand: "QA", categoryId: category.id, priceCents: 1_299 } })).id;
  }, 60_000);
  beforeEach(async () => {
    vi.stubEnv("DTE_MODE", "mock");
    vi.stubEnv("DTE_CREDENTIALS_KEY", "test-only-dte-credentials-key-32-chars");
    vi.stubEnv("EMAIL_PROVIDER", "console");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await db.fiscalProfile.upsert({
      where: { id: "default" }, update: {},
      create: {
        legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts", nit: "06140101261010", nrc: "1234567",
        activityCode: "45301", activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
        departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1", phone: "22223333", email: "facturacion@example.com",
        encryptedCredentials: sealDteCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave" }),
        issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"),
        eventResponsibleName: "Ana Castillo", eventResponsibleDocType: "13", eventResponsibleDocNumber: "04567890-1",
      },
    });
  });
  afterEach(() => { resetMockDte(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${f.schema}" CASCADE`);
    await db.$disconnect();
  });

  it("corrects a rejected CCF and the reissued payload carries the new receptor", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    const [rejected] = await sales(order.id);
    expect(rejected.status).toBe("REJECTED");

    const saved = await correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: { ...correctedCcf, requestedDocumentType: "01" } as never });
    expect(saved).toEqual({ ok: true, kind: "rejected" });
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({
      requestedDocumentType: "03",
      receiverName: "Taller Corregido",
      receiverNrc: "22222222",
      activityCode: "45201",
      activityDescription: activity.descripcion,
      departamento: "06",
      municipio: "23",
      distrito: "14",
    });
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    expect(item).toMatchObject({ productNameSnapshot: "Filtro de aceite", unitPriceCents: 1_299, quantity: 2 });

    const log = await db.adminAuditLog.findFirstOrThrow({ where: { action: "dte.fiscal_data_updated", entityId: order.id } });
    expect(log).toMatchObject({ entityType: "OrderFiscalData", adminUserEmail: actor.email, adminUserId: actor.id, entityLabel: order.orderNumber });
    expect(log.metadata).toMatchObject({
      orderNumber: order.orderNumber,
      rejectedInvoiceId: rejected.id,
      changes: {
        receiverName: { before: "Taller MOCK-RECHAZO", after: "Taller Corregido" },
        receiverNrc: { before: "11111111", after: "22222222" },
        activityDescription: { before: "descripcion escrita a mano", after: activity.descripcion },
      },
    });

    const outcome = await reissueRejectedSale(rejected.id);
    expect(outcome).toMatchObject({ kind: "reissued", status: "ISSUED" });
    const [, fresh] = await sales(order.id);
    const payload = await db.dtePayload.findFirstOrThrow({ where: { invoiceId: fresh.id, kind: "ORIGINAL" } });
    expect(payload.payload).toMatchObject({
      receptor: { nombre: "Taller Corregido", nrc: "22222222", nit: "06140101261010", codActividad: "45201", descActividad: activity.descripcion },
    });
    expect(officialSchemaErrors("v4/fe-ccf-v4.json", payload.payload)).toEqual([]);
  });

  it("creates fiscal data for a rejected Factura that had none", async () => {
    const order = await paidOrder({ customerName: "Cliente MOCK-RECHAZO", fiscal: null, productName: "Filtro de aceite" });
    await ensureOrderDte(order.orderNumber);
    const [rejected] = await sales(order.id);
    expect(rejected.status).toBe("REJECTED");
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toBeNull();

    expect(await correctOrderFiscalData({
      orderNumber: order.orderNumber, actor,
      fields: { receiverName: "Cliente Corregido", receiverDocumentType: "13", receiverDocument: "123456789" },
    })).toEqual({ ok: true, kind: "rejected" });
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({
      requestedDocumentType: "01", receiverName: "Cliente Corregido", receiverDocumentType: "13", receiverDocument: "123456789",
    });

    expect(await reissueRejectedSale(rejected.id)).toMatchObject({ kind: "reissued", status: "ISSUED" });
    const [, fresh] = await sales(order.id);
    const payload = await db.dtePayload.findFirstOrThrow({ where: { invoiceId: fresh.id, kind: "ORIGINAL" } });
    expect(payload.payload).toMatchObject({ receptor: { nombre: "Cliente Corregido", numDocumento: "123456789", tipoDocumento: "13" } });
    expect(officialSchemaErrors("v2/fe-f-v2.json", payload.payload)).toEqual([]);
  });

  it("completes a paid CCF that could not be drafted and the next attempt issues it", async () => {
    const order = await paidOrder({
      fiscal: { requestedDocumentType: "03", receiverName: "Taller Incompleto" },
    });
    await ensureOrderDte(order.orderNumber);
    expect(await sales(order.id)).toHaveLength(0);

    expect(await correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: correctedCcf })).toEqual({ ok: true, kind: "pending" });
    await ensureOrderDte(order.orderNumber);
    const [issued] = await sales(order.id);
    expect(issued).toMatchObject({ status: "ISSUED", documentType: "03" });
    const payload = await db.dtePayload.findFirstOrThrow({ where: { invoiceId: issued.id, kind: "ORIGINAL" } });
    expect(payload.payload).toMatchObject({ receptor: { nrc: "22222222", nombre: "Taller Corregido" } });
    expect(officialSchemaErrors("v4/fe-ccf-v4.json", payload.payload)).toEqual([]);
  });

  it("refuses a role other than admin or accounting and does not write", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    await expect(correctOrderFiscalData({
      orderNumber: order.orderNumber, actor: { ...actor, role: "SUPPORT" }, fields: correctedCcf,
    })).rejects.toMatchObject({ code: "forbidden" });
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({ receiverNrc: "11111111" });
    expect(await db.adminAuditLog.count({ where: { entityId: order.id, action: "dte.fiscal_data_updated" } })).toBe(0);
  });

  it("refuses a sealed sale and leaves the fiscal data untouched", async () => {
    const order = await paidOrder({ fiscal: {
      requestedDocumentType: "03", receiverName: "Taller Sellado", receiverDocumentType: "36", receiverDocument: "06140101261010",
      receiverNrc: "11111111", activityCode: "45301", activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
      departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle vieja 1",
    } });
    await ensureOrderDte(order.orderNumber);
    expect((await sales(order.id))[0].status).toBe("ISSUED");
    await expect(correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: correctedCcf })).rejects.toBeInstanceOf(FiscalCorrectionError);
    await expect(correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: correctedCcf })).rejects.toMatchObject({ code: "sealed" });
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({ receiverName: "Taller Sellado", receiverNrc: "11111111" });
  });

  it("refuses corrections while emission is manual", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    vi.stubEnv("DTE_MODE", "manual");
    await expect(correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: correctedCcf })).rejects.toMatchObject({ code: "manual_mode" });
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({ receiverName: "Taller MOCK-RECHAZO" });
  });

  it("rechecks the sale after another transaction releases the order row", async () => {
    const order = await paidOrder();
    const sale = await db.invoiceDte.create({
      data: {
        orderId: order.id, kind: "SALE", status: "REJECTED", documentType: "03", attempts: 1,
        generationCode: crypto.randomUUID(), controlNumber: `DTE-LOCK-${order.orderNumber}`,
      },
    });
    let markLocked: () => void = () => {};
    let releaseHold: () => void = () => {};
    const locked = new Promise<void>((resolve) => { markLocked = resolve; });
    const hold = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE "orderNumber" = ${order.orderNumber} FOR UPDATE`;
      markLocked();
      await new Promise<void>((resolve) => { releaseHold = resolve; });
      await tx.invoiceDte.update({ where: { id: sale.id }, data: { status: "ISSUED", receptionSeal: "SELLO-PRUEBA" } });
    }, { timeout: 10_000 });

    await locked;
    let early: unknown;
    const correction = correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: correctedCcf }).then(
      (result) => { early ??= result; return result; },
      (error: unknown) => { early ??= error; throw error; },
    );
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(early).toBeUndefined();
    releaseHold();
    await hold;
    await expect(correction).rejects.toMatchObject({ code: "sealed" });
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({ receiverNrc: "11111111" });
  }, 15_000);

  it("returns field errors and does not save an invalid NRC", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    const result = await correctOrderFiscalData({ orderNumber: order.orderNumber, actor, fields: { ...correctedCcf, receiverNrc: "1" } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors.receiverNrc).toMatch(/NRC/);
    expect(await db.orderFiscalData.findUnique({ where: { orderId: order.id } })).toMatchObject({ receiverNrc: "11111111" });
  });
});
