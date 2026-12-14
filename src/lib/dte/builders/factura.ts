import { CONDICION_OPERACION, RECEPTOR_REQUIRED_FROM_CENTS, SCHEMA_VERSION, TIPO_DTE, TIPO_ITEM, UNIDAD_MEDIDA_UNIDAD } from "../catalogs/codes";
import { totalEnLetras } from "../total-letras";
import {
  DteBuildError, clip, dollars, emisorBlock, identificacionBase, includedIvaCents, phoneOrNull,
  type DteDireccion, type DteEmisor,
} from "./common";

/**
 * Factura electronica (tipo 01), JSON Schema `fe-f-v2`.
 *
 * Es el documento del consumidor final: los precios llevan el IVA incluido y cada item
 * declara cuanto de su venta es IVA (`ivaItem`). El IVA no va en `tributos`; ese arreglo es
 * para otros impuestos.
 *
 * Toda la aritmetica es en centavos enteros y el IVA de cada linea se redondea al centavo,
 * de modo que el resumen es la suma exacta del cuerpo: sin holguras que explicar.
 */
export type FacturaLine = {
  /** SKU u otro codigo propio, hasta 25 caracteres. */
  code: string | null;
  description: string;
  quantity: number;
  /** Precio unitario con IVA incluido. */
  unitPriceCents: number;
  /** `quantity * unitPriceCents`: se verifica, no se recalcula. */
  lineTotalCents: number;
  /** Bien o servicio (el envio es un servicio). */
  kind: "goods" | "service";
};

export type FacturaReceptor = {
  name: string | null;
  /** CAT-022; va junto con `document` o no va. */
  documentType: string | null;
  document: string | null;
  phone: string | null;
  email: string | null;
  address: DteDireccion | null;
};

export type FacturaInput = {
  ambiente: "00" | "01";
  numeroControl: string;
  codigoGeneracion: string;
  issuedAt: Date;
  contingency?: { type: 1 | 2 | 3 | 4 | 5; reason: string | null };
  emisor: DteEmisor;
  receptor: FacturaReceptor | null;
  lines: FacturaLine[];
  /** Total cobrado; debe ser la suma de las lineas. */
  totalCents: number;
  /** CAT-017 y referencia del cobro (por ejemplo el id de la transaccion). */
  payment: { code: string; reference: string | null };
  observations?: string | null;
};

function receptorBlock(receptor: FacturaReceptor | null, totalCents: number) {
  const nombre = clip(receptor?.name, 250);
  const numDocumento = clip(receptor?.document?.replace(/[\s-]/g, ""), 20);
  const tipoDocumento = numDocumento ? receptor?.documentType ?? null : null;
  if (numDocumento && !tipoDocumento) throw new DteBuildError("receptor document needs its type");
  if (totalCents >= RECEPTOR_REQUIRED_FROM_CENTS && !(nombre && numDocumento)) {
    throw new DteBuildError("a Factura of USD 25,000 or more must identify the receptor");
  }
  const correo = receptor?.email && /^\S+@\S+\.\S+$/.test(receptor.email) && receptor.email.length >= 6 && receptor.email.length <= 100 ? receptor.email : null;
  const telefono = phoneOrNull(receptor?.phone);
  const complemento = clip(receptor?.address?.complemento, 200);
  if (!nombre && !numDocumento && !correo && !telefono) return null;
  return {
    tipoDocumento,
    numDocumento: tipoDocumento ? numDocumento : null,
    nrc: null,
    nombre,
    codActividad: null,
    descActividad: null,
    direccion: receptor?.address && complemento ? { ...receptor.address, complemento } : null,
    telefono,
    correo,
  };
}

export function buildFactura(input: FacturaInput) {
  if (input.lines.length < 1 || input.lines.length > 2000) throw new DteBuildError("a Factura holds 1 to 2000 items");

  let totalGravadaCents = 0;
  let totalIvaCents = 0;
  const cuerpoDocumento = input.lines.map((line, index) => {
    const descripcion = clip(line.description, 1500);
    if (!descripcion) throw new DteBuildError(`item ${index + 1} has no description`);
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new DteBuildError(`item ${index + 1} has an invalid quantity`);
    if (!Number.isSafeInteger(line.unitPriceCents) || line.unitPriceCents < 0) throw new DteBuildError(`item ${index + 1} has an invalid price`);
    if (line.lineTotalCents !== line.quantity * line.unitPriceCents) throw new DteBuildError(`item ${index + 1} total does not match quantity times price`);
    const ivaCents = includedIvaCents(line.lineTotalCents);
    totalGravadaCents += line.lineTotalCents;
    totalIvaCents += ivaCents;
    return {
      numItem: index + 1,
      tipoItem: line.kind === "service" ? TIPO_ITEM.SERVICIOS : TIPO_ITEM.BIENES,
      numeroDocumento: null,
      cantidad: line.quantity,
      codigo: clip(line.code, 25),
      codTributo: null,
      uniMedida: UNIDAD_MEDIDA_UNIDAD,
      descripcion,
      precioUni: dollars(line.unitPriceCents),
      montoDescu: 0,
      ventaNoSuj: 0,
      ventaExenta: 0,
      ventaGravada: dollars(line.lineTotalCents),
      tributos: null,
      psv: 0,
      noGravado: 0,
      ivaItem: dollars(ivaCents),
    };
  });
  if (totalGravadaCents !== input.totalCents) throw new DteBuildError("items do not add up to the order total");
  if (!/^\d{2}$/.test(input.payment.code)) throw new DteBuildError("payment code is not CAT-017");

  const total = dollars(input.totalCents);
  return {
    identificacion: identificacionBase({ ...input, version: SCHEMA_VERSION["01"], tipoDte: TIPO_DTE.FACTURA }),
    documentoRelacionado: null,
    emisor: emisorBlock(input.emisor),
    receptor: receptorBlock(input.receptor, input.totalCents),
    otrosDocumentos: null,
    ventaTercero: null,
    cuerpoDocumento,
    resumen: {
      totalNoSuj: 0,
      totalExenta: 0,
      totalGravada: total,
      subTotalVentas: total,
      descuNoSuj: 0,
      descuExenta: 0,
      descuGravada: 0,
      porcentajeDescuento: 0,
      totalDescu: 0,
      tributos: null,
      subTotal: total,
      ivaRete: 0,
      montoTotalOperacion: total,
      totalNoGravado: 0,
      totalPagar: total,
      totalLetras: totalEnLetras(input.totalCents),
      totalIva: dollars(totalIvaCents),
      saldoFavor: 0,
      condicionOperacion: CONDICION_OPERACION.CONTADO,
      pagos: [{ codigo: input.payment.code, montoPago: total, referencia: clip(input.payment.reference, 50), plazo: null, periodo: null }],
      numPagoElectronico: null,
      observaciones: clip(input.observations, 3000),
    },
    apendice: null,
  };
}

export type FacturaDocument = ReturnType<typeof buildFactura>;
