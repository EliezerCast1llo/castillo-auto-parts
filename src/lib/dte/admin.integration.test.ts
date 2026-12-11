import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { hashOrderAccessToken } from "../order-access-token";
import { DteAdminError, reissueRejectedSale, retryDte } from "./admin";
import { sealDteCredentials } from "./credentials";
import { ensureOrderDte } from "./emit";
import { runDteMaintenance } from "./maintenance";
import { setMockDteOutage } from "./mock";
import { resetMockDte } from "./mock";
import { orderFiscalState } from "./reversal";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_admin_${crypto.randomUUID().replaceAll("-", "")}`;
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

async function paidOrder(productName = "Filtro de aceite", customerEmail = "maria@example.com") {
  n += 1;
  const paidAt = new Date();
  return db.order.create({
    data: {
      orderNumber: `CAP-ADM-${n}`, customerName: "María Pérez", customerEmail, customerPhone: "7777-8888",
      status: "PAID_PENDING_SHIPMENT", subtotalCents: 2_598, taxCents: 339, shippingCents: 350, totalCents: 2_948, paidAt,
      accessTokenHash: hashOrderAccessToken(`token-${n}`),
      items: { create: { productId, productNameSnapshot: productName, skuSnapshot: "FLT-001", brandSnapshot: "QA", unitPriceCents: 1_299, quantity: 2, taxCents: 299, lineTotalCents: 2_598 } },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-${n}`, paidAt } },
    },
  });
}
const sales = (orderId: string) => db.invoiceDte.findMany({ where: { orderId, kind: "SALE" }, orderBy: { createdAt: "asc" }, include: { events: { orderBy: { createdAt: "asc" } } } });

describe.skipIf(!process.env.DATABASE_URL)("DTE admin operations", () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
    const category = await db.productCategory.create({ data: { name: "DTE ADM", slug: "dte-adm" } });
    productId = (await db.product.create({ data: { name: "QA", sku: "DTE-ADM", slug: "dte-adm", brand: "QA", categoryId: category.id, priceCents: 1_299 } })).id;
  }, 60_000);
  beforeEach(async () => {
    vi.stubEnv("DTE_MODE", "mock");
    vi.stubEnv("DTE_CREDENTIALS_KEY", "test-only-dte-credentials-key-32-chars");
    vi.stubEnv("EMAIL_PROVIDER", "console");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const responsible = { eventResponsibleName: "Ana Castillo", eventResponsibleDocType: "13", eventResponsibleDocNumber: "04567890-1" };
    await db.fiscalProfile.upsert({
      where: { id: "default" }, update: {},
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

  it("reissues a rejected sale as a new document once the cause is fixed", async () => {
    const order = await paidOrder("Pieza MOCK-RECHAZO");
    await ensureOrderDte(order.orderNumber);
    const [rejected] = await sales(order.id);
    expect(rejected.status).toBe("REJECTED");

    await db.orderItem.updateMany({ where: { orderId: order.id }, data: { productNameSnapshot: "Pieza corregida" } });
    const outcome = await reissueRejectedSale(rejected.id);
    expect(outcome).toMatchObject({ kind: "reissued", status: "ISSUED" });

    const [old, fresh] = await sales(order.id);
    expect(old).toMatchObject({ id: rejected.id, status: "REJECTED", supersededAt: expect.any(Date) });
    expect(old.events.map((e) => e.type)).toContain("superseded");
    expect(fresh).toMatchObject({ id: outcome.invoiceId, status: "ISSUED", supersededAt: null });
    expect(fresh.generationCode).not.toBe(old.generationCode);
    expect(fresh.controlNumber).not.toBe(old.controlNumber);
    // La venta viva de la orden es la nueva: es la que se puede revertir.
    expect(await orderFiscalState(db as never, order.id)).toMatchObject({ kind: "sealed", saleId: fresh.id });
    // Una sola vez.
    await expect(reissueRejectedSale(rejected.id)).rejects.toMatchObject({ code: "not_reissuable" });
    await expect(reissueRejectedSale(fresh.id)).rejects.toMatchObject({ code: "not_reissuable" });
  });

  it("waits while a rejection might still hide a seal from an earlier send", async () => {
    const order = await paidOrder("Pieza MOCK-RECHAZO");
    await ensureOrderDte(order.orderNumber);
    const [rejected] = await sales(order.id);
    await db.invoiceDte.update({ where: { id: rejected.id }, data: { attempts: 2 } });
    await expect(reissueRejectedSale(rejected.id)).rejects.toBeInstanceOf(DteAdminError);
    await expect(reissueRejectedSale(rejected.id)).rejects.toMatchObject({ code: "late_seal_pending" });
    expect(await reissueRejectedSale(rejected.id, new Date(Date.now() + 31 * 60_000))).toMatchObject({ kind: "reissued" });
  });

  it("does not reissue when Hacienda did seal the rejected document", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    const [sealed] = await sales(order.id);
    // El rechazo quedo registrado, pero Hacienda tiene el sello (p. ej. rechazo por duplicado).
    await db.invoiceDte.update({ where: { id: sealed.id }, data: { status: "REJECTED", receptionSeal: null } });
    expect(await reissueRejectedSale(sealed.id)).toEqual({ kind: "recovered", invoiceId: sealed.id });
    const all = await sales(order.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: "ISSUED", receptionSeal: expect.stringMatching(/^MOCK/) });
  });

  it("lets the cron finish a reissue that could not create the new document", async () => {
    const order = await paidOrder("Pieza MOCK-RECHAZO");
    await ensureOrderDte(order.orderNumber);
    const [rejected] = await sales(order.id);
    await db.orderItem.updateMany({ where: { orderId: order.id }, data: { productNameSnapshot: "Pieza corregida" } });
    // Se reemplaza, pero la venta nueva no llega a crearse (se simula borrando lo que se creo).
    await reissueRejectedSale(rejected.id);
    const fresh = (await sales(order.id))[1];
    await db.dteEvent.deleteMany({ where: { invoiceId: fresh.id } });
    await db.dtePayload.deleteMany({ where: { invoiceId: fresh.id } });
    await db.invoiceDte.delete({ where: { id: fresh.id } });
    await db.order.update({ where: { id: order.id }, data: { paidAt: new Date(Date.now() - 10 * 60_000) } });
    await runDteMaintenance();
    const [, again] = await sales(order.id);
    expect(again).toMatchObject({ status: "ISSUED", supersededAt: null });
  });

  it("retries a document in flight right away", async () => {
    const order = await paidOrder();
    setMockDteOutage(true);
    await ensureOrderDte(order.orderNumber);
    const [stuck] = await sales(order.id);
    expect(stuck).toMatchObject({ status: "TRANSMITTING", lastErrorCode: "PROVIDER_UNAVAILABLE" });
    setMockDteOutage(false);
    // Aun dentro de su toma: el cron no lo tocaria todavia, el reintento manual si.
    expect(await retryDte(stuck.id)).toBe("ISSUED");
    const [done] = await sales(order.id);
    expect(done.events.map((e) => e.type)).toContain("manual_retry");
    await expect(retryDte(stuck.id)).rejects.toMatchObject({ code: "not_retryable" });
  });
});
