import { CONDICION_OPERACION, SCHEMA_VERSION, TIPO_DTE, TIPO_ITEM, TRIBUTO_IVA, UNIDAD_MEDIDA_UNIDAD } from "../catalogs/codes";
import { totalEnLetras } from "../total-letras";
import {
  DteBuildError, clip, dollars, emisorBlock, identificacionBase, phoneOrNull,
  type DteDireccion, type DteEmisor,
} from "./common";
import type { FacturaLine } from "./factura";

/**
 * Comprobante de Credito Fiscal (tipo 03), JSON Schema `fe-ccf-v4`.
 *
 * Es el documento entre contribuyentes: los montos van SIN IVA y el impuesto se declara
 * aparte, como tributo "20" en el resumen. La tienda cobra precios con IVA incluido, asi que
 * aqui se separa:
 *
 * - Por item, precio y venta netos con 8 decimales (lo que el esquema permite), de modo que
 *   `ventaGravada = cantidad x precioUni` es exacto.
 * - En el resumen, la venta gravada es esa suma redondeada al centavo y el IVA es lo que
 *   falta para llegar a lo cobrado. Asi `totalPagar` es exactamente el cargo a la tarjeta, y
 *   el IVA queda a menos de un centavo del 13 % de la venta gravada: dentro de la holgura de
 *   un centavo que fija Hacienda (Manual Funcional v2.0, seccion XXI).
 */
export type CcfReceptor = {
  /** NIT de 14 digitos, o DUI de 9 de una persona natural homologada. */
  nit: string;
  nrc: string;
  name: string;
  activityCode: string;
  activityDescription: string;
  address: DteDireccion;
  phone: string | null;
  email: string | null;
};

export type CcfInput = {
  ambiente: "00" | "01";
  numeroControl: string;
  codigoGeneracion: string;
  issuedAt: Date;
  contingency?: { type: 1 | 2 | 3 | 4 | 5; reason: string | null };
  emisor: DteEmisor;
  receptor: CcfReceptor;
  /** Las mismas lineas de la orden, con IVA incluido. */
  lines: FacturaLine[];
  /** Total cobrado, con IVA. */
  totalCents: number;
  payment: { code: string; reference: string | null };
  observations?: string | null;
};

/** Unidades de 0.00000001 dolares por centavo. */
// Sin literales BigInt: el `target` de TypeScript del proyecto es anterior a ES2020.
const E8_PER_CENT = BigInt(1_000_000);
const TWO = BigInt(2);
const GROSS_TO_NET_NUM = BigInt(100);
const GROSS_TO_NET_DEN = BigInt(113);
const roundDiv = (value: bigint, divisor: bigint) => (value + divisor / TWO) / divisor;
/** Monto en unidades de 1e-8 dolares como numero JSON de hasta 8 decimales. */
const fromE8 = (value: bigint) => Number(value) / 1e8;

function receptorBlock(receptor: CcfReceptor) {
  const nit = receptor.nit.replace(/\D/g, "");
  const nrc = receptor.nrc.replace(/\D/g, "");
  const nombre = clip(receptor.name, 250);
  const descActividad = clip(receptor.activityDescription, 150, 5);
  const complemento = clip(receptor.address.complemento, 200);
  if (nit.length !== 14 && nit.length !== 9) throw new DteBuildError("receptor NIT must have 14 digits (or a 9-digit DUI)");
  if (nrc.length < 2 || nrc.length > 8) throw new DteBuildError("receptor NRC must have 2 to 8 digits");
  if (!/^\d{5,6}$/.test(receptor.activityCode)) throw new DteBuildError("receptor activity code is not CAT-019");
  if (!nombre || !descActividad || !complemento) throw new DteBuildError("receptor data is incomplete");
  return {
    nit,
    nrc,
    nombre,
    codActividad: receptor.activityCode,
    descActividad,
    nombreComercial: null,
    direccion: { ...receptor.address, complemento },
    telefono: phoneOrNull(receptor.phone),
    correo: receptor.email && /^\S+@\S+\.\S+$/.test(receptor.email) && receptor.email.length <= 100 ? receptor.email : null,
  };
}

