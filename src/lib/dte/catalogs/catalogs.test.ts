import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTIVIDADES_ECONOMICAS, actividadEconomica } from "./actividades-economicas";
import { SCHEMA_VERSION } from "./codes";
import { DISTRITOS, distritoByKey } from "./distritos";

describe("territorial catalog", () => {
  it("holds the 262 distritos, 44 municipios and 14 departamentos of the 2024 reform", () => {
    expect(DISTRITOS).toHaveLength(262);
    expect(new Set(DISTRITOS.map((row) => row.key)).size).toBe(262);
    expect(new Set(DISTRITOS.map((row) => `${row.departamento}-${row.municipio}`)).size).toBe(44);
    expect(new Set(DISTRITOS.map((row) => row.departamento)).size).toBe(14);
  });

  it("resolves a distrito with its parent codes", () => {
    expect(distritoByKey("06-22-17")).toMatchObject({ nombre: "Soyapango", municipioNombre: "San Salvador Este", departamentoNombre: "San Salvador" });
    expect(distritoByKey("06-99-17")).toBeUndefined();
  });
});

describe("economic activities", () => {
  it("includes the auto parts retail codes", () => {
    expect(ACTIVIDADES_ECONOMICAS.length).toBeGreaterThan(700);
    expect(actividadEconomica("45301")?.descripcion).toMatch(/partes, piezas y accesorios nuevos/);
    expect(ACTIVIDADES_ECONOMICAS.every((row) => /^\d{5,6}$/.test(row.codigo))).toBe(true);
  });
});

describe("schema versions", () => {
  const version = (path: string) => JSON.parse(readFileSync(`docs/dte/oficial/json-schemas/${path}`, "utf8").replace(/^﻿/, ""))
    .properties.identificacion.properties.version.const;

  it("match the official JSON Schemas shipped in the repo", () => {
    expect(SCHEMA_VERSION["01"]).toBe(version("v2/fe-f-v2.json"));
    expect(SCHEMA_VERSION["03"]).toBe(version("v4/fe-ccf-v4.json"));
    expect(SCHEMA_VERSION["05"]).toBe(version("v4/fe-nc-v4.json"));
    expect(SCHEMA_VERSION.INVALIDACION).toBe(version("v3/invalidacion-schema-v3.json"));
    expect(SCHEMA_VERSION.CONTINGENCIA).toBe(version("v4/contingencia-schema-v4.json"));
    expect(SCHEMA_VERSION.RETORNO).toBe(version("v1/fe-eret-v1.json"));
  });
});
