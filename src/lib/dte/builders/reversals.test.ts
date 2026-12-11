import { describe, expect, it } from "vitest";
import { buildCcf } from "./ccf";
import { DteBuildError } from "./common";
import { buildFactura, type FacturaLine } from "./factura";
import { emisor } from "./fixtures";
import { buildInvalidacion, type InvalidacionInput } from "./invalidacion";
import { buildNotaCredito } from "./nota-credito";
import { officialSchemaErrors } from "./official-schema";
import { buildRetorno } from "./retorno";

const lines: FacturaLine[] = [
  { code: "FLT-001", description: "Filtro de aceite", quantity: 2, unitPriceCents: 1_299, lineTotalCents: 2_598, kind: "goods" },
  { code: "BUJ-4", description: "Bujía de iridio", quantity: 4, unitPriceCents: 875, lineTotalCents: 3_500, kind: "goods" },
  { code: "ENVIO", description: "Envío a domicilio", quantity: 1, unitPriceCents: 350, lineTotalCents: 350, kind: "service" },
];
const sale = {
  ambiente: "00" as const, issuedAt: new Date("2026-12-03T03:15:09Z"), emisor, lines, totalCents: 6_448,
  payment: { code: "03", reference: "wompi-abc123" },
};
const factura = (receptor: Parameters<typeof buildFactura>[0]["receptor"] = { name: "María Pérez", documentType: "13", document: "01234567-8", phone: "7777-8888", email: "maria@example.com", address: null }) =>
  buildFactura({ ...sale, numeroControl: "DTE-01-M001P001-000000000000007", codigoGeneracion: "412a16ef-a3c9-445a-9b13-3999ce86fc66", receptor });
const ccf = () => buildCcf({
  ...sale, numeroControl: "DTE-03-M001P001-000000000000003", codigoGeneracion: "9b0f6d43-5a53-4a3e-8f0a-6a1d2c3b4e5f",
  receptor: {
    nit: "0614-150390-102-3", nrc: "98765-4", name: "Taller Mecánico El Rápido, S.A. de C.V.",
    activityCode: "45201", activityDescription: "Reparación mecánica de vehículos automotores",
    address: { departamento: "06", municipio: "22", distrito: "17", complemento: "Boulevard de prueba #10, Soyapango" },
    phone: "2277-8899", email: "compras@example.com",
  },
});
const later = new Date("2026-12-10T16:00:00Z");
const SEAL = "2026A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6E7F8";

describe("buildInvalidacion", () => {
  const input = (overrides: Partial<InvalidacionInput> = {}): InvalidacionInput => ({
    ambiente: "00", codigoGeneracion: "0e3a4d0c-7d53-4a2b-9a87-0c1f2e3d4b5a", issuedAt: later, emisor,
    target: {
      tipoDte: "01", codigoGeneracion: "412A16EF-A3C9-445A-9B13-3999CE86FC66", selloRecibido: SEAL,
      numeroControl: "DTE-01-M001P001-000000000000007", fecEmi: "2026-12-02",
      receptor: { documentType: "13", documentNumber: "01234567-8", name: "María Pérez", phone: "7777-8888", email: "maria@example.com" },
    },
    reason: "El cliente devolvió el producto",
    responsible: { name: "Ana Castillo", documentType: "13", documentNumber: "04567890-1" },
    ...overrides,
  });

  it("satisfies Hacienda's official invalidacion-schema-v3", () => {
    expect(officialSchemaErrors("v3/invalidacion-schema-v3.json", buildInvalidacion(input()))).toEqual([]);
    const anonymous = buildInvalidacion(input({ target: { ...input().target, receptor: null } }));
    expect(officialSchemaErrors("v3/invalidacion-schema-v3.json", anonymous)).toEqual([]);
    expect(anonymous.documento).toMatchObject({ tipoDocumento: null, numDocumento: null, nombre: null });
  });

  it("rescinds the operation without a replacement document", () => {
    const document = buildInvalidacion(input());
    expect(document.motivo).toMatchObject({
      tipoAnulacion: 2, nombreResponsable: "Ana Castillo", numDocResponsable: "04567890-1",
      // Sin solicitante propio, lo pide quien lo realiza.
      nombreSolicita: "Ana Castillo", tipDocSolicita: "13", numDocSolicita: "04567890-1",
    });
    expect(document.documento.codigoGeneracionR).toBeNull();
    expect(document.identificacion).toMatchObject({ version: 3, codigoGeneracion: "0E3A4D0C-7D53-4A2B-9A87-0C1F2E3D4B5A", fecEmi: "2026-12-10" });
    expect(document.emisor).toMatchObject({ codEstableMH: "M001", codPuntoVentaMH: "P001" });
  });

  it("dates the event with the document's own date for CCF, notes and returns, and with today for a Factura", () => {
    const sameDay = (tipoDte: string) => buildInvalidacion(input({ target: { ...input().target, tipoDte, fecEmi: "2026-12-02" } })).identificacion.fecEmi;
    expect(sameDay("01")).toBe("2026-12-10");
    for (const tipoDte of ["03", "05", "06", "04"]) expect(sameDay(tipoDte)).toBe("2026-12-02");
    const ccf = buildInvalidacion(input({ target: { ...input().target, tipoDte: "03", fecEmi: "2026-12-02" } }));
    expect(ccf.documento.fecEmi).toBe("2026-12-02");
    expect(officialSchemaErrors("v3/invalidacion-schema-v3.json", ccf)).toEqual([]);
  });

  it.each([
    ["no seal", { target: { ...input().target, selloRecibido: "" } }],
    ["no reason", { reason: "  " }],
    ["unidentified responsible", { responsible: { name: "", documentType: "13", documentNumber: "1" } }],
    ["unknown document type", { responsible: { name: "Ana", documentType: "99", documentNumber: "1" } }],
  ] as const)("refuses to build with %s", (_label, overrides) => {
    expect(() => buildInvalidacion(input(overrides as Partial<InvalidacionInput>))).toThrow(DteBuildError);
  });
});

