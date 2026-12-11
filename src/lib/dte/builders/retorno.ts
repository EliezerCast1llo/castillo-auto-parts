import { SCHEMA_VERSION, TIPO_DTE } from "../catalogs/codes";
import { isEstablishmentCode, isPointOfSaleCode } from "../numero-control";
import { totalEnLetras } from "../total-letras";
import { DteBuildError, clip, identificacionBase, type DteEmisor } from "./common";
import type { FacturaDocument } from "./factura";

/**
 * Evento de Retorno (CAT-002 codigo 18), JSON Schema `fe-eret-v1`: documenta el reembolso de
 * una Factura ya sellada (Manual Funcional v2.0, seccion X). Es un evento, no un DTE: se
 * identifica solo por su codigo de generacion, sin numero de control.
 *
 * Esta version devuelve la Factura completa. Los items se copian de la Factura original,
 * cada uno referenciando su codigo de generacion. La suma de los retornos de una Factura no
 * puede superar su valor; un retorno parcial no esta soportado todavia.
 */
export type RetornoInput = {
  ambiente: "00" | "01";
  codigoGeneracion: string;
  issuedAt: Date;
  contingency?: { type: 1 | 2 | 3 | 4 | 5; reason: string | null };
  emisor: DteEmisor;
  /** El JSON de la Factura sellada que se devuelve. */
  original: FacturaDocument;
};

export function buildRetorno(input: RetornoInput) {
  const { original, emisor } = input;
  if (original.identificacion.tipoDte !== TIPO_DTE.FACTURA) throw new DteBuildError("a return event applies to a Factura");
  const nit = emisor.nit.replace(/\D/g, "");
  const nombre = clip(emisor.legalName, 250);
  if ((nit.length !== 14 && nit.length !== 9) || !nombre) throw new DteBuildError("emisor profile is incomplete");
  if (!isEstablishmentCode(emisor.establishmentCode) || !isPointOfSaleCode(emisor.pointOfSaleCode)) {
    throw new DteBuildError("emisor establishment or point of sale code is invalid");
  }
  const related = original.identificacion.codigoGeneracion;
  // `numeroControl` y `tipoDte` son de los DTE; el evento lleva `tipoEvento`.
  const { numeroControl, tipoDte, ...identificacion } = identificacionBase({
    ...input, numeroControl: "", version: SCHEMA_VERSION.RETORNO, tipoDte: TIPO_DTE.RETORNO,
  });
  void numeroControl;
  const receptor = original.receptor;
  const { resumen } = original;

  return {
    identificacion: { ...identificacion, tipoEvento: tipoDte, fusion: null },
    documentoRelacionado: [{ tipoDocumento: TIPO_DTE.FACTURA, codigoGeneracion: related, fechaEmision: original.identificacion.fecEmi }],
    emisor: {
      nit,
      nombre,
      codEstableMH: emisor.establishmentCode,
      codEstable: null,
      codPuntoVentaMH: emisor.pointOfSaleCode,
      codPuntoVenta: null,
      recintoFiscal: null,
      tipoRegimen: null,
      regimen: null,
      tipoItemExpor: null,
    },
    // El receptor de la Factura; null cuando la Factura no lo identifica.
    documento: receptor && (receptor.nombre || receptor.numDocumento)
      ? {
          tipoDocumento: receptor.tipoDocumento,
          numDocumento: receptor.numDocumento,
          nombre: receptor.nombre,
          codPais: null,
          nombrePais: null,
          telefono: receptor.telefono,
          correo: receptor.correo,
        }
      : null,
    ventaTercero: null,
    compraTercero: null,
    cuerpoDocumento: original.cuerpoDocumento.map((item) => ({
      numItem: item.numItem,
      tipoItem: item.tipoItem,
      codigoGeneracion: related,
      cantidad: item.cantidad,
      precioUni: item.precioUni,
      descripcion: item.descripcion,
      codigo: item.codigo,
      uniMedida: item.uniMedida,
      montoDescu: item.montoDescu,
      codTributo: item.codTributo,
      ventaNoSuj: item.ventaNoSuj,
      ventaExenta: item.ventaExenta,
      ventaGravada: item.ventaGravada,
      compra: 0,
      tributos: item.tributos,
      psv: item.psv,
      ivaItem: item.ivaItem,
      noGravado: item.noGravado,
      seguro: 0,
      flete: 0,
      ivaRete: 0,
      reteRenta: 0,
    })),
    resumen: {
      totalNoSuj: resumen.totalNoSuj,
      totalExenta: resumen.totalExenta,
      totalGravada: resumen.totalGravada,
      totalCompraExcluidos: 0,
      subTotalVentas: resumen.subTotalVentas,
      tributos: resumen.tributos,
      totalSeguro: null,
      totalFlete: null,
      montoTotalOperacion: resumen.montoTotalOperacion,
      ivaRete: 0,
      reteRenta: null,
      totalNoGravado: resumen.totalNoGravado,
      totalPagar: resumen.totalPagar,
      totalLetras: totalEnLetras(Math.round(resumen.totalPagar * 100)),
      totalNoOnerosas: 0,
      totalIva: resumen.totalIva,
      saldoFavor: 0,
    },
    apendice: null,
  };
}

export type RetornoDocument = ReturnType<typeof buildRetorno>;
