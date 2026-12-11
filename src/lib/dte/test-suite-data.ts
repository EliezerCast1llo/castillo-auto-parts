/**
 * Datos de las pruebas minimas de Hacienda (Manual Funcional v2.0, seccion XXIV): metas por
 * tipo y ordenes sinteticas variadas. Sin dependencias del servidor, para poder probarlo solo.
 */

/** Prefijo del numero de orden de las ordenes sinteticas. Nada de ellas llega a un cliente. */
export const TEST_SUITE_PREFIX = "PRUEBA-MH-";

/** Pruebas minimas con sello, por tipo. */
export const MINIMUM_TESTS = {
  factura: 90,
  ccf: 75,
  notaCredito: 50,
  invalidacion: 5,
  contingencia: 5,
  retorno: 5,
} as const;
export type TestSuiteKind = keyof typeof MINIMUM_TESTS;

/** Documentos que van en cada evento de contingencia: dos, para que salgan en lote. */
export const CONTINGENCY_GROUP = 2;

const PARTS = [
  { sku: "FLT-ACE-01", name: "Filtro de aceite", cents: 1_299 },
  { sku: "FLT-AIR-02", name: "Filtro de aire de motor", cents: 1_875 },
  { sku: "BUJ-IRI-04", name: "Bujía de iridio", cents: 875 },
  { sku: "PAS-DEL-11", name: "Juego de pastillas de freno delanteras", cents: 4_250 },
  { sku: "AMO-TRA-07", name: "Amortiguador trasero", cents: 6_399 },
  { sku: "BAT-12V-60", name: "Batería 12 V 60 Ah", cents: 9_500 },
  { sku: "BAN-DIS-03", name: "Banda de distribución", cents: 3_120 },
  { sku: "ACE-5W30-4L", name: "Aceite de motor 5W-30, 4 litros", cents: 3_299 },
  { sku: "LIM-PAR-22", name: "Plumilla limpiaparabrisas 22\"", cents: 650 },
  { sku: "SEN-OXI-01", name: "Sensor de oxígeno", cents: 5_845 },
] as const;
const SHIPPING = [0, 350, 500, 0, 750] as const;

export type SyntheticLine = { sku: string; name: string; unitPriceCents: number; quantity: number; lineTotalCents: number; taxCents: number };

/** IVA incluido en un precio con IVA (13 %), en centavos. */
const includedVat = (cents: number) => Math.round((cents * 13) / 113);

/** Lineas de la orden `index`: de una a cuatro, cantidades variadas, a veces con envio. */
export function syntheticLines(index: number): { lines: SyntheticLine[]; shippingCents: number } {
  const count = (index % 4) + 1;
  const lines = Array.from({ length: count }, (_, k) => {
    const part = PARTS[(index * 3 + k * 7) % PARTS.length];
    const quantity = ((index + k) % 3) + 1 + (index % 11 === 0 && k === 0 ? 9 : 0);
    const lineTotalCents = part.cents * quantity;
    return { sku: part.sku, name: part.name, unitPriceCents: part.cents, quantity, lineTotalCents, taxCents: includedVat(lineTotalCents) };
  });
  return { lines, shippingCents: SHIPPING[index % SHIPPING.length] };
}

/** DUI valido (ocho digitos y verificador), con guion. */
export function syntheticDui(index: number): string {
  const body = String(10_000_000 + ((index * 7_919) % 89_999_999)).padStart(8, "0");
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (9 - i), 0);
  return `${body}-${(10 - (sum % 10)) % 10}`;
}

const NAMES = ["María Pérez", "José Hernández", "Ana López", "Carlos Martínez", "Sofía Ramírez", "Luis Flores"] as const;

/** Receptor de una Factura: consumidor anonimo, con DUI, o con DUI y direccion. */
export function syntheticFacturaReceptor(index: number) {
  const variant = index % 3;
  if (variant === 0) return null;
  return {
    receiverName: NAMES[index % NAMES.length],
    receiverDocumentType: "13",
    receiverDocument: syntheticDui(index),
    ...(variant === 2
      ? { departamento: "06", municipio: "23", distrito: "14", addressLine: `Colonia Escalón, pasaje ${index % 40 + 1}, casa ${index}` }
      : {}),
  };
}