describe("buildNotaCredito", () => {
  const build = () => buildNotaCredito({
    ambiente: "00", numeroControl: "DTE-05-M001P001-000000000000001", codigoGeneracion: "5c1b7b3e-3d0f-4f6e-9d57-2f8a1b0c9d8e",
    issuedAt: later, emisor, original: ccf(), observations: "Devolución total",
  });

  it("satisfies Hacienda's official fe-nc-v4 schema", () => {
    expect(officialSchemaErrors("v4/fe-nc-v4.json", build())).toEqual([]);
  });

  it("reverses the whole CCF, item by item, pointing at it", () => {
    const original = ccf();
    const document = build();
    expect(document.documentoRelacionado).toEqual([{ tipoDocumento: "03", tipoGeneracion: 2, numeroDocumento: original.identificacion.codigoGeneracion, fechaEmision: "2026-12-02" }]);
    expect(document.receptor).toMatchObject({ tipoDocumento: "36", numDocumento: "06141503901023", nrc: "987654" });
    expect(document.cuerpoDocumento).toHaveLength(3);
    for (const [index, item] of document.cuerpoDocumento.entries()) {
      expect(item.numeroDocumento).toBe(original.identificacion.codigoGeneracion);
      expect(item.ventaGravada).toBe(original.cuerpoDocumento[index].ventaGravada);
    }
    expect(document.resumen).toMatchObject({
      totalGravada: original.resumen.totalGravada, totalPagar: 64.48, montoTotalOperacion: 64.48,
      totalIva: original.resumen.tributos[0].valor, totalLetras: original.resumen.totalLetras,
    });
    // El IVA por item, sumado, queda a menos de un centavo del IVA del resumen.
    const itemIva = document.cuerpoDocumento.reduce((sum, item) => sum + item.totalIva, 0);
    expect(Math.abs(itemIva - document.resumen.totalIva)).toBeLessThan(0.01);
  });

  it("only adjusts a CCF", () => {
    expect(() => buildNotaCredito({ ambiente: "00", numeroControl: "DTE-05-M001P001-000000000000001", codigoGeneracion: "5c1b7b3e-3d0f-4f6e-9d57-2f8a1b0c9d8e", issuedAt: later, emisor, original: factura() as never })).toThrow(DteBuildError);
  });
});

describe("buildRetorno", () => {
  const build = (original = factura()) => buildRetorno({ ambiente: "00", codigoGeneracion: "7a2c9e1d-4b6f-4c8a-8e3b-1d2f3a4b5c6d", issuedAt: later, emisor, original });

  it("satisfies Hacienda's official fe-eret-v1 schema, with and without an identified receptor", () => {
    expect(officialSchemaErrors("v1/fe-eret-v1.json", build())).toEqual([]);
    const anonymous = build(factura(null));
    expect(officialSchemaErrors("v1/fe-eret-v1.json", anonymous)).toEqual([]);
    expect(anonymous.documento).toBeNull();
  });

  it("returns the whole Factura as an event, without a control number", () => {
    const original = factura();
    const document = build(original);
    expect(document.identificacion).toMatchObject({ version: 1, tipoEvento: "18", tipoModelo: 1, tipoOperacion: 1, fecEmi: "2026-12-10" });
    expect(document.identificacion).not.toHaveProperty("numeroControl");
    expect(document.identificacion).not.toHaveProperty("tipoDte");
    expect(document.documentoRelacionado).toEqual([{ tipoDocumento: "01", codigoGeneracion: original.identificacion.codigoGeneracion, fechaEmision: "2026-12-02" }]);
    expect(document.documento).toMatchObject({ tipoDocumento: "13", nombre: "María Pérez" });
    expect(document.resumen).toMatchObject({ totalPagar: 64.48, totalIva: original.resumen.totalIva, totalGravada: 64.48 });
    expect(document.cuerpoDocumento.map((item) => item.ivaItem)).toEqual(original.cuerpoDocumento.map((item) => item.ivaItem));
  });

  it("only applies to a Factura", () => {
    expect(() => build(ccf() as never)).toThrow(DteBuildError);
  });
});
