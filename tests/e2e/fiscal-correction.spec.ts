import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { hashPassword } from "../../src/lib/admin-credentials";
import { prisma } from "./helpers";

const ROLE_PASSWORD = "RolePassword123!";
const emails: Record<"ACCOUNTING" | "SUPPORT" | "MARKETING", string> = {
  ACCOUNTING: "",
  SUPPORT: "",
  MARKETING: "",
};

test.beforeAll(async () => {
  const passwordHash = await hashPassword(ROLE_PASSWORD);
  const runId = `${Date.now()}`;
  for (const role of ["ACCOUNTING", "SUPPORT", "MARKETING"] as const) {
    const email = `${role.toLowerCase()}-dte-${runId}@e2e.castilloautoparts.com`;
    await prisma.user.upsert({
      where: { email },
      update: { isActive: true, passwordHash, role, twoFactorEnabled: false },
      create: { email, isActive: true, name: `E2E ${role}`, passwordHash, role, twoFactorEnabled: false },
    });
    emails[role] = email;
  }
});

test.beforeEach(async ({ page }, testInfo) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": testIpFor(testInfo.title) });
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

test("accounting corrects a rejected receptor and the reissue is sealed", async ({ page }) => {
  test.setTimeout(60_000);
  const orderNumber = `CAP-CORR-${Date.now()}`;
  const orderId = await rejectedSale(orderNumber);
  await login(page, emails.ACCOUNTING, "/admin/dte");
  await expect(page.getByRole("heading", { name: "Facturación electrónica" })).toBeVisible();

  const row = page.getByRole("listitem").filter({ hasText: orderNumber });
  await row.getByRole("link", { name: "Corregir datos fiscales" }).click();
  await expect(page.getByRole("heading", { name: "Corregir datos fiscales" })).toBeVisible();
  await page.getByLabel("NRC").fill("22222222");
  await page.getByRole("button", { name: "Guardar datos fiscales" }).click();
  await expect(page.getByText("Datos fiscales guardados. Pulsa Reemitir para generar un documento nuevo con estos datos.")).toBeVisible();

  await saveFiscalProfile();
  await page.getByRole("listitem").filter({ hasText: orderNumber }).getByRole("button", { name: "Reemitir" }).click();
  await expect(page.getByText(/Venta reemitida con un documento nuevo/)).toBeVisible();

  const sales = await prisma.invoiceDte.findMany({ where: { orderId, kind: "SALE" }, orderBy: { createdAt: "asc" }, include: { payloads: true } });
  expect(sales.map((sale) => sale.status)).toEqual(["REJECTED", "ISSUED"]);
  expect(sales[1]?.payloads[0]?.payload).toMatchObject({ receptor: { nrc: "22222222" } });
  expect(await prisma.orderFiscalData.findUnique({ where: { orderId } })).toMatchObject({ receiverNrc: "22222222", requestedDocumentType: "03" });
});

test("an invalid NRC stays on the form and is not saved", async ({ page }) => {
  const orderNumber = `CAP-CORR-BAD-${Date.now()}`;
  const orderId = await rejectedSale(orderNumber);
  await login(page, emails.ACCOUNTING, `/admin/dte/corregir/${orderNumber}`);
  await page.getByLabel("NRC").fill("1");
  await page.getByRole("button", { name: "Guardar datos fiscales" }).click();
  await expect(page.getByText("El NRC debe tener de 2 a 8 dígitos.")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/admin/dte/corregir/${orderNumber}`));
  expect(await prisma.orderFiscalData.findUnique({ where: { orderId } })).toMatchObject({ receiverNrc: "11111111" });
});

test("support and marketing cannot open the fiscal correction", async ({ page }) => {
  const passwordHash = await hashPassword(ROLE_PASSWORD);
  const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;

  async function roleEmail(role: "SUPPORT" | "MARKETING") {
    const email = `${role.toLowerCase()}-corr-${stamp}@e2e.castilloautoparts.com`;
    await prisma.user.upsert({
      where: { email },
      update: { isActive: true, passwordHash, role, twoFactorEnabled: false },
      create: { email, isActive: true, name: `E2E ${role}`, passwordHash, role, twoFactorEnabled: false },
    });
    return email;
  }

  await login(page, await roleEmail("SUPPORT"), "/admin/orders");
  await expect(page.getByRole("heading", { exact: true, name: "Órdenes" })).toBeVisible();
  await expect(page.getByText("Soporte", { exact: true })).toBeVisible();

  await page.goto("/admin/dte");
  await expect(page).toHaveURL(/\/admin\/orders/);
  await expect(page.getByRole("heading", { name: "Facturación electrónica" })).toHaveCount(0);

  await page.goto("/admin/dte/corregir/CAP-1");
  await expect(page).toHaveURL(/\/admin\/orders/);

  await page.getByRole("button", { name: "Salir", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/login/);

  await login(page, await roleEmail("MARKETING"), "/admin/products");
  await expect(page.getByRole("heading", { name: "Productos e inventario" })).toBeVisible();
  await expect(page.getByText("Marketing", { exact: true })).toBeVisible();

  await page.goto("/admin/dte");
  await expect(page).toHaveURL(/\/admin\/products/);
  await page.goto("/admin/dte/corregir/CAP-1");
  await expect(page).toHaveURL(/\/admin\/products/);
});

async function login(page: Page, email: string, nextPath: string) {
  await page.goto(`/admin/login?next=${encodeURIComponent(nextPath)}`);
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(ROLE_PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
}

async function rejectedSale(orderNumber: string) {
  const product = await prisma.product.findFirstOrThrow({ select: { id: true, sku: true, brand: true } });
  const paidAt = new Date();
  const order = await prisma.order.create({
    data: {
      orderNumber,
      customerName: "Taller QA",
      customerEmail: `${orderNumber.toLowerCase()}@e2e.castilloautoparts.com`,
      customerPhone: "77778888",
      status: "PAID_PENDING_SHIPMENT",
      subtotalCents: 2_598,
      taxCents: 339,
      shippingCents: 350,
      totalCents: 2_948,
      paidAt,
      items: {
        create: {
          productId: product.id,
          productNameSnapshot: "Filtro de aceite",
          skuSnapshot: product.sku,
          brandSnapshot: product.brand,
          unitPriceCents: 1_299,
          quantity: 2,
          taxCents: 299,
          lineTotalCents: 2_598,
        },
      },
      payment: { create: { provider: "mock", status: "PAID", amountCents: 2_948, externalPaymentId: `pay-${orderNumber}`, paidAt } },
      fiscalData: {
        create: {
          requestedDocumentType: "03",
          receiverName: "Taller QA",
          receiverDocumentType: "36",
          receiverDocument: "06140101261010",
          receiverNrc: "11111111",
          activityCode: "45301",
          activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
          departamento: "06",
          municipio: "23",
          distrito: "14",
          addressLine: "Calle de prueba 1",
        },
      },
      invoices: {
        create: {
          kind: "SALE",
          status: "REJECTED",
          documentType: "03",
          schemaVersion: 4,
          environment: "00",
          generationCode: randomUUID().toUpperCase(),
          controlNumber: `DTE-E2E-${randomUUID().slice(0, 8).toUpperCase()}`,
          totalCents: 2_948,
          attempts: 1,
          errorMessage: "CALCULO INCORRECTO (mock)",
        },
      },
    },
  });
  return order.id;
}

/** Mismo sobre AES-GCM que `src/lib/sealed-box.ts`, para dejar credenciales de prueba sin importar código de servidor. */
function sealFiscalCredentials(credentials: { apiPassword: string; certPassword: string }) {
  const secret = process.env.DTE_CREDENTIALS_KEY ?? "";
  if (secret.length < 32) throw new Error("DTE_CREDENTIALS_KEY missing");
  const purpose = "dte:fiscal-credentials";
  const key = createHash("sha256").update(`${purpose}\0${secret}`).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(credentials)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

async function saveFiscalProfile() {
  const encryptedCredentials = sealFiscalCredentials({ apiPassword: "Contrasena-Api-01!", certPassword: "clave-e2e" });
  const data = {
    legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.",
    tradeName: "Castillo Auto Parts",
    nit: "06140101261010",
    nrc: "1234567",
    activityCode: "45301",
    activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
    departamento: "06",
    municipio: "23",
    distrito: "14",
    addressLine: "Calle de prueba #1",
    phone: "22223333",
    email: "facturacion@e2e.castilloautoparts.com",
    encryptedCredentials,
    issueOrdersPaidFrom: new Date("2026-01-01T00:00:00Z"),
    environment: "test",
    eventResponsibleName: "Ana Castillo",
    eventResponsibleDocType: "13",
    eventResponsibleDocNumber: "04567890-1",
  };
  await prisma.fiscalProfile.upsert({ where: { id: "default" }, update: data, create: data });
}

function testIpFor(value: string) {
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `198.51.${(hash % 200) + 1}.${((hash >>> 8) % 200) + 1}`;
}
