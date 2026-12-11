import { MOTIVO_INVALIDACION, SCHEMA_VERSION, TIPO_DOCUMENTO_IDENTIFICACION } from "../catalogs/codes";
import { isEstablishmentCode, isPointOfSaleCode } from "../numero-control";
import { formatSvDateTime } from "../sv-time";
import { DteBuildError, clip, phoneOrNull, type DteEmisor } from "./common";

/**
 * Evento de invalidacion, JSON Schema `invalidacion-schema-v3`.
 *
 * La tienda solo invalida por rescision de la operacion (CAT-024 codigo 2): el cliente
 * devuelve y no hay documento que reemplace al invalidado, asi que `codigoGeneracionR` va
 * null. Los motivos 1 y 3 exigen sellar antes el documento sustituto (Manual Funcional v2.0,
 * seccion VII) y no se usan aqui.
 *
 * Los datos del receptor deben ser los mismos del documento a invalidar; cuando la Factura
 * no lo identifica, van null.
 */
export type EventPerson = { name: string; documentType: string; documentNumber: string };

export type InvalidacionInput = {
  ambiente: "00" | "01";
  codigoGeneracion: string;
  issuedAt: Date;
  emisor: DteEmisor;
  /** El documento sellado que se invalida. */
  target: {
    tipoDte: string;
    codigoGeneracion: string;
    selloRecibido: string;
    /** Null en eventos (el Evento de Retorno no lleva numero de control). */
    numeroControl: string | null;
    /** Fecha de generacion del documento, `YYYY-MM-DD`. */
    fecEmi: string;
    receptor: { documentType: string | null; documentNumber: string | null; name: string | null; phone: string | null; email: string | null } | null;
  };
  reason: string;
  /** Quien realiza el evento, por parte del emisor. */
  responsible: EventPerson;
  /** Quien lo solicita. Por omision, el mismo responsable. */
  requester?: EventPerson;
};

const DOCUMENT_TYPES: ReadonlySet<string> = new Set(Object.values(TIPO_DOCUMENTO_IDENTIFICACION));

/**
 * Documentos cuya invalidacion puede llevar la fecha del dia (hasta 3 meses despues): Factura,
 * Factura de Exportacion y Factura de Sujeto Excluido. Para los demas (CCF, notas, retorno),
 * la "Fecha del Evento" debe ser la misma fecha de generacion del documento a invalidar
 * (Manual Funcional v2.0, seccion VII, plazos en relacion a la "Fecha de Generacion").
 */
const EVENT_DATE_IS_TODAY: ReadonlySet<string> = new Set(["01", "11", "14"]);

function person(input: EventPerson, role: string) {
  const name = clip(input.name, 100);
  const number = clip(input.documentNumber, 20);
  if (!name || !number || !DOCUMENT_TYPES.has(input.documentType)) throw new DteBuildError(`${role} of the event is not identified`);
  return { name, type: input.documentType, number };
}

export function buildInvalidacion(input: InvalidacionInput) {
  const { emisor, target } = input;
  const nit = emisor.nit.replace(/\D/g, "");
  const nombre = clip(emisor.legalName, 250);
  const telefono = phoneOrNull(emisor.phone);
  if ((nit.length !== 14 && nit.length !== 9) || !nombre || !telefono) throw new DteBuildError("emisor profile is incomplete");
  if (!/^\S+@\S+\.\S+$/.test(emisor.email) || emisor.email.length > 100) throw new DteBuildError("emisor email is invalid");
  if (!isEstablishmentCode(emisor.establishmentCode) || !isPointOfSaleCode(emisor.pointOfSaleCode)) {
    throw new DteBuildError("emisor establishment or point of sale code is invalid");
  }
  if (target.selloRecibido.length !== 40) throw new DteBuildError("the document to invalidate has no reception seal");
  if (target.codigoGeneracion.length !== 36 || !/^\d{4}-\d{2}-\d{2}$/.test(target.fecEmi)) throw new DteBuildError("the document to invalidate is not identified");
  const motivoAnulacion = clip(input.reason, 200, 5);
  if (!motivoAnulacion) throw new DteBuildError("an invalidation needs a reason");
  const responsible = person(input.responsible, "responsible");
  const requester = person(input.requester ?? input.responsible, "requester");

  const receptor = target.receptor;
  const numDocumento = clip(receptor?.documentNumber, 20);
  const today = formatSvDateTime(input.issuedAt);
  const fecEmi = EVENT_DATE_IS_TODAY.has(target.tipoDte) ? today.fecEmi : target.fecEmi;
  const horEmi = today.horEmi;
  return {
    identificacion: {
      version: SCHEMA_VERSION.INVALIDACION,
      ambiente: input.ambiente,
      codigoGeneracion: input.codigoGeneracion.toUpperCase(),
      fecEmi,
      horEmi,
      fusion: null,
    },
    emisor: {
      nit,
      nombre,
      // Los codigos asignados por Hacienda son los del numero de control; no hay codigo interno aparte.
      codEstableMH: emisor.establishmentCode,
      codEstable: null,
      codPuntoVentaMH: emisor.pointOfSaleCode,
      codPuntoVenta: null,
      telefono,
      correo: emisor.email,
    },
    documento: {
      tipoDte: target.tipoDte,
      codigoGeneracion: target.codigoGeneracion.toUpperCase(),
      selloRecibido: target.selloRecibido,
      numeroControl: target.numeroControl,
      fecEmi: target.fecEmi,
      codigoGeneracionR: null,
      tipoDocumento: numDocumento ? receptor?.documentType ?? null : null,
      numDocumento: numDocumento && receptor?.documentType ? numDocumento : null,
      nombre: clip(receptor?.name, 250),
      telefono: phoneOrNull(receptor?.phone),
      correo: clip(receptor?.email, 100),
    },
    motivo: {
      tipoAnulacion: MOTIVO_INVALIDACION.RESCINDIR_OPERACION,
      motivoAnulacion,
      nombreResponsable: responsible.name,
      tipDocResponsable: responsible.type,
      numDocResponsable: responsible.number,
      nombreSolicita: requester.name,
      tipDocSolicita: requester.type,
      numDocSolicita: requester.number,
    },
  };
}

export type InvalidacionDocument = ReturnType<typeof buildInvalidacion>;
