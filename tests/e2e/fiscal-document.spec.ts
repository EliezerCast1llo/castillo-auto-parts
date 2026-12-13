import { expect, test } from "@playwright/test";
import { addProductToCart, fillCustomerFields, prisma, ES } from "./helpers";
import { PRODUCT_CLAIMS } from "./fixtures/products";

// La reserva de productos de este spec; ver fixtures/products.ts.
const CLAIMS = PRODUCT_CLAIMS["fiscal-document.spec.ts"];

test.afterAll(async () => {
  await prisma.$disconnect();
});

const fiscalDataFor = async (customerEmail: string) =>
  (await prisma.order.findFirstOrThrow({ where: { customerEmail }, include: { fiscalData: true } })).fiscalData;

// La Factura de consumidor final es el camino por defecto y no pide nada: la ley
// prohíbe exigir documento de identidad en ventas menores a USD 25,000.
test("a default checkout asks for no fiscal data and records a Factura", async ({ page }) => {
  const email = `qa-factura-${Date.now()}@e2e.castilloautoparts.com`;
  await addProductToCart(page, CLAIMS.invoice.slug);
  await page.goto(ES("/checkout"));
  await fillCustomerFields(page, { email, name: "Cliente QA Factura", phone: "7777-4100" });

  await expect(page.getByRole("radio", { name: /^Factura/ })).toBeChecked();
  await expect(page.getByLabel("Documento en la factura")).toHaveValue("");
  await expect(page.getByLabel("Número de documento")).toHaveCount(0);
  await expect(page.getByText("Es opcional: puedes comprar sin dar tu documento.")).toBeVisible();

  await page.getByRole("button", { name: "Confirmar y pagar" }).click();
  await expect(page).toHaveURL(/\/payments\/mock\/MOCK-CAP-/);

  expect(await fiscalDataFor(email)).toMatchObject({ requestedDocumentType: "01", receiverDocument: null, receiverDocumentType: null });
});

test("a crédito fiscal checkout requires and records the taxpayer data", async ({ page }) => {
  const email = `qa-ccf-${Date.now()}@e2e.castilloautoparts.com`;
  await addProductToCart(page, CLAIMS.taxCredit.slug);
  await page.goto(ES("/checkout"));
  await fillCustomerFields(page, { email, name: "Cliente QA CCF", phone: "7777-4200" });

  await page.getByRole("radio", { name: /^Crédito fiscal/ }).check();

  // Sin los datos del contribuyente el navegador no deja enviar.
  await page.getByRole("button", { name: "Confirmar y pagar" }).click();
  await expect(page).toHaveURL(/\/checkout/);
  expect(await prisma.order.count({ where: { customerEmail: email } })).toBe(0);

  await page.getByLabel("Nombre o razón social").fill("Taller QA, S.A. de C.V.");
  await page.getByLabel("NIT", { exact: true }).fill("0614-150390-102-3");
  await page.getByLabel("NRC", { exact: true }).fill("98765-4");
  await page.getByLabel("Buscar giro por nombre o código").fill("reparacion mecanica");
  await page.getByLabel("Giro o actividad económica").selectOption("45201");
  await page.getByLabel("Distrito del domicilio fiscal").selectOption("06-22-17");
  await page.getByLabel("Dirección fiscal").fill("Boulevard QA #10, Soyapango");

  await page.getByRole("button", { name: "Confirmar y pagar" }).click();
  await expect(page).toHaveURL(/\/payments\/mock\/MOCK-CAP-/);

  expect(await fiscalDataFor(email)).toMatchObject({
    requestedDocumentType: "03",
    receiverName: "Taller QA, S.A. de C.V.",
    receiverDocumentType: "36",
    receiverDocument: "06141503901023",
    receiverNrc: "987654",
    activityCode: "45201",
    departamento: "06",
    municipio: "22",
    distrito: "17",
    addressLine: "Boulevard QA #10, Soyapango",
  });
});
