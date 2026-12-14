import { actividadEconomica } from "./catalogs/actividades-economicas";
import { distritoByKey } from "./catalogs/distritos";

/**
 * Corrección de los datos del receptor de una orden, antes de reemitir un rechazo
 * o de completar un crédito fiscal que no pudo armarse.
 *
 * El tipo de documento pedido no se cambia aquí. Las reglas son las del esquema
 * oficial y las que ya aplican el checkout y los constructores: no se recorta en
 * silencio un valor que el esquema rechazaría.
 *
 * Teléfono y correo quedan opcionales (el issue lo deja por confirmar). Si vienen,
 * tienen que caber en el esquema y, el correo, en el formato que el constructor
 * acepta: si no, el documento saldría con null y la corrección no viajaría.
 */

export type FiscalMode = "manual" | "mock" | "mh";

export type FiscalCorrectionBlock =
  | "manual_mode"
  | "sealed"
  | "in_flight"
  | "contingency"
  | "not_paid"
  | "not_correctable";

const SEALED = new Set(["ISSUED", "ISSUED_WITH_OBSERVATIONS", "VOID_PENDING", "VOIDED"]);
const IN_FLIGHT = new Set(["DRAFT", "SIGNING", "TRANSMITTING"]);
const CONTINGENCY = new Set(["CONTINGENCY_PENDING", "CONTINGENCY_NOTIFIED"]);

export type FiscalCorrectionGate =
  | { ok: true; kind: "rejected" | "pending"; rejectedInvoiceId: string | null }
  | { ok: false; code: FiscalCorrectionBlock };

export function fiscalCorrectionGate(input: {
  mode: FiscalMode;
  /** Orden pagada, en un estado en el que ya se emitiría. */
  orderPaid: boolean;
  /** Venta con `supersededAt` nulo, si existe. Una reemplazada no cuenta. */
  liveSale: { id: string; status: string; supersededAt: Date | null } | null;
}): FiscalCorrectionGate {
  if (input.mode === "manual") return { ok: false, code: "manual_mode" };
  const sale = input.liveSale && !input.liveSale.supersededAt ? input.liveSale : null;
  if (sale) {
    if (sale.status === "REJECTED") return { ok: true, kind: "rejected", rejectedInvoiceId: sale.id };
    if (SEALED.has(sale.status)) return { ok: false, code: "sealed" };
    if (IN_FLIGHT.has(sale.status)) return { ok: false, code: "in_flight" };
    if (CONTINGENCY.has(sale.status)) return { ok: false, code: "contingency" };
    return { ok: false, code: "not_correctable" };
  }
  if (input.orderPaid) return { ok: true, kind: "pending", rejectedInvoiceId: null };
  return { ok: false, code: "not_paid" };
}

export function fiscalCorrectionDeniedMessage(code: FiscalCorrectionBlock | "not_found" | "forbidden"): string {
  switch (code) {
    case "sealed":
      return "Este documento ya lo aceptó Hacienda o está anulado. Usa una nota de crédito o una invalidación; no se editan los datos.";
    case "in_flight":
      return "El documento está en proceso de envío. Cambiar los datos no cambia lo que ya se armó.";
    case "contingency":
      return "El documento está en contingencia. El JSON ya está armado, así que no se puede corregir desde aquí.";
    case "manual_mode":
      return "La emisión directa está apagada.";
    case "not_paid":
      return "Solo se corrigen los datos de una venta rechazada o de una orden pagada que todavía no tiene documento.";
    case "not_found":
      return "No encontramos esa orden.";
    case "forbidden":
      return "No tienes permiso para corregir datos fiscales.";
    case "not_correctable":
      return "Este documento no se puede corregir desde aquí.";
  }
}

/** Null o "01" es Factura, que es lo que se emite si la orden no pidió otra cosa. */
export function storedDocumentType(value: string | null | undefined): "01" | "03" | null {
  if (value == null || value === "01") return "01";
  if (value === "03") return "03";
  return null;
}

export type FiscalCorrectionInput = {
  receiverName?: string;
  receiverDocumentType?: string;
  receiverDocument?: string;
  receiverNrc?: string;
  activityCode?: string;
  distrito?: string;
  addressLine?: string;
  phone?: string;
  email?: string;
};

export type CorrectedFiscalFields = {
  receiverName: string | null;
  receiverDocumentType: string | null;
  receiverDocument: string | null;
  receiverNrc: string | null;
  activityCode: string | null;
  activityDescription: string | null;
  departamento: string | null;
  municipio: string | null;
  distrito: string | null;
  addressLine: string | null;
  phone: string | null;
  email: string | null;
};

export type FiscalFieldErrors = Record<string, string>;

const digits = (value: string | undefined) => (value ?? "").replace(/\D/g, "");
const text = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const EMAIL = /^\S+@\S+\.\S+$/;

