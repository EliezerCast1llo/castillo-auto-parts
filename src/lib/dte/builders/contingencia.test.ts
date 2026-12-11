import { describe, expect, it } from "vitest";
import { buildCcf } from "./ccf";
import { DteBuildError, contingencyVariant } from "./common";
import { buildContingencia, type ContingenciaInput } from "./contingencia";
import { buildFactura } from "./factura";
import { emisor } from "./fixtures";
import { officialSchemaErrors } from "./official-schema";

const input = (overrides: Partial<ContingenciaInput> = {}): ContingenciaInput => ({
  ambiente: "00", codigoGeneracion: "7d2c4f1a-9b3e-4c5d-8e6f-0a1b2c3d4e5f", transmittedAt: new Date("2026-12-03T16:40:00Z"), emisor,
  responsible: { name: "Ana Castillo", documentType: "13", documentNumber: "04567890-1" },
  documents: [
    { tipoDte: "01", codigoGeneracion: "412a16ef-a3c9-445a-9b13-3999ce86fc66" },
    { tipoDte: "03", codigoGeneracion: "9B0F6D43-5A53-4A3E-8F0A-6A1D2C3B4E5F" },
  ],
  outageStartedAt: new Date("2026-12-03T15:02:11Z"), outageEndedAt: new Date("2026-12-03T16:35:00Z"), type: 1,
  ...overrides,
});

describe("buildContingencia", () => {
  it("satisfies Hacienda's official contingencia-schema-v4", () => {
    expect(officialSchemaErrors("v4/contingencia-schema-v4.json", buildContingencia(input()))).toEqual([]);
    expect(officialSchemaErrors("v4/contingencia-schema-v4.json", buildContingencia(input({ type: 5, reason: "Falla eléctrica en el local" })))).toEqual([]);
  });

  it("reports each document and the outage in El Salvador time", () => {
    const event = buildContingencia(input());
    expect(event.identificacion).toEqual({
      version: 4, ambiente: "00", codigoGeneracion: "7D2C4F1A-9B3E-4C5D-8E6F-0A1B2C3D4E5F", fTransmision: "2026-12-03", hTransmision: "10:40:00",
    });
    expect(event.emisor).toMatchObject({ nit: "06140101261010", tipoEstablecimiento: "02", codEstableMH: "M001", codPuntoVentaMH: "P001", nombreResponsable: "Ana Castillo" });
    expect(event.detalleDTE).toEqual([
      { noItem: 1, tipoDoc: "01", codigoGeneracion: "412A16EF-A3C9-445A-9B13-3999CE86FC66" },
      { noItem: 2, tipoDoc: "03", codigoGeneracion: "9B0F6D43-5A53-4A3E-8F0A-6A1D2C3B4E5F" },
    ]);
    expect(event.motivo).toEqual({ fInicio: "2026-12-03", fFin: "2026-12-03", hInicio: "09:02:11", hFin: "10:35:00", tipoContingencia: 1, motivoContingencia: null });
  });

  it.each([
    ["no documents", { documents: [] }],
    ["an outage that ends before it starts", { outageEndedAt: new Date("2026-12-03T14:00:00Z") }],
    ["type 5 without a reason", { type: 5 as const, reason: " " }],
    ["no responsible", { responsible: { name: "", documentType: "13", documentNumber: "1" } }],
    ["an unknown responsible document type", { responsible: { name: "Ana", documentType: "99", documentNumber: "1" } }],
  ])("refuses to build with %s", (_label, overrides) => {
    expect(() => buildContingencia(input(overrides as Partial<ContingenciaInput>))).toThrow(DteBuildError);
  });
});

describe("contingencyVariant", () => {
  const sale = {
    ambiente: "00" as const, issuedAt: new Date("2026-12-03T15:02:11Z"), emisor, totalCents: 2_948,
    lines: [
      { code: "FLT-001", description: "Filtro de aceite", quantity: 2, unitPriceCents: 1_299, lineTotalCents: 2_598, kind: "goods" as const },
      { code: "ENVIO", description: "Envío a domicilio", quantity: 1, unitPriceCents: 350, lineTotalCents: 350, kind: "service" as const },
    ],
    payment: { code: "03", reference: "wompi-abc123" },
  };
  const factura = buildFactura({
    ...sale, numeroControl: "DTE-01-M001P001-000000000000007", codigoGeneracion: "412a16ef-a3c9-445a-9b13-3999ce86fc66",
    receptor: { name: "María Pérez", documentType: "13", document: "01234567-8", phone: "7777-8888", email: "maria@example.com", address: null },
  });
  const ccf = buildCcf({
    ...sale, numeroControl: "DTE-03-M001P001-000000000000003", codigoGeneracion: "9b0f6d43-5a53-4a3e-8f0a-6a1d2c3b4e5f",
    receptor: {
      nit: "0614-150390-102-3", nrc: "98765-4", name: "Taller Mecánico El Rápido, S.A. de C.V.",
      activityCode: "45201", activityDescription: "Reparación mecánica de vehículos automotores",
      address: { departamento: "06", municipio: "22", distrito: "17", complemento: "Boulevard de prueba #10, Soyapango" },
      phone: "2277-8899", email: "compras@example.com",
    },
  });

  it("declares the deferred model and keeps everything else, also under the official schemas", () => {
    const variant = contingencyVariant(factura, { type: 1, reason: null });
    expect(variant.identificacion).toEqual({ ...factura.identificacion, tipoModelo: 2, tipoOperacion: 2, tipoContingencia: 1, motivoContin: null });
    expect({ ...variant, identificacion: factura.identificacion }).toEqual(factura);
    expect(officialSchemaErrors("v2/fe-f-v2.json", variant)).toEqual([]);
    expect(officialSchemaErrors("v4/fe-ccf-v4.json", contingencyVariant(ccf, { type: 5, reason: "Corte de internet del proveedor" }))).toEqual([]);
  });

  it("needs a reason for type 5", () => {
    expect(() => contingencyVariant(factura, { type: 5, reason: null })).toThrow(DteBuildError);
  });
});
