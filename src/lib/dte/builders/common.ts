import { isEstablishmentCode, isPointOfSaleCode } from "../numero-control";
import { formatSvDateTime } from "../sv-time";

/**
 * Piezas comunes de los JSON de DTE (Normativa 2.0). Los constructores son puros: reciben
 * todo lo que necesitan y no leen base, reloj ni entorno, para poder validarlos contra los
 * JSON Schemas oficiales.
 */

/** El documento no puede construirse con estos datos. Nunca se transmite algo inconsistente. */
export class DteBuildError extends Error {
  constructor(readonly reason: string) {
    super(`DTE cannot be built: ${reason}`);
    this.name = "DteBuildError";
  }
}

export type DteEmisor = {
  legalName: string;
  tradeName: string | null;
  nit: string;
  nrc: string;
  activityCode: string;
  activityDescription: string;
  departamento: string;
  municipio: string;
  distrito: string;
  addressLine: string;
  phone: string;
  email: string;
  establishmentCode: string;
  pointOfSaleCode: string;
};

export type DteDireccion = { departamento: string; municipio: string; distrito: string; complemento: string };

/** Centavos enteros a dolares. Toda la aritmetica se hace en centavos; esto es solo la salida. */
export function dollars(cents: number): number {
  if (!Number.isSafeInteger(cents)) throw new DteBuildError("amount is not whole cents");
  return cents / 100;
}

/** IVA contenido en un monto con IVA incluido: 13/113, redondeado al centavo. */
export function includedIvaCents(grossCents: number): number {
  return Math.round((grossCents * 13) / 113);
}

const digits = (value: string) => value.replace(/\D/g, "");

/** Texto recortado a `max`, o null si queda mas corto que `min`. */
export function clip(value: string | null | undefined, max: number, min = 1): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim().slice(0, max).trim();
  return text.length >= min ? text : null;
}

/** Telefono como lo pide Hacienda (8 a 30 caracteres); null si no alcanza. */
export function phoneOrNull(value: string | null | undefined): string | null {
  const phone = digits(value ?? "");
  return phone.length >= 8 && phone.length <= 30 ? phone : null;
}

export function identificacionBase(input: {
  version: number;
  tipoDte: string;
  ambiente: "00" | "01";
  numeroControl: string;
  codigoGeneracion: string;
  issuedAt: Date;
  /** Emitido en contingencia: modelo diferido, transmision por contingencia. */
  contingency?: { type: 1 | 2 | 3 | 4 | 5; reason: string | null };
}) {
  const { fecEmi, horEmi } = formatSvDateTime(input.issuedAt);
  if (input.contingency?.type === 5 && !clip(input.contingency.reason, 500)) {
    throw new DteBuildError("contingency type 5 needs a reason");
  }
  return {
    version: input.version,
    ambiente: input.ambiente,
    tipoDte: input.tipoDte,
    numeroControl: input.numeroControl,
    codigoGeneracion: input.codigoGeneracion.toUpperCase(),
    tipoModelo: input.contingency ? 2 : 1,
    tipoOperacion: input.contingency ? 2 : 1,
    tipoContingencia: input.contingency?.type ?? null,
    motivoContin: input.contingency ? clip(input.contingency.reason, 500) : null,
    fecEmi,
    horEmi,
    tipoMoneda: "USD" as const,
  };
}

export function emisorBlock(emisor: DteEmisor) {
  const nit = digits(emisor.nit);
  const nrc = digits(emisor.nrc);
  const phone = phoneOrNull(emisor.phone);
  const complemento = clip(emisor.addressLine, 200);
  const nombre = clip(emisor.legalName, 250);
  const descActividad = clip(emisor.activityDescription, 150, 5);
  if (nit.length !== 14 && nit.length !== 9) throw new DteBuildError("emisor NIT must have 14 digits (or a 9-digit DUI)");
  if (nrc.length < 2 || nrc.length > 8) throw new DteBuildError("emisor NRC must have 2 to 8 digits");
  if (!/^\d{5,6}$/.test(emisor.activityCode)) throw new DteBuildError("emisor activity code is not CAT-019");
  if (!nombre || !descActividad || !complemento || !phone) throw new DteBuildError("emisor profile is incomplete");
  if (!/^\S+@\S+\.\S+$/.test(emisor.email) || emisor.email.length > 100) throw new DteBuildError("emisor email is invalid");
  if (!isEstablishmentCode(emisor.establishmentCode) || !isPointOfSaleCode(emisor.pointOfSaleCode)) {
    throw new DteBuildError("emisor establishment or point of sale code is invalid");
  }
  return {
    nit,
    nrc,
    nombre,
    codActividad: emisor.activityCode,
    descActividad,
    nombreComercial: clip(emisor.tradeName, 150),
    direccion: { departamento: emisor.departamento, municipio: emisor.municipio, distrito: emisor.distrito, complemento },
    telefono: phone,
    correo: emisor.email,
    codEstable: emisor.establishmentCode,
    codPuntoVenta: emisor.pointOfSaleCode,
  };
}

/**
 * Variante de contingencia de un documento ya construido: el mismo JSON, con el mismo codigo
 * de generacion y numero de control, declarado en modelo diferido y transmision por
 * contingencia (Manual Funcional v2.0, seccion VIII). Es lo unico que cambia; Hacienda
 * compara estos campos contra el evento de contingencia que informa el documento.
 */
export function contingencyVariant<T extends { identificacion: Record<string, unknown> }>(
  document: T, contingency: { type: 1 | 2 | 3 | 4 | 5; reason: string | null },
): T {
  const motivoContin = clip(contingency.reason, 500);
  if (contingency.type === 5 && !motivoContin) throw new DteBuildError("contingency type 5 needs a reason");
  return {
    ...document,
    identificacion: { ...document.identificacion, tipoModelo: 2, tipoOperacion: 2, tipoContingencia: contingency.type, motivoContin },
  };
}
