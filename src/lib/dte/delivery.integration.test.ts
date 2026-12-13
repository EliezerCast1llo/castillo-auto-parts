import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { consoleEmailProvider } from "../email/console-provider";
import { hashOrderAccessToken } from "../order-access-token";
import { sealDteCredentials } from "./credentials";
import { ensureOrderDte } from "./emit";
import { runDteMaintenance } from "./maintenance";
import { resetMockDte } from "./mock";
import { createReversalDraft } from "./reversal";
import { resumeDte } from "./emit";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_delivery_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.DATABASE_URL || "postgresql://localhost/unused");
  url.searchParams.set("schema", schema);
  return { schema, url: url.toString(), admin: null as null | { role: string }, customerId: null as null | string };
});
vi.mock("../db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: new PrismaClient({ datasources: { db: { url: f.url } } }) };
});
// La ruta de descarga consulta las sesiones: aqui se fijan a mano.
vi.mock("@/lib/admin-auth", () => ({ getSessionAdminUser: async () => f.admin }));
vi.mock("@/lib/auth", () => ({ auth: async () => (f.customerId ? { user: { id: f.customerId } } : null) }));

let productId: string;
let n = 0;

async function paidOrder(customerEmail = "maria@example.com") {
  n += 1;
  const paidAt = new Date();
  return db.order.create({
    data: {
      orderNumber: `CAP-DLV-${n}`, customerName: "María Pérez", customerEmail, customerPhone: "7777-8888",
      status: "PAID_PENDING_SHIPMENT", subtotalCents: 2_598, taxCents: 339, shippingCents: 350, totalCents: 2_948, paidAt,
      accessTokenHash: hashOrderAccessToken(`token-${n}`),
      items: { create: { productId, productNameSnapshot: "Filtro de aceite", skuSnapshot: "FLT-001", brandSnapshot: "QA", unitPriceCents: 1_299, quantity: 2, taxCents: 299, lineTotalCents: 2_598 } },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-${n}`, paidAt } },
    },
  });
}
const sale = (orderId: string) => db.invoiceDte.findFirstOrThrow({ where: { orderId, kind: "SALE" }, include: { events: { orderBy: { createdAt: "asc" } } } });

describe.skipIf(!process.env.DATABASE_URL)("DTE delivery", () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
    const category = await db.productCategory.create({ data: { name: "DTE DLV", slug: "dte-dlv" } });
    productId = (await db.product.create({ data: { name: "QA", sku: "DTE-DLV", slug: "dte-dlv", brand: "QA", categoryId: category.id, priceCents: 1_299 } })).id;
  }, 60_000);
  beforeEach(async () => {
    vi.stubEnv("DTE_MODE", "mock");
    vi.stubEnv("DTE_CREDENTIALS_KEY", "test-only-dte-credentials-key-32-chars");
    vi.stubEnv("EMAIL_PROVIDER", "console");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    f.admin = null; f.customerId = null;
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

  it("emails the sealed document once, with its PDF and its signed and sealed JSON", async () => {
    const send = vi.spyOn(consoleEmailProvider, "sendEmail");
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    expect(send).not.toHaveBeenCalled(); // el pago no espera al correo
    await runDteMaintenance();
    await runDteMaintenance();

    expect(send).toHaveBeenCalledTimes(1);
    const invoice = await sale(order.id);
    const [message] = send.mock.calls[0];
    expect(message).toMatchObject({ to: "maria@example.com", idempotencyKey: `dte-delivery:${invoice.id}`, subject: `[PRUEBAS] Factura electrónica ${invoice.controlNumber}` });
    expect(message.text).toContain(invoice.receptionSeal!);
    expect(message.text).toContain(`codGen=${invoice.generationCode}`);
    const [pdf, json] = message.attachments!;
    expect(pdf).toMatchObject({ filename: `${invoice.generationCode}.pdf`, contentType: "application/pdf" });
    expect(pdf.content.subarray(0, 5).toString()).toBe("%PDF-");
    const parsed = JSON.parse(json.content.toString());
    expect(parsed).toMatchObject({ identificacion: { codigoGeneracion: invoice.generationCode }, selloRecibido: invoice.receptionSeal });
    expect(parsed.firmaElectronica).toMatch(/^mock-jws\./);

    expect(invoice.deliveredAt).toBeInstanceOf(Date);
    expect(invoice.events.map((e) => e.type)).toContain("delivered");
    expect(await db.emailLog.findFirstOrThrow({ where: { template: "dte_delivery" } })).toMatchObject({ status: "SENT", recipient: "maria@example.com" });
  });

  it("retries a failed send on the next pass", async () => {
    const send = vi.spyOn(consoleEmailProvider, "sendEmail").mockRejectedValueOnce(new Error("down"));
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    await runDteMaintenance();
    expect((await sale(order.id)).deliveredAt).toBeNull();
    await runDteMaintenance();
    expect(send).toHaveBeenCalledTimes(2);
    const invoice = await sale(order.id);
    expect(invoice.deliveredAt).toBeInstanceOf(Date);
    expect(invoice.events.map((e) => e.type)).toEqual(expect.arrayContaining(["delivery_failed", "delivered"]));
  });

  it("tells the receiver when the document is voided", async () => {
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    await runDteMaintenance();
    const send = vi.spyOn(consoleEmailProvider, "sendEmail");
    const invoice = await sale(order.id);
    const id = await db.$transaction((tx) => createReversalDraft(tx, { saleId: invoice.id, action: "INVALIDATION", reason: "El cliente devolvió el producto" }));
    await resumeDte(id);
    await runDteMaintenance();
    await runDteMaintenance();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ subject: `[PRUEBAS] Factura electrónica ${invoice.controlNumber} invalidada` });
    expect(send.mock.calls[0][0].attachments).toHaveLength(1);
    expect(await sale(order.id)).toMatchObject({ status: "VOIDED", voidNoticeSentAt: expect.any(Date) });
  });

  it("lets only whoever can see the order download the document", async () => {
    const { GET } = await import("@/app/api/dte/[invoiceId]/[format]/route");
    const order = await paidOrder();
    await ensureOrderDte(order.orderNumber);
    const invoice = await sale(order.id);
    const get = (format: string, query = "") =>
      GET(new Request(`http://localhost/api/dte/${invoice.id}/${format}${query}`), { params: Promise.resolve({ invoiceId: invoice.id, format }) });

    expect((await get("pdf")).status).toBe(404);
    expect((await get("pdf", "?token=otro")).status).toBe(404);
    expect((await get("xml", `?token=token-${n}`)).status).toBe(404);

    const pdf = await get("pdf", `?token=token-${n}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toBe(`attachment; filename="${invoice.generationCode}.pdf"`);
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");

    f.admin = { role: "WAREHOUSE" };
    const json = await get("json");
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({ selloRecibido: invoice.receptionSeal });
    f.admin = { role: "MARKETING" };
    expect((await get("json")).status).toBe(404);

    f.admin = null;
    const user = await db.user.create({ data: { email: `cliente-${n}@example.com` } });
    await db.order.update({ where: { id: order.id }, data: { userId: user.id } });
    f.customerId = "otro-usuario";
    expect((await get("json")).status).toBe(404);
    f.customerId = user.id;
    expect((await get("json")).status).toBe(200);
  });
});
