import { readFileSync } from "node:fs";
import Ajv from "ajv";
import addFormats from "ajv-formats";

/**
 * Validador contra los JSON Schemas oficiales de Hacienda (docs/dte/oficial/json-schemas).
 * Solo para pruebas: es la defensa principal contra un campo mal nombrado o un tipo
 * equivocado. Cumplir el esquema no basta (Hacienda tambien valida calculos y catalogos),
 * pero incumplirlo es rechazo seguro.
 */
// `multipleOfPrecision`: 11.3 / 0.01 no es entero en coma flotante, y los esquemas usan
// `multipleOf` 0.01 y 0.00000001 en todos los montos.
const ajv = new Ajv({ allErrors: true, strict: false, multipleOfPrecision: 8 });
addFormats(ajv);

export function officialSchemaErrors(schemaPath: string, document: unknown): string[] {
  const schema = JSON.parse(readFileSync(`docs/dte/oficial/json-schemas/${schemaPath}`, "utf8").replace(/^﻿/, ""));
  const validate = ajv.compile(schema);
  return validate(document) ? [] : (validate.errors ?? []).map((error) => `${error.instancePath || "/"} ${error.message}`);
}
