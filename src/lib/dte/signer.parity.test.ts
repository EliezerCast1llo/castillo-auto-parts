import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildFactura } from "./builders/factura";
import { signDteLocally } from "./signer";
import { testCertificate } from "./test-helpers";

/**
 * Paridad con el firmador oficial: la misma entrada, firmada aqui y en la imagen
 * svfe-api-firmador, da el mismo JWS byte por byte. Solo corre con el firmador levantado:
 *
 *   docker compose --profile fiscal up -d firmador
 *   DTE_FIRMADOR_PARITY_URL=http://127.0.0.1:8113 npx vitest run src/lib/dte/signer.parity.test.ts
 *
 * Deja un certificado de prueba en `volumes/firmador/uploads/` y lo borra al terminar.
 */
const url = process.env.DTE_FIRMADOR_PARITY_URL;
const nit = "00000000000017";
const file = join(process.cwd(), "volumes/firmador/uploads", `${nit}.crt`);

describe.skipIf(!url)("signDteLocally parity with the official firmador", () => {
  const cert = testCertificate(nit, "Clave-Paridad-01");
  mkdirSync(join(process.cwd(), "volumes/firmador/uploads"), { recursive: true });
  writeFileSync(file, cert.xml);
  afterAll(() => rmSync(file, { force: true }));

  const official = async (dteJson: Record<string, unknown>, passwordPri = cert.password) => {
    const response = await fetch(`${url}/firmardocumento/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nit, activo: true, passwordPri, dteJson }),
    });
    return await response.json() as { status: string; body: unknown };
  };

  const factura = buildFactura({
    ambiente: "00", numeroControl: "DTE-01-M001P001-000000000000001", codigoGeneracion: "ff84e5db-79c5-42ce-b415-ec510c53efb5",
    issuedAt: new Date("2026-12-03T03:15:09Z"),
    emisor: {
      legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts", nit, nrc: "123456-7", activityCode: "45301",
      activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
      departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1, San Salvador",
      phone: "2222-3333", email: "facturacion@example.com", establishmentCode: "M001", pointOfSaleCode: "P001",
    },
    receptor: { name: "María Pérez", documentType: "13", document: "01234567-8", phone: "7777-8888", email: "maria@example.com", address: null },
    lines: [
      { code: "FLT-001", description: "Filtro de aceite", quantity: 2, unitPriceCents: 1_299, lineTotalCents: 2_598, kind: "goods" },
      { code: "ENVIO", description: "Envío a domicilio", quantity: 1, unitPriceCents: 350, lineTotalCents: 350, kind: "service" },
    ],
    totalCents: 2_948, payment: { code: "03", reference: "wompi-abc123" },
  });

  it.each([
    ["a real Factura", factura as unknown as Record<string, unknown>],
    ["awkward values", {
      texto: 'Comillas " barra \\ salto\n tab\t control\u0001 ñ € 😀 </script>', vacio: "", nulo: null, si: true, no: false,
      numeros: [0, -1, 26, 3.5, 0.13, 0.001, 0.00013, 0.0001, 1e-7, 9999999.5, 12345678.5, 2147483648, -0.5],
      anidado: { lista: [[], {}, [{ a: [1, { b: null }] }]], objetoVacio: {} },
    }],
  ])("matches byte for byte: %s", async (_label, dteJson) => {
    const answer = await official(dteJson);
    expect(answer.status).toBe("OK");
    expect(signDteLocally({ nit, certPassword: cert.password, certificate: cert.xml, dteJson })).toBe(answer.body);
  });

  it("agrees on a wrong password", async () => {
    const answer = await official({ a: 1 }, "otra");
    expect(answer).toMatchObject({ status: "ERROR", body: { codigo: "803" } });
    expect(() => signDteLocally({ nit, certPassword: "otra", certificate: cert.xml, dteJson: { a: 1 } })).toThrow(expect.objectContaining({ codigo: "803" }));
  });
});
