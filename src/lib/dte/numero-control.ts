/**
 * Numero de control: `DTE-01-M001P001-000000000000001` (31 caracteres).
 * Fuente: Manual Funcional del Sistema de Transmision v2.0, seccion XI.
 *
 * - Tipo de documento (CAT-002), dos digitos.
 * - Establecimiento: "M" casa matriz, "S" sucursal, "B" bodega o "P" patio + 3 numeros.
 * - Punto de venta: "P" + 3 numeros.
 * - Correlativo de 15 digitos, secuencial; no puede repetirse dentro de un ano calendario.
 *
 * Los JSON Schemas 2.0 ya exigen las letras: el formato de 8 numeros del periodo de
 * transicion se rechaza.
 */
const ESTABLISHMENT = /^[MSBP][0-9]{3}$/;
const POINT_OF_SALE = /^P[0-9]{3}$/;
export const MAX_CORRELATIVE = 999_999_999_999_999;

export function isEstablishmentCode(value: string): boolean { return ESTABLISHMENT.test(value); }
export function isPointOfSaleCode(value: string): boolean { return POINT_OF_SALE.test(value); }

export function buildNumeroControl(input: {
  tipoDte: string;
  establishmentCode: string;
  pointOfSaleCode: string;
  correlative: number;
}): string {
  if (!/^[0-9]{2}$/.test(input.tipoDte)) throw new RangeError("tipoDte must be two digits");
  if (!isEstablishmentCode(input.establishmentCode)) throw new RangeError("establishment code must be M, S, B or P plus three digits");
  if (!isPointOfSaleCode(input.pointOfSaleCode)) throw new RangeError("point of sale code must be P plus three digits");
  if (!Number.isSafeInteger(input.correlative) || input.correlative < 1 || input.correlative > MAX_CORRELATIVE) {
    throw new RangeError("correlative out of range");
  }
  return `DTE-${input.tipoDte}-${input.establishmentCode}${input.pointOfSaleCode}-${String(input.correlative).padStart(15, "0")}`;
}

/** Codigo de generacion: UUID v4 en mayusculas, como lo exigen los esquemas. */
export function newCodigoGeneracion(): string {
  return crypto.randomUUID().toUpperCase();
}
