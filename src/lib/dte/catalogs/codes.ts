/**
 * Catalogos pequenos de Hacienda (libro oficial del 1 de julio de 2026,
 * docs/dte/oficial/catalogos-facturacion-electronica.xlsx). Solo los valores que la tienda usa.
 */

/** CAT-002 Tipo de documento. */
export const TIPO_DTE = { FACTURA: "01", CCF: "03", NOTA_CREDITO: "05", RETORNO: "18" } as const;
export type TipoDte = (typeof TIPO_DTE)[keyof typeof TIPO_DTE];

/** Version del JSON Schema 2.0 por documento o evento (docs/dte/oficial/json-schemas). */
export const SCHEMA_VERSION = {
  "01": 2,
  "03": 4,
  "05": 4,
  INVALIDACION: 3,
  CONTINGENCIA: 4,
  RETORNO: 1,
} as const;

/**
 * Version que acompana al envio de un lote (`POST /fesv/recepcionlote`). El paquete oficial no
 * trae un esquema de lotes; el Manual Tecnologico v2.0 muestra `version: 1` en su ejemplo.
 */
export const LOT_VERSION = 1;

/** CAT-005 Tipo de contingencia. El 5 exige explicar el motivo (hasta 500 caracteres). */
export const TIPO_CONTINGENCIA = {
  MH_NO_DISPONIBLE: 1,
  EMISOR_NO_DISPONIBLE: 2,
  FALLA_INTERNET_EMISOR: 3,
  FALLA_ENERGIA_EMISOR: 4,
  OTRO: 5,
} as const;

/** CAT-007 Tipo de generacion del documento relacionado. */
export const TIPO_GENERACION = { FISICO: 1, ELECTRONICO: 2 } as const;

/** CAT-009 Tipo de establecimiento, segun la letra del codigo de establecimiento. */
export const TIPO_ESTABLECIMIENTO: Record<string, string> = { S: "01", M: "02", B: "04", P: "07" };

/** CAT-011 Tipo de item. */
export const TIPO_ITEM = { BIENES: 1, SERVICIOS: 2, AMBOS: 3, OTROS_TRIBUTOS: 4 } as const;

/** CAT-014 Unidad de medida: 59 = Unidad. */
export const UNIDAD_MEDIDA_UNIDAD = 59;

/** CAT-015 Tributos: IVA 13%. */
export const TRIBUTO_IVA = { codigo: "20", descripcion: "Impuesto al Valor Agregado 13%" } as const;

/** CAT-016 Condicion de la operacion. */
export const CONDICION_OPERACION = { CONTADO: 1, CREDITO: 2, OTRO: 3 } as const;

/** CAT-017 Forma de pago. */
export const FORMA_PAGO = {
  EFECTIVO: "01",
  TARJETA_DEBITO: "02",
  TARJETA_CREDITO: "03",
  CHEQUE: "04",
  TRANSFERENCIA: "05",
  OTROS: "99",
} as const;

/** CAT-022 Tipo de documento de identificacion del receptor. */
export const TIPO_DOCUMENTO_IDENTIFICACION = {
  NIT: "36",
  DUI: "13",
  OTRO: "37",
  PASAPORTE: "03",
  CARNET_RESIDENTE: "02",
} as const;

/** CAT-024 Motivo de la invalidacion. */
export const MOTIVO_INVALIDACION = { ERROR_EN_DOCUMENTO: 1, RESCINDIR_OPERACION: 2, OTRO: 3 } as const;

/**
 * Bajo este total la ley prohibe exigir documento de identidad o correo al consumidor final
 * (aviso de la DGII del 5 de septiembre de 2024, arts. 114 y 119-G del Codigo Tributario).
 * Desde este total, la Factura debe identificar al receptor.
 */
export const RECEPTOR_REQUIRED_FROM_CENTS = 2_500_000;
