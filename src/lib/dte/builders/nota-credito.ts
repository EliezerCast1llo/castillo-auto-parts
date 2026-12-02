import { CONDICION_OPERACION, SCHEMA_VERSION, TIPO_DTE, TIPO_DOCUMENTO_IDENTIFICACION, TIPO_GENERACION } from "../catalogs/codes";
import { totalEnLetras } from "../total-letras";
import type { CcfDocument } from "./ccf";
import { DteBuildError, clip, emisorBlock, identificacionBase, type DteEmisor } from "./common";

/**
 * Nota de Credito (tipo 05), JSON Schema `fe-nc-v4`: el ajuste a un Comprobante de Credito
 * Fiscal ya sellado.
 *
 * Esta version revierte el CCF completo. Los items se copian del CCF original, cada uno
 * referenciando su codigo de generacion, para que los montos coincidan con lo que Hacienda
 * ya tiene. Un ajuste parcial (devolver solo algunos items) no esta soportado todavia.
 *
 * Diferencias de estructura frente al CCF: el emisor no lleva codigos de establecimiento, el
 * receptor se identifica con tipo y numero de documento, cada item declara su IVA y el
 * resumen no lleva pagos.
 */
export type NotaCreditoInput = {
  ambiente: "00" | "01";
  numeroControl: string;
  codigoGeneracion: string;
  issuedAt: Date;
  contingency?: { type: 1 | 2 | 3 | 4 | 5; reason: string | null };
  emisor: DteEmisor;
  /** El JSON del CCF sellado que se ajusta. */
  original: CcfDocument;
  observations?: string | null;
};

const round8 = (value: number) => Math.round(value * 1e8) / 1e8;

export function buildNotaCredito(input: NotaCreditoInput) {
  const { original } = input;
  if (original.identificacion.tipoDte !== TIPO_DTE.CCF) throw new DteBuildError("a credit note adjusts a CCF");
  const related = original.identificacion.codigoGeneracion;
  // `codEstable` y `codPuntoVenta` no existen en el emisor de la nota de credito.
  const { codEstable, codPuntoVenta, ...emisor } = emisorBlock(input.emisor);
  void codEstable; void codPuntoVenta;
  const { nit, ...receptor } = original.receptor;
  const iva = original.resumen.tributos[0];
  if (!iva || original.resumen.tributos.length !== 1) throw new DteBuildError("the CCF does not declare a single IVA tribute");

  return {
    identificacion: {
      ...identificacionBase({ ...input, version: SCHEMA_VERSION["05"], tipoDte: TIPO_DTE.NOTA_CREDITO }),
      fusion: null,
    },
    documentoRelacionado: [{
      tipoDocumento: TIPO_DTE.CCF,
      tipoGeneracion: TIPO_GENERACION.ELECTRONICO,
      numeroDocumento: related,
      fechaEmision: original.identificacion.fecEmi,
    }],
    emisor,
    receptor: {
      // Un NIT de 9 digitos es el DUI de una persona natural homologada.
      tipoDocumento: nit.length === 9 ? TIPO_DOCUMENTO_IDENTIFICACION.DUI : TIPO_DOCUMENTO_IDENTIFICACION.NIT,
      numDocumento: nit,
      ...receptor,
    },
    ventaTercero: null,
    cuerpoDocumento: original.cuerpoDocumento.map((item) => ({
      numItem: item.numItem,
      tipoItem: item.tipoItem,
      numeroDocumento: related,
      cantidad: item.cantidad,
      codigo: item.codigo,
      codTributo: item.codTributo,
      uniMedida: item.uniMedida,
      descripcion: item.descripcion,
      precioUni: item.precioUni,
      montoDescu: item.montoDescu,
      ventaNoSuj: item.ventaNoSuj,
      ventaExenta: item.ventaExenta,
      ventaGravada: item.ventaGravada,
      tributos: item.tributos,
      noGravado: item.noGravado,
      ivaPerci: 0,
      totalIva: round8(item.ventaGravada * 0.13),
      ivaRete: 0,
    })),
    resumen: {
      totalNoSuj: original.resumen.totalNoSuj,
      totalExenta: original.resumen.totalExenta,
      totalGravada: original.resumen.totalGravada,
      subTotalVentas: original.resumen.subTotalVentas,
      totalDescu: original.resumen.totalDescu,
      tributos: original.resumen.tributos,
      montoTotalOperacion: original.resumen.montoTotalOperacion,
      ivaPerci: 0,
      // El mismo IVA que el CCF declaro: lo cobrado menos la venta gravada.
      totalIva: iva.valor,
      ivaRete: 0,
      totalNoGravado: original.resumen.totalNoGravado,
      totalPagar: original.resumen.totalPagar,
      totalLetras: totalEnLetras(Math.round(original.resumen.totalPagar * 100)),
      condicionOperacion: CONDICION_OPERACION.CONTADO,
      observaciones: clip(input.observations, 3000),
      codigoRetencionMH: null,
    },
    apendice: null,
  };
}

export type NotaCreditoDocument = ReturnType<typeof buildNotaCredito>;
