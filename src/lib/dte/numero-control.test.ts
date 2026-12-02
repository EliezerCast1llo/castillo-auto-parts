import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNumeroControl, newCodigoGeneracion } from "./numero-control";

const schema = (path: string) => JSON.parse(readFileSync(`docs/dte/oficial/json-schemas/${path}`, "utf8").replace(/^﻿/, ""));
const identificacion = (path: string) => schema(path).properties.identificacion.properties;

describe("buildNumeroControl", () => {
  it("matches the example in Hacienda's functional manual", () => {
    expect(buildNumeroControl({ tipoDte: "01", establishmentCode: "M001", pointOfSaleCode: "P025", correlative: 1 }))
      .toBe("DTE-01-M001P025-000000000000001");
  });

  it.each([["01", "v2/fe-f-v2.json"], ["03", "v4/fe-ccf-v4.json"], ["05", "v4/fe-nc-v4.json"]])(
    "satisfies the official schema pattern for type %s", (tipoDte, path) => {
      const { numeroControl, codigoGeneracion } = identificacion(path);
      const control = buildNumeroControl({ tipoDte, establishmentCode: "S044", pointOfSaleCode: "P007", correlative: 987_654_321 });
      expect(control).toMatch(new RegExp(numeroControl.pattern));
      expect(control).toHaveLength(numeroControl.maxLength);
      expect(newCodigoGeneracion()).toMatch(new RegExp(codigoGeneracion.pattern));
    });

  it("rejects the numeric codes of the transition period and bad correlatives", () => {
    const ok = { tipoDte: "01", establishmentCode: "M001", pointOfSaleCode: "P001", correlative: 1 };
    expect(() => buildNumeroControl({ ...ok, establishmentCode: "0001" })).toThrow(RangeError);
    expect(() => buildNumeroControl({ ...ok, pointOfSaleCode: "M001" })).toThrow(RangeError);
    expect(() => buildNumeroControl({ ...ok, tipoDte: "1" })).toThrow(RangeError);
    expect(() => buildNumeroControl({ ...ok, correlative: 0 })).toThrow(RangeError);
    expect(() => buildNumeroControl({ ...ok, correlative: 1e15 })).toThrow(RangeError);
  });
});
