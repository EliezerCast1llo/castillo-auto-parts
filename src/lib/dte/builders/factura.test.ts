import { describe, expect, it } from "vitest";
import { DteBuildError, type DteEmisor } from "./common";
import { buildFactura, type FacturaInput } from "./factura";
import { officialSchemaErrors } from "./official-schema";

export const emisor: DteEmisor = {
  legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts",
  nit: "0614-010126-101-0", nrc: "123456-7", activityCode: "45301",
  activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
  departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1, San Salvador",
  phone: "2222-3333", email: "facturacion@example.com", establishmentCode: "M001", pointOfSaleCode: "P001",
};

const input = (overrides: Partial<FacturaInput> = {}): FacturaInput => ({
  ambiente: "00",
  numeroControl: "DTE-01-M001P001-000000000000001",
  codigoGeneracion: "ff84e5db-79c5-42ce-b415-ec510c53efb5",
  issuedAt: new Date("2026-12-03T03:15:09Z"),
  emisor,
  receptor: { name: "María Pérez", documentType: null, document: null, phone: "7777-8888", email: "maria@example.com", address: null },
  lines: [
    { code: "FLT-001", description: "Filtro de aceite", quantity: 2, unitPriceCents: 1_299, lineTotalCents: 2_598, kind: "goods" },
    { code: "BUJ-4", description: "Bujía de iridio", quantity: 4, unitPriceCents: 875, lineTotalCents: 3_500, kind: "goods" },
    { code: "ENVIO", description: "Envío a domicilio", quantity: 1, unitPriceCents: 350, lineTotalCents: 350, kind: "service" },
  ],
  totalCents: 6_448,
  payment: { code: "03", reference: "wompi-abc123" },
  ...overrides,
});

describe("buildFactura", () => {
  it("satisfies Hacienda's official fe-f-v2 schema", () => {
    expect(officialSchemaErrors("v2/fe-f-v2.json", buildFactura(input()))).toEqual([]);
  });

  it("also satisfies it without a receptor, in contingency and with a full receptor", () => {
    expect(officialSchemaErrors("v2/fe-f-v2.json", buildFactura(input({ receptor: null })))).toEqual([]);
    expect(officialSchemaErrors("v2/fe-f-v2.json", buildFactura(input({ contingency: { type: 1, reason: null } })))).toEqual([]);
    expect(officialSchemaErrors("v2/fe-f-v2.json", buildFactura(input({
      receptor: {
        name: "María Pérez", documentType: "13", document: "01234567-8", phone: "77778888", email: "maria@example.com",
        address: { departamento: "06", municipio: "22", distrito: "17", complemento: "Colonia de prueba, casa 2" },
      },
    })))).toEqual([]);
  });

  it("dates the document in El Salvador and identifies it as Factura v2", () => {
    const { identificacion } = buildFactura(input());
    expect(identificacion).toMatchObject({
      version: 2, tipoDte: "01", ambiente: "00", fecEmi: "2026-12-02", horEmi: "21:15:09",
      codigoGeneracion: "FF84E5DB-79C5-42CE-B415-EC510C53EFB5", tipoModelo: 1, tipoOperacion: 1, tipoContingencia: null,
    });
    expect(buildFactura(input({ contingency: { type: 3, reason: null } })).identificacion)
      .toMatchObject({ tipoModelo: 2, tipoOperacion: 2, tipoContingencia: 3, motivoContin: null });
  });

  it("declares the IVA inside each IVA-included line and sums it exactly", () => {
    const { cuerpoDocumento, resumen } = buildFactura(input());
    expect(cuerpoDocumento.map((item) => [item.ventaGravada, item.ivaItem, item.tipoItem]))
      .toEqual([[25.98, 2.99, 1], [35, 4.03, 1], [3.5, 0.4, 2]]);
    expect(cuerpoDocumento.every((item) => item.tributos === null)).toBe(true);
    expect(resumen).toMatchObject({
      totalGravada: 64.48, subTotalVentas: 64.48, subTotal: 64.48, montoTotalOperacion: 64.48, totalPagar: 64.48,
      totalIva: 7.42, tributos: null, totalLetras: "SESENTA Y CUATRO 48/100 DÓLARES",
      pagos: [{ codigo: "03", montoPago: 64.48, referencia: "wompi-abc123", plazo: null, periodo: null }],
    });
    const cents = (n: number) => Math.round(n * 100);
    expect(cuerpoDocumento.reduce((sum, item) => sum + cents(item.ivaItem), 0)).toBe(cents(resumen.totalIva));
    expect(cuerpoDocumento.reduce((sum, item) => sum + cents(item.ventaGravada), 0)).toBe(cents(resumen.totalPagar));
  });

  it("carries the 2.0 field set: distrito, no v1.2 leftovers", () => {
    const document = buildFactura(input());
    expect(document.emisor.direccion).toEqual({ departamento: "06", municipio: "23", distrito: "14", complemento: "Calle de prueba #1, San Salvador" });
    expect(document.emisor).toMatchObject({ nit: "06140101261010", nrc: "1234567", telefono: "22223333" });
    for (const gone of ["tipoEstablecimiento", "codEstableMH", "codPuntoVentaMH"]) expect(document.emisor).not.toHaveProperty(gone);
    expect(document).not.toHaveProperty("extension");
    expect(document.resumen).not.toHaveProperty("reteRenta");
    expect(document.resumen).not.toHaveProperty("ivaRete1");
  });

  it("never demands identification from a final consumer under USD 25,000", () => {
    expect(buildFactura(input({ receptor: null })).receptor).toBeNull();
    expect(buildFactura(input()).receptor).toMatchObject({ nombre: "María Pérez", tipoDocumento: null, numDocumento: null, telefono: "77778888" });
  });

  it("requires the receptor from USD 25,000", () => {
    const big = { lines: [{ code: "MOTOR", description: "Motor completo", quantity: 1, unitPriceCents: 2_500_000, lineTotalCents: 2_500_000, kind: "goods" as const }], totalCents: 2_500_000 };
    expect(() => buildFactura(input(big))).toThrow(DteBuildError);
    const identified = buildFactura(input({ ...big, receptor: { name: "María Pérez", documentType: "13", document: "012345678", phone: null, email: null, address: null } }));
    expect(identified.receptor).toMatchObject({ tipoDocumento: "13", numDocumento: "012345678" });
    expect(officialSchemaErrors("v2/fe-f-v2.json", identified)).toEqual([]);
  });

  it("refuses to build a document that does not add up", () => {
    expect(() => buildFactura(input({ totalCents: 6_449 }))).toThrow(/order total/);
    expect(() => buildFactura(input({ lines: [{ code: null, description: "x", quantity: 2, unitPriceCents: 100, lineTotalCents: 199, kind: "goods" }], totalCents: 199 }))).toThrow(/quantity times price/);
    expect(() => buildFactura(input({ lines: [], totalCents: 0 }))).toThrow(DteBuildError);
    expect(() => buildFactura(input({ emisor: { ...emisor, establishmentCode: "0001" } }))).toThrow(/establishment/);
    expect(() => buildFactura(input({ emisor: { ...emisor, nit: "123" } }))).toThrow(/NIT/);
    expect(() => buildFactura(input({ receptor: { name: "X", documentType: null, document: "012345678", phone: null, email: null, address: null } }))).toThrow(/type/);
  });
});
