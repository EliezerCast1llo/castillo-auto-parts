import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { nextCorrelative } from "./sequence";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.DATABASE_URL || "postgresql://localhost/unused");
  url.searchParams.set("schema", schema);
  return { schema, url: url.toString() };
});
vi.mock("../db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: new PrismaClient({ datasources: { db: { url: f.url } } }) };
});

const order = (n: number) => db.order.create({
  data: {
    orderNumber: `CAP-DTE-${n}`, customerName: "QA", customerEmail: "qa@example.com", customerPhone: "77777777",
    subtotalCents: 1130, taxCents: 130, totalCents: 1130,
  },
});

describe.skipIf(!process.env.DATABASE_URL)("DTE schema guarantees", () => {
  beforeAll(() => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
  }, 60_000);
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${f.schema}" CASCADE`);
    await db.$disconnect();
  });

  it("allows one live sale per order, one live reversal per sale, and a replacement after voiding", async () => {
    const { id: orderId } = await order(1);
    const sale = await db.invoiceDte.create({ data: { orderId, kind: "SALE", documentType: "01", status: "ISSUED" } });
    await expect(db.invoiceDte.create({ data: { orderId, kind: "SALE", documentType: "03", status: "DRAFT" } }))
      .rejects.toMatchObject({ code: "P2002" });
    // Una sola reversion viva por venta; una rechazada deja de contar.
    const invalidation = await db.invoiceDte.create({ data: { orderId, kind: "INVALIDATION", status: "DRAFT", relatedInvoiceId: sale.id } });
    await expect(db.invoiceDte.create({ data: { orderId, kind: "RETURN_EVENT", status: "DRAFT", relatedInvoiceId: sale.id } }))
      .rejects.toMatchObject({ code: "P2002" });
    await db.invoiceDte.update({ where: { id: invalidation.id }, data: { status: "REJECTED" } });
    await db.invoiceDte.create({ data: { orderId, kind: "INVALIDATION", status: "ISSUED", relatedInvoiceId: sale.id } });
    await db.invoiceDte.update({ where: { id: sale.id }, data: { status: "VOIDED" } });
    await expect(db.invoiceDte.create({ data: { orderId, kind: "SALE", documentType: "01", status: "DRAFT" } })).resolves.toBeTruthy();
  });

  it("never repeats a generation code or a control number", async () => {
    const a = await order(2);
    const b = await order(3);
    const data = { kind: "SALE" as const, generationCode: "FF84E5DB-79C5-42CE-B415-EC510C53EFB5", controlNumber: "DTE-01-M001P001-000000000000001" };
    await db.invoiceDte.create({ data: { orderId: a.id, ...data } });
    await expect(db.invoiceDte.create({ data: { orderId: b.id, ...data, controlNumber: "DTE-01-M001P001-000000000000002" } }))
      .rejects.toMatchObject({ code: "P2002" });
    await expect(db.invoiceDte.create({ data: { orderId: b.id, ...data, generationCode: "00000000-0000-4000-8000-000000000000" } }))
      .rejects.toMatchObject({ code: "P2002" });
  });

  it("keeps the signed document write-once and the payload immutable", async () => {
    const { id: orderId } = await order(4);
    const invoice = await db.invoiceDte.create({ data: { orderId, kind: "SALE" } });
    const payload = await db.dtePayload.create({ data: { invoiceId: invoice.id, payload: { identificacion: { version: 2 } } } });
    await db.dtePayload.update({ where: { id: payload.id }, data: { signedDocument: "jws-1", signedAt: new Date() } });
    await db.dtePayload.update({ where: { id: payload.id }, data: { signedDocument: "jws-1" } });
    await expect(db.dtePayload.update({ where: { id: payload.id }, data: { signedDocument: "jws-2" } })).rejects.toThrow(/write-once/);
    await expect(db.dtePayload.update({ where: { id: payload.id }, data: { payload: { identificacion: { version: 3 } } } })).rejects.toThrow(/immutable/);
    expect((await db.dtePayload.findUniqueOrThrow({ where: { id: payload.id } })).signedDocument).toBe("jws-1");
  });

  it("hands out gapless, unique correlatives under concurrency, per sequence", async () => {
    const key = { documentType: "01", establishmentCode: "M001", pointOfSaleCode: "P001" };
    const values = await Promise.all(Array.from({ length: 25 }, () => db.$transaction((tx) => nextCorrelative(tx, key))));
    expect([...values].sort((x, y) => x - y)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(await db.$transaction((tx) => nextCorrelative(tx, { ...key, documentType: "03" }))).toBe(1);
    expect(await db.$transaction((tx) => nextCorrelative(tx, key))).toBe(26);
  });

  it("releases a correlative when its transaction rolls back", async () => {
    const key = { documentType: "05", establishmentCode: "M001", pointOfSaleCode: "P001" };
    await expect(db.$transaction(async (tx) => { await nextCorrelative(tx, key); throw new Error("rollback"); })).rejects.toThrow("rollback");
    expect(await db.$transaction((tx) => nextCorrelative(tx, key))).toBe(1);
  });
});