export function buildCcf(input: CcfInput) {
  if (input.lines.length < 1 || input.lines.length > 2000) throw new DteBuildError("a CCF holds 1 to 2000 items");

  let grossCents = 0;
  let netE8 = BigInt(0);
  const cuerpoDocumento = input.lines.map((line, index) => {
    const descripcion = clip(line.description, 1500);
    if (!descripcion) throw new DteBuildError(`item ${index + 1} has no description`);
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new DteBuildError(`item ${index + 1} has an invalid quantity`);
    if (!Number.isSafeInteger(line.unitPriceCents) || line.unitPriceCents < 0) throw new DteBuildError(`item ${index + 1} has an invalid price`);
    if (line.lineTotalCents !== line.quantity * line.unitPriceCents) throw new DteBuildError(`item ${index + 1} total does not match quantity times price`);
    const unitNetE8 = roundDiv(BigInt(line.unitPriceCents) * E8_PER_CENT * GROSS_TO_NET_NUM, GROSS_TO_NET_DEN);
    const lineNetE8 = unitNetE8 * BigInt(line.quantity);
    grossCents += line.lineTotalCents;
    netE8 += lineNetE8;
    return {
      numItem: index + 1,
      tipoItem: line.kind === "service" ? TIPO_ITEM.SERVICIOS : TIPO_ITEM.BIENES,
      numeroDocumento: null,
      codigo: clip(line.code, 25),
      codTributo: null,
      descripcion,
      cantidad: line.quantity,
      uniMedida: UNIDAD_MEDIDA_UNIDAD,
      precioUni: fromE8(unitNetE8),
      montoDescu: 0,
      ventaNoSuj: 0,
      ventaExenta: 0,
      ventaGravada: fromE8(lineNetE8),
      tributos: [TRIBUTO_IVA.codigo],
      psv: 0,
      noGravado: 0,
    };
  });
  if (grossCents !== input.totalCents) throw new DteBuildError("items do not add up to the order total");
  if (!/^\d{2}$/.test(input.payment.code)) throw new DteBuildError("payment code is not CAT-017");

  const netCents = Number(roundDiv(netE8, E8_PER_CENT));
  const ivaCents = input.totalCents - netCents;
  const net = dollars(netCents);
  const total = dollars(input.totalCents);
  return {
    identificacion: identificacionBase({ ...input, version: SCHEMA_VERSION["03"], tipoDte: TIPO_DTE.CCF }),
    documentoRelacionado: null,
    emisor: emisorBlock(input.emisor),
    receptor: receptorBlock(input.receptor),
    otrosDocumentos: null,
    ventaTercero: null,
    cuerpoDocumento,
    resumen: {
      totalNoSuj: 0,
      totalExenta: 0,
      totalGravada: net,
      subTotalVentas: net,
      descuNoSuj: 0,
      descuExenta: 0,
      descuGravada: 0,
      porcentajeDescuento: 0,
      totalDescu: 0,
      tributos: [{ codigo: TRIBUTO_IVA.codigo, descripcion: TRIBUTO_IVA.descripcion, valor: dollars(ivaCents) }],
      subTotal: net,
      ivaPerci: 0,
      ivaRete: 0,
      montoTotalOperacion: total,
      totalNoGravado: 0,
      totalPagar: total,
      totalLetras: totalEnLetras(input.totalCents),
      saldoFavor: 0,
      condicionOperacion: CONDICION_OPERACION.CONTADO,
      pagos: [{ codigo: input.payment.code, montoPago: total, referencia: clip(input.payment.reference, 50), plazo: null, periodo: null }],
      numPagoElectronico: null,
      observaciones: clip(input.observations, 3000),
    },
    apendice: null,
  };
}

export type CcfDocument = ReturnType<typeof buildCcf>;
