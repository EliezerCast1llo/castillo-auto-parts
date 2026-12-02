import { describe, expect, it } from "vitest";
import { buildCcf, type CcfInput } from "./ccf";
import { DteBuildError } from "./common";
import { emisor } from "./fixtures";
import { officialSchemaErrors } from "./official-schema";

const receptor: CcfInput["receptor"] = {
  nit: "0614-150390-102-3", nrc: "98765-4", name: "Taller Mecánico El Rápido, S.A. de C.V.",
  activityCode: "45201", activityDescription: "Reparación mecánica de vehículos automotores",
  address: { departamento: "06", municipio: "22", distrito: "17", complemento: "Boulevard de prueba #10, Soyapango" },
  phone: "2277-8899", email: "compras@example.com",
};

const input = (overrides: Partial<CcfInput> = {}): CcfInput => ({
  ambiente: "00",
  numeroControl: "DTE-03-M001P001-000000000000001",
  codigoGeneracion: "412a16ef-a3c9-445a-9b13-3999ce86fc66",
  issuedAt: new Date("2026-12-03T03:15:09Z"),
  emisor,
  receptor,
  lines: [
    { code: "FLT-001", description: "Filtro de aceite", quantity: 2, unitPriceCents: 1_299, lineTotalCents: 2_598, kind: "goods" },
    { code: "BUJ-4", description: "Bujía de iridio", quantity: 4, unitPriceCents: 875, lineTotalCents: 3_500, kind: "goods" },
    { code: "ENVIO", description: "Envío a domicilio", quantity: 1, unitPriceCents: 350, lineTotalCents: 350, kind: "service" },
  ],
  totalCents: 6_448,
  payment: { code: "03", reference: "wompi-abc123" },
  ...overrides,
});

const cents = (n: number) => Math.round(n * 100);

describe("buildCcf", () => {
  it("satisfies Hacienda's official fe-ccf-v4 schema, also in contingency", () => {
    expect(officialSchemaErrors("v4/fe-ccf-v4.json", buildCcf(input()))).toEqual([]);
    expect(officialSchemaErrors("v4/fe-ccf-v4.json", buildCcf(input({ contingency: { type: 5, reason: "Corte de fibra en la zona" } })))).toEqual([]);
  });

  it("identifies the receptor as a taxpayer", () => {
    const document = buildCcf(input());
    expect(document.identificacion).toMatchObject({ version: 4, tipoDte: "03" });
    expect(document.receptor).toMatchObject({
      nit: "06141503901023", nrc: "987654", codActividad: "45201", telefono: "22778899",
      direccion: { departamento: "06", municipio: "22", distrito: "17" },
    });
  });

  it("takes the IVA out of every line and declares it once, as tributo 20", () => {
    const { cuerpoDocumento, resumen } = buildCcf(input());
    expect(cuerpoDocumento.map((item) => [item.precioUni, item.ventaGravada])).toEqual([
      [11.49557522, 22.99115044], [7.74336283, 30.97345132], [3.09734513, 3.09734513],
    ]);
    for (const item of cuerpoDocumento) {
      expect(item).not.toHaveProperty("ivaItem");
      expect(item.tributos).toEqual(["20"]);
      expect(item.ventaGravada).toBeCloseTo(item.cantidad * item.precioUni, 8);
    }
    expect(resumen).not.toHaveProperty("totalIva");
    expect(resumen).toMatchObject({
      totalGravada: 57.06, subTotalVentas: 57.06, subTotal: 57.06, ivaPerci: 0, ivaRete: 0,
      tributos: [{ codigo: "20", descripcion: "Impuesto al Valor Agregado 13%", valor: 7.42 }],
      montoTotalOperacion: 64.48, totalPagar: 64.48, totalLetras: "SESENTA Y CUATRO 48/100 DÓLARES",
    });
  });

  it("charges exactly what the card paid and stays inside Hacienda's one-cent tolerance", () => {
    // Barrido de precios y cantidades: el redondeo nunca se sale de la holgura.
    for (let unit = 1; unit <= 4_000; unit += 7) {
      for (const quantity of [1, 2, 3, 7, 12]) {
        const lines = [
          { code: "A", description: "A", quantity, unitPriceCents: unit, lineTotalCents: unit * quantity, kind: "goods" as const },
          { code: "B", description: "B", quantity: 1, unitPriceCents: unit + 33, lineTotalCents: unit + 33, kind: "goods" as const },
          { code: "C", description: "C", quantity: 3, unitPriceCents: 199, lineTotalCents: 597, kind: "goods" as const },
        ];
        const totalCents = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
        const { cuerpoDocumento, resumen } = buildCcf(input({ lines, totalCents }));
        const net = cents(resumen.totalGravada);
        const iva = cents(resumen.tributos[0].valor);
        expect(net + iva).toBe(totalCents);
        expect(cents(resumen.totalPagar)).toBe(totalCents);
        expect(Math.abs(iva - net * 0.13)).toBeLessThan(1);
        expect(Math.abs(cuerpoDocumento.reduce((sum, item) => sum + item.ventaGravada, 0) * 100 - net)).toBeLessThanOrEqual(0.5 + 1e-6);
      }
    }
  });

  it("refuses incomplete taxpayer data and totals that do not add up", () => {
    expect(() => buildCcf(input({ receptor: { ...receptor, nit: "123" } }))).toThrow(/NIT/);
    expect(() => buildCcf(input({ receptor: { ...receptor, nrc: "" } }))).toThrow(/NRC/);
    expect(() => buildCcf(input({ receptor: { ...receptor, activityCode: "x" } }))).toThrow(/activity/);
    expect(() => buildCcf(input({ receptor: { ...receptor, address: { ...receptor.address, complemento: " " } } }))).toThrow(DteBuildError);
    expect(() => buildCcf(input({ totalCents: 6_449 }))).toThrow(/order total/);
  });
});
