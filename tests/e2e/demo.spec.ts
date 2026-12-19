import { expect, test } from "@playwright/test";
import { prisma, addProductToCart } from "./helpers";

test.skip(process.env.SITE_MODE !== "demo", "Dedicated production demo build: npm run test:demo");
test.describe.configure({ mode: "serial" });
test.afterAll(async () => { await prisma.$disconnect(); });

async function commerceSnapshot() {
  return {
    orders: await prisma.order.count(), payments: await prisma.payment.count(),
    fiscal: await prisma.orderFiscalData.count(), invoices: await prisma.invoiceDte.count(),
    addresses: await prisma.address.count(), shipments: await prisma.shipment.count(),
    stock: await prisma.inventoryStock.findMany({ select: { id: true, quantityReserved: true, quantityOnHand: true }, orderBy: { id: "asc" } }),
  };
}

test("demo is browsable in both languages and is not indexable", async ({ page, request }) => {
  const product = await prisma.product.findFirstOrThrow({ where: { isActive: true } });
  for (const locale of ["es", "en"]) {
    for (const path of ["", "/catalog", `/product/${product.slug}`, "/cart"]) {
      const response = await page.goto(`/${locale}${path}`);
      expect(response?.status()).toBe(200);
      expect(response?.headers()["x-robots-tag"]).toContain("noindex");
      await expect(page.getByTestId("demo-banner")).toContainText(locale === "es" ? "Versión de demostración" : "Demo version");
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    }
  }
  for (const path of ["/es/vehiculos/toyota", "/es/ayuda"]) expect((await page.goto(path))?.status()).toBe(200);
  expect(await (await request.get("/robots.txt")).text()).toContain("Disallow: /");
});

test("vehicle search, cart editing and direct checkout POST never create commerce records", async ({ page, request }) => {
  const before = await commerceSnapshot();
  await page.goto("/es");
  await page.locator('select[name="vehicleMake"]').selectOption("Toyota");
  await page.locator('select[name="vehicleModel"]').selectOption("Corolla");
  await page.locator('select[name="vehicleYear"]').selectOption("2015");
  await page.getByRole("button", { name: "Buscar repuestos" }).click();
  await expect(page).toHaveURL(/catalog\?.*vehicleMake=Toyota/);
  const product = await prisma.product.findFirstOrThrow({ where: { isActive: true, inventoryStocks: { some: { quantityOnHand: { gte: 5 }, quantityReserved: 0 } } } });
  await addProductToCart(page, product.slug);
  await page.getByRole("button", { name: "Aumentar cantidad" }).click();
  await expect(page.getByRole("link", { name: /Ver carrito, 2 productos/ })).toBeVisible();
  await page.getByRole("button", { name: "Disminuir cantidad" }).click();
  await expect(page.getByRole("link", { name: /Ver carrito, 1 producto/ })).toBeVisible();
  await page.getByRole("link", { name: "Continuar al pago" }).click();
  const pay = page.getByRole("button", { name: "Confirmar y pagar" });
  await expect(pay).toBeDisabled();
  await expect(page.getByText("El pago está deshabilitado", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "WhatsApp", exact: true })).toBeVisible();
  await page.getByLabel("Nombre completo").fill("Demo Customer");
  await page.getByLabel("Email", { exact: true }).fill("demo-checkout@example.com");
  await page.getByLabel("Teléfono", { exact: true }).fill("77777777");
  // Remove client-only restrictions, then replay the real action as an HTTP POST.
  await pay.evaluate((button) => { (button as HTMLButtonElement).disabled = false; });
  const submission = page.waitForRequest((r) => r.method() === "POST" && Boolean(r.headers()["next-action"]));
  await pay.click();
  const action = await submission;
  await expect(page).toHaveURL(/checkout\?estado=demo_disabled/);
  const replay = await request.post(action.url(), { headers: action.headers(), data: action.postDataBuffer()!, maxRedirects: 0 });
  expect([200, 303]).toContain(replay.status());
  expect(replay.headers()["x-action-redirect"]).toContain("demo_disabled");
  expect(await commerceSnapshot()).toEqual(before);
  await page.goto("/es/cart");
  await page.getByRole("button", { name: "Eliminar del carrito" }).click();
  await expect(page.getByRole("heading", { name: "Tu carrito está vacío" })).toBeVisible();
});

test("mock payments, provider webhooks, quotes and registration are disabled", async ({ page, request }) => {
  const before = await commerceSnapshot();
  expect((await request.get("/es/payments/mock/demo-id")).status()).toBe(404);
  for (const provider of ["wompi", "boxful"]) {
    expect((await request.post(`/api/webhooks/${provider}`, { data: { event: "demo" } })).status()).toBe(404);
  }
  const rates = await request.post("/api/shipping/rates", { data: {} });
  expect(await rates.json()).toEqual({ rates: [], reason: "demo_disabled" });
  const users = await prisma.user.count();
  await page.goto("/es/auth/register");
  await expect(page.getByText("El registro de clientes está deshabilitado", { exact: false })).toBeVisible();
  await expect(page.locator('input[name="password"]')).toHaveCount(0);
  expect(await prisma.user.count()).toBe(users);
  expect(await commerceSnapshot()).toEqual(before);
});

test("admin still requires login and authenticated mutations are read-only, even by POST", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.getByLabel("Correo electrónico").fill(process.env.ADMIN_SEED_EMAIL || "admin@castilloautoparts.com");
  await page.getByLabel("Contraseña").fill(process.env.ADMIN_SEED_PASSWORD || "admin123");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/admin\/orders/);
  await expect(page.getByRole("heading", { name: "Órdenes", exact: true })).toBeVisible();
  await page.goto("/admin/products");
  const before = await prisma.inventoryStock.findMany({ orderBy: { id: "asc" } });
  const form = page.locator("form").filter({ has: page.locator('input[name="productId"]') }).first();
  await expect(form.getByRole("button")).toBeDisabled();
  await form.evaluate((element) => {
    const fieldset = element.closest("fieldset");
    if (fieldset) fieldset.disabled = false;
  });
  await form.locator('input[name="quantityOnHand"]').fill("9999");
  const submission = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/admin/products"));
  await form.getByRole("button").click();
  const action = await submission;
  await expect(page).toHaveURL(/admin\/orders\?estado=demo_read_only/);
  const headers = await action.allHeaders();
  delete headers["content-length"];
  const response = await page.request.post(action.url(), { headers, data: action.postDataBuffer()!, maxRedirects: 0 });
  expect([200, 303]).toContain(response.status());
  expect(response.headers()["x-action-redirect"] || response.headers().location).toContain("demo_read_only");
  expect(await prisma.inventoryStock.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  expect((await page.request.post("/api/admin/upload-image", { multipart: { productId: "demo" } })).status()).toBe(403);
  expect((await page.request.delete("/api/admin/delete-image", { data: { imageId: "demo" } })).status()).toBe(403);
  await page.getByRole("button", { name: "Salir", exact: true }).click();
  await expect(page).toHaveURL(/admin\/login/);
});