function contactErrors(
  documentType: "01" | "03",
  input: FiscalCorrectionInput,
  errors: FiscalFieldErrors,
): { phone: string | null; email: string | null } {
  const phoneDigits = digits(input.phone);
  let phone: string | null = null;
  if (phoneDigits.length === 0) phone = null;
  else if (phoneDigits.length < 8 || phoneDigits.length > 30) errors.phone = "El teléfono debe tener entre 8 y 30 dígitos.";
  else phone = phoneDigits;

  const email = text(input.email);
  if (!email) return { phone, email: null };
  // Factura: fe-f-v2 exige correo de 6 a 100. CCF: fe-ccf-v4 lo deja en 1 a 100.
  const minEmail = documentType === "01" ? 6 : 1;
  if (email.length > 100 || !EMAIL.test(email)) errors.email = "Ingresa un correo válido.";
  else if (email.length < minEmail) errors.email = "El correo de la factura debe tener entre 6 y 100 caracteres.";
  return { phone, email: errors.email ? null : email };
}

export function validateFiscalCorrection(
  documentType: "01" | "03",
  input: FiscalCorrectionInput,
): { ok: true; data: CorrectedFiscalFields } | { ok: false; fieldErrors: FiscalFieldErrors } {
  const errors: FiscalFieldErrors = {};
  const name = text(input.receiverName);
  const address = text(input.addressLine);
  const { phone, email } = contactErrors(documentType, input, errors);

  if (name.length > 250) errors.receiverName = "El nombre debe tener entre 1 y 250 caracteres.";
  if (address.length > 200) errors.addressLine = "La dirección debe tener entre 1 y 200 caracteres.";

  if (documentType === "03") {
    if (name.length < 1) errors.receiverName = "El nombre debe tener entre 1 y 250 caracteres.";
    const nit = digits(input.receiverDocument);
    if (nit.length !== 14 && nit.length !== 9) errors.receiverDocument = "Ingresa un NIT de 14 dígitos (o DUI de 9).";
    const nrc = digits(input.receiverNrc);
    if (nrc.length < 2 || nrc.length > 8) errors.receiverNrc = "El NRC debe tener de 2 a 8 dígitos.";
    const activity = actividadEconomica(text(input.activityCode));
    if (!activity || activity.descripcion.length < 5 || activity.descripcion.length > 150) {
      errors.activityCode = "Selecciona una actividad económica del catálogo.";
    }
    const distrito = distritoByKey(text(input.distrito));
    if (!distrito) errors.distrito = "Selecciona un distrito del catálogo.";
    if (address.length < 1) errors.addressLine = "La dirección debe tener entre 1 y 200 caracteres.";
    if (!activity || !distrito || Object.keys(errors).length) return { ok: false, fieldErrors: errors };
    return {
      ok: true,
      data: {
        receiverName: name,
        receiverDocumentType: "36",
        receiverDocument: nit,
        receiverNrc: nrc,
        activityCode: activity.codigo,
        activityDescription: activity.descripcion,
        departamento: distrito.departamento,
        municipio: distrito.municipio,
        distrito: distrito.distrito,
        addressLine: address,
        phone,
        email,
      },
    };
  }

  const document = digits(input.receiverDocument);
  const documentTypeCode = text(input.receiverDocumentType);
  if (document || documentTypeCode) {
    if (!documentTypeCode) errors.receiverDocumentType = "Si indicas un número de documento, elige el tipo.";
    else if (documentTypeCode !== "13" && documentTypeCode !== "36") errors.receiverDocumentType = "Elige DUI o NIT.";
    else if (!document) errors.receiverDocument = "Ingresa el número de documento.";
    else if (document.length !== (documentTypeCode === "13" ? 9 : 14)) errors.receiverDocument = "Revisa el número de documento.";
  }
  if (address || text(input.distrito)) {
    const distrito = distritoByKey(text(input.distrito));
    if (!distrito) errors.distrito = "Selecciona un distrito del catálogo.";
    if (address.length < 1 && !errors.addressLine) errors.addressLine = "La dirección debe tener entre 1 y 200 caracteres.";
    if (!distrito || Object.keys(errors).length) return { ok: false, fieldErrors: errors };
    return {
      ok: true,
      data: {
        receiverName: name || null,
        receiverDocumentType: document ? documentTypeCode : null,
        receiverDocument: document || null,
        receiverNrc: null,
        activityCode: null,
        activityDescription: null,
        departamento: distrito.departamento,
        municipio: distrito.municipio,
        distrito: distrito.distrito,
        addressLine: address,
        phone,
        email,
      },
    };
  }

  if (Object.keys(errors).length) return { ok: false, fieldErrors: errors };
  return {
    ok: true,
    data: {
      receiverName: name || null,
      receiverDocumentType: document ? documentTypeCode : null,
      receiverDocument: document || null,
      receiverNrc: null,
      activityCode: null,
      activityDescription: null,
      departamento: null,
      municipio: null,
      distrito: null,
      addressLine: null,
      phone,
      email,
    },
  };
}
