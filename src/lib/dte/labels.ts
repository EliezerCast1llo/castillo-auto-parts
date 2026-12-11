/** Textos del panel para tipos y estados de los documentos fiscales. */
export const DTE_KIND_LABELS: Record<string, string> = {
  CREDIT_NOTE: "Nota de crédito",
  INVALIDATION: "Invalidación",
  RETURN_EVENT: "Evento de retorno",
  SALE: "Documento de venta",
};

export const DTE_TYPE_LABELS: Record<string, string> = {
  "01": "Factura",
  "03": "CCF",
  "05": "Nota de crédito",
};

export const DTE_STATUS_LABELS: Record<string, string> = {
  CONTINGENCY_NOTIFIED: "Contingencia: evento aceptado",
  CONTINGENCY_PENDING: "En contingencia",
  DRAFT: "En proceso",
  ISSUED: "Sellado",
  ISSUED_WITH_OBSERVATIONS: "Sellado con observaciones",
  REJECTED: "Rechazado por Hacienda",
  SIGNING: "En proceso",
  TRANSMITTING: "Esperando a Hacienda",
  VOIDED: "Invalidado",
  VOID_PENDING: "Invalidación en curso",
};

export function dteStatusLabel(invoice: { status: string; supersededAt?: Date | null }): string {
  if (invoice.supersededAt) return "Rechazado · reemitido";
  return DTE_STATUS_LABELS[invoice.status] ?? invoice.status;
}

/** Causa del ultimo intento fallido, en palabras de operaciones. */
export const DTE_ERROR_LABELS: Record<string, string> = {
  AUTH_PAUSED: "Contraseña de la API rechazada: actualízala en el perfil fiscal",
  CONFIG_INVALID: "Datos del documento o del perfil fiscal incompletos",
  CONFIG_MISSING: "Falta el perfil fiscal",
  PROVIDER_REJECTED: "Hacienda rechazó el documento",
  PROVIDER_UNAVAILABLE: "Hacienda no respondió",
};
