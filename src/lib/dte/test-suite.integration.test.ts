import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { TestSuiteError, runTestSuite, testSuiteCsv, testSuiteProgress, testSuiteRows } from "./test-suite";
import { MINIMUM_TESTS, syntheticDui } from "./test-suite-data";
import { deliverPendingDtes } from "./delivery";
import { sealDteCredentials } from "./credentials";
import { resetMockDte } from "./mock";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_suite_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.DATABASE_URL || "postgresql://localhost/unused");
  url.searchParams.set("schema", schema);
  return { schema, url: url.toString() };
});
vi.mock("../db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: new PrismaClient({ datasources: { db: { url: f.url } } }) };
});


describe.skipIf(!process.env.DATABASE_URL)("DTE minimum tests suite", () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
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

  it("issues every minimum test through the real paths and resumes where it left off", async () => {
    const lines: string[] = [];
    const partial = await runTestSuite({ limit: 10, log: (line) => lines.push(line) });
    expect(partial.factura).toBe(10);
    expect(await db.order.count({ where: { orderNumber: { startsWith: "PRUEBA-MH-" } } })).toBe(10);

    const done = await runTestSuite({ pollMs: 0 });
    for (const [kind, minimum] of Object.entries(MINIMUM_TESTS)) expect(done[kind as keyof typeof done]).toBeGreaterThanOrEqual(minimum);
    expect(done).toEqual(await testSuiteProgress());
    // Una corrida mas no emite nada.
    const before = await db.invoiceDte.count();
    await runTestSuite();
    expect(await db.invoiceDte.count()).toBe(before);

    // Contingencia: cinco eventos sellados, cada uno con un lote de dos facturas selladas.
    const batches = await db.dteContingencyBatch.findMany({ include: { invoices: true } });
    expect(batches).toHaveLength(5);
    for (const batch of batches) {
      expect(batch.eventSeal).toBeTruthy();
      expect(batch.lotCode).toBeTruthy();
      expect(batch.invoices.map((i) => i.status)).toEqual(["ISSUED", "ISSUED"]);
    }
    const rows = await testSuiteRows();
    expect(rows.filter((r) => r.tipo === "Evento de contingencia")).toHaveLength(5);
    expect(rows.find((r) => r.tipo === "Nota de crédito")).toMatchObject({ estado: "ISSUED", sello: expect.stringMatching(/^MOCK/) });
    expect(testSuiteCsv(rows).split("\n")[0]).toBe("orden,tipo,estado,numero_control,codigo_generacion,sello,fecha,mensaje");

    // Ninguna orden sintetica le escribe a nadie.
    await deliverPendingDtes(500);
    expect(await db.invoiceDte.count({ where: { deliveredAt: { not: null } } })).toBe(0);
    // Ni aparece en la bodega: ya estan entregadas.
    expect(await db.order.count({ where: { orderNumber: { startsWith: "PRUEBA-MH-" }, status: { not: "DELIVERED" } } })).toBe(0);
  }, 120_000);

  it("refuses to run against the production environment", async () => {
    await db.fiscalProfile.update({ where: { id: "default" }, data: { environment: "production" } });
    try {
      await expect(runTestSuite()).rejects.toMatchObject({ code: "not_test_environment" });
      await expect(runTestSuite()).rejects.toBeInstanceOf(TestSuiteError);
    } finally {
      await db.fiscalProfile.update({ where: { id: "default" }, data: { environment: "test" } });
    }
  });

  it("generates valid DUIs", () => {
    for (let i = 0; i < 50; i++) {
      const [body, check] = syntheticDui(i).split("-");
      const sum = [...body].reduce((t, d, k) => t + Number(d) * (9 - k), 0);
      expect(Number(check)).toBe((10 - (sum % 10)) % 10);
    }
  });
});
