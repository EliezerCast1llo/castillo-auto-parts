import { SCHEMA_VERSION, TIPO_DOCUMENTO_IDENTIFICACION, TIPO_ESTABLECIMIENTO } from "../catalogs/codes";
import { isEstablishmentCode, isPointOfSaleCode } from "../numero-control";
import { formatSvDateTime } from "../sv-time";
import { DteBuildError, clip, phoneOrNull, type DteEmisor } from "./common";
import type { EventPerson } from "./invalidacion";

/**
 * Evento de contingencia, JSON Schema `contingencia-schema-v4` (Manual Funcional v2.0,
 * seccion VIII). Informa a Hacienda que documentos se generaron sin poder transmitirse y por
 * que. Su sello es requisito para transmitir despues esos documentos.
 *
 * Plazos: el evento, hasta 24 horas despues de superada la causa; los documentos, hasta 72
 * horas despues del sello del evento.
 */
export type ContingenciaInput = {
  ambiente: "00" | "01";
  codigoGeneracion: string;
  /** Momento en que se transmite el evento. */
  transmittedAt: Date;
  emisor: DteEmisor;
  /** Responsable del establecimiento: Hacienda exige nombre y documento. */
  responsible: EventPerson;
  /** De 1 a 1000 documentos generados en contingencia. */
  documents: { tipoDte: string; codigoGeneracion: string }[];
  outageStartedAt: Date;
  outageEndedAt: Date;
  /** CAT-005. */
  type: 1 | 2 | 3 | 4 | 5;
  /** Obligatorio con el tipo 5. */
  reason?: string | null;
};

const DOCUMENT_TYPES: ReadonlySet<string> = new Set(Object.values(TIPO_DOCUMENTO_IDENTIFICACION));

export function buildContingencia(input: ContingenciaInput) {
  const { emisor } = input;
  const nit = emisor.nit.replace(/\D/g, "");
  const nombre = clip(emisor.legalName, 250);
  const telefono = phoneOrNull(emisor.phone);
  if ((nit.length !== 14 && nit.length !== 9) || !nombre || !telefono) throw new DteBuildError("emisor profile is incomplete");
  if (!/^\S+@\S+\.\S+$/.test(emisor.email) || emisor.email.length > 100) throw new DteBuildError("emisor email is invalid");
  if (!isEstablishmentCode(emisor.establishmentCode) || !isPointOfSaleCode(emisor.pointOfSaleCode)) {
    throw new DteBuildError("emisor establishment or point of sale code is invalid");
  }
  const nombreResponsable = clip(input.responsible.name, 100);
  const numeroDocResponsable = clip(input.responsible.documentNumber, 25);
  if (!nombreResponsable || !numeroDocResponsable || !DOCUMENT_TYPES.has(input.responsible.documentType)) {
    throw new DteBuildError("responsible of the establishment is not identified");
  }
  if (input.documents.length < 1 || input.documents.length > 1000) throw new DteBuildError("a contingency event reports 1 to 1000 documents");
  if (input.outageEndedAt < input.outageStartedAt) throw new DteBuildError("the contingency ends before it starts");
  const motivoContingencia = clip(input.reason, 500);
  if (input.type === 5 && !motivoContingencia) throw new DteBuildError("contingency type 5 needs a reason");

  const transmitted = formatSvDateTime(input.transmittedAt);
  const start = formatSvDateTime(input.outageStartedAt);
  const end = formatSvDateTime(input.outageEndedAt);
  return {
    identificacion: {
      version: SCHEMA_VERSION.CONTINGENCIA,
      ambiente: input.ambiente,
      codigoGeneracion: input.codigoGeneracion.toUpperCase(),
      fTransmision: transmitted.fecEmi,
      hTransmision: transmitted.horEmi,
    },
    emisor: {
      nit,
      nombre,
      nombreResponsable,
      tipoDocResponsable: input.responsible.documentType,
      numeroDocResponsable,
      tipoEstablecimiento: TIPO_ESTABLECIMIENTO[emisor.establishmentCode[0]],
      codEstableMH: emisor.establishmentCode,
      codPuntoVentaMH: emisor.pointOfSaleCode,
      telefono,
      correo: emisor.email,
    },
    detalleDTE: input.documents.map((document, index) => ({
      noItem: index + 1,
      tipoDoc: document.tipoDte,
      codigoGeneracion: document.codigoGeneracion.toUpperCase(),
    })),
    motivo: {
      fInicio: start.fecEmi,
      fFin: end.fecEmi,
      hInicio: start.horEmi,
      hFin: end.horEmi,
      tipoContingencia: input.type,
      motivoContingencia,
    },
  };
}

export type ContingenciaDocument = ReturnType<typeof buildContingencia>;
