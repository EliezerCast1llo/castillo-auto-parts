import { expect, test } from "@playwright/test";
import { addProductToCart, fillCustomerFields, prisma, ES } from "./helpers";
import { PRODUCT_CLAIMS } from "./fixtures/products";

// La reserva de productos de este spec; ver fixtures/products.ts.
const CLAIMS = PRODUCT_CLAIMS["fiscal-reversal.spec.ts"];
const ADMIN_EMAIL = process.env.ADMIN_SEED_EMAIL || "admin@castilloautoparts.com";
const ADMIN_PASSWORD = process.env.ADMIN_SEED_PASSWORD || "admin123";

test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.77.41.9" });
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

// E2E corre con firmador y Hacienda simulados (DTE_MODE=mock): nada de esto es un documento
// fiscal real. Cubre el recorrido completo: perfil fiscal, venta sellada e invalidación.
test("an admin sets the fiscal profile, a sale gets its Factura and cancelling it invalidates the document", async ({ page }) => {
  // Recorrido largo (admin, compra, admin): con la suite en paralelo no cabe en los 30 s por defecto.
  test.setTimeout(90_000);
  await page.goto(`/admin/login?next=${encodeURIComponent("/admin/settings/fiscal")}`);
  await page.getByLabel("Correo electrónico").fill(ADMIN_EMAIL);
  await page.getByLabel("Contraseña").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Perfil fiscal" })).toBeVisible();
  await expect(page.getByText("Simulado: nada de lo emitido es un documento fiscal.")).toBeVisible();

  await page.getByLabel("Razón social").fill("Castillo Comercio y Tecnología, S.A.S. de C.V.");
  await page.getByLabel("Nombre comercial").fill("Castillo Auto Parts");
  await page.getByLabel("NIT", { exact: true }).fill("0614-010126-101-0");
  await page.getByLabel("NRC", { exact: true }).fill("123456-7");
  await page.getByLabel("Actividad económica").selectOption("45301");
  await page.getByLabel("Distrito del domicilio fiscal").selectOption("06-23-14");
  await page.getByLabel("Dirección", { exact: true }).fill("Calle de prueba #1");
  await page.getByLabel("Teléfono", { exact: true }).fill("2222-3333");
  await page.getByLabel("Correo de facturación").fill("facturacion@e2e.castilloautoparts.com");
  await page.getByLabel("Nombre del responsable").fill("Ana Castillo");
  await page.getByLabel("Tipo de documento del responsable").selectOption("13");
  await page.getByLabel("Número de documento del responsable").fill("04567890-1");
  await page.getByLabel("Emitir para órdenes pagadas desde").fill("2026-01-01T00:00");
  await page.getByLabel("Contraseña de la API de Hacienda").fill("E2E-Api-Password-01");
  await page.getByLabel("Contraseña del certificado de firma").fill("e2e-cert-password");
  await page.getByRole("button", { name: "Guardar perfil fiscal" }).click();
  await expect(page.getByText("Perfil fiscal guardado.")).toBeVisible();
  // Las contraseñas no vuelven al navegador.
  await expect(page.getByLabel("Contraseña de la API de Hacienda")).toHaveValue("");
  await expect(page.getByText("Hay credenciales guardadas.")).toBeVisible();

  const email = `qa-reversal-${Date.now()}@e2e.castilloautoparts.com`;
  await addProductToCart(page, CLAIMS.invalidatedSale.slug);
  await page.goto(ES("/checkout"));
  await fillCustomerFields(page, { email, name: "Cliente QA Reversión", phone: "7777-4300" });
  await page.getByRole("button", { name: "Confirmar y pagar" }).click();
  await expect(page).toHaveURL(/\/payments\/mock\/MOCK-CAP-/);
  await page.getByRole("button", { name: "Simular pago aprobado" }).click();
  await expect(page.getByText("Orden creada")).toBeVisible();

  const order = await prisma.order.findFirstOrThrow({ where: { customerEmail: email } });
  const sale = () => prisma.invoiceDte.findFirst({ where: { orderId: order.id, kind: "SALE" } });
  await expect.poll(async () => (await sale())?.status).toBe("ISSUED");
  expect(await sale()).toMatchObject({ documentType: "01", environment: "00", totalCents: order.totalCents });

  await page.goto(`/admin/orders/${order.orderNumber}`);
  await expect(page.getByRole("heading", { name: "Documentos fiscales" })).toBeVisible();
  await expect(page.getByText("Documento de venta · Sellado")).toBeVisible();

  // Sin decisión fiscal la orden no cambia.
  await page.getByLabel("Estado de orden").selectOption("CANCELLED");
  await page.getByRole("button", { name: "Guardar estado" }).click();
  await expect(page.getByText(/Elige qué hacer con él antes de cancelar o reembolsar/)).toBeVisible();
  expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PAID_PENDING_SHIPMENT");

  await page.getByLabel("Estado de orden").selectOption("CANCELLED");
  await page.getByLabel("Acción fiscal").selectOption("INVALIDATION");
  await page.getByLabel("Motivo (opcional)").fill("El cliente canceló la compra");
  await page.getByRole("button", { name: "Guardar estado" }).click();
  await expect(page.getByText("Estado de orden actualizado.")).toBeVisible();
  await expect(page.getByText("Documento de venta · Invalidado")).toBeVisible();
  await expect(page.getByText("Invalidación · Sellado")).toBeVisible();

  expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");
  expect(await sale()).toMatchObject({ status: "VOIDED" });
  const invalidation = await prisma.invoiceDte.findFirstOrThrow({ where: { orderId: order.id, kind: "INVALIDATION" }, include: { payloads: true } });
  expect(invalidation).toMatchObject({ status: "ISSUED", relatedInvoiceId: (await sale())!.id });
  expect(invalidation.payloads[0].payload).toMatchObject({ motivo: { tipoAnulacion: 2, motivoAnulacion: "El cliente canceló la compra", nombreResponsable: "Ana Castillo" } });
});
