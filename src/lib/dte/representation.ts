import "server-only";
import type { InvoiceStatus } from "@prisma/client";
import { db } from "../db";

/**
 * Lo que se entrega al receptor (Manual Tecnologico v2.0, seccion 6.5): la representacion
 * grafica y el archivo JSON con la estructura de datos, la firma electronica y el sello de
 * recepcion. Ambos salen de lo guardado (`DtePayload` es de escritura unica), asi que se
 * pueden regenerar iguales en cualquier momento: no se almacenan aparte.
 */

/** Documentos con representacion grafica. Los eventos (invalidacion, retorno) no la tienen. */
export const DELIVERABLE_KINDS = ["SALE", "CREDIT_NOTE"] as const;
export const DELIVERABLE_STATUSES: InvoiceStatus[] = ["ISSUED", "ISSUED_WITH_OBSERVATIONS", "VOID_PENDING", "VOIDED"];

const PUBLIC_QUERY = "https://admin.factura.gob.sv/consultaPublica";

/** URL del QR (Manual Tecnologico v2.0, seccion 5). */
export function consultaPublicaUrl(input: { ambiente: string; codigoGeneracion: string; fecEmi: string }): string {
  const url = new URL(PUBLIC_QUERY);
  url.searchParams.set("ambiente", input.ambiente);
  url.searchParams.set("codGen", input.codigoGeneracion.toUpperCase());
  url.searchParams.set("fechaEmi", input.fecEmi);
  return url.toString();
}

export type DteDeliverable = Awaited<ReturnType<typeof loadDeliverable>>;

/**
 * El documento listo para entregar, o null si no hay nada que entregar (no existe, es un
 * evento, o aun no tiene sello). La venta usada en el contrato es la del JSON: los datos del
 * documento salen de lo que se firmo, nunca de la orden de hoy.
 */
export async function loadDeliverable(invoiceId: string) {
  const invoice = await db.invoiceDte.findUnique({
    where: { id: invoiceId },
    include: {
      payloads: true,
      order: { select: { id: true, orderNumber: true, userId: true, customerEmail: true, customerName: true, accessTokenHash: true, emailAccessTokenHash: true } },
    },
  });
  if (!invoice || !(DELIVERABLE_KINDS as readonly string[]).includes(invoice.kind) || !DELIVERABLE_STATUSES.includes(invoice.status)) return null;
  const { receptionSeal: seal, generationCode } = invoice;
  if (!seal || !generationCode) return null;
  // El JSON que Hacienda sello: el normal o su variante de contingencia.
  const via = (invoice.mhResponse as { via?: string } | null)?.via === "CONTINGENCY" ? "CONTINGENCY" : "ORIGINAL";
  const payload = invoice.payloads.find((row) => row.kind === via) ?? invoice.payloads.find((row) => row.kind === "ORIGINAL");
  if (!payload?.signedDocument) return null;
  const document = payload.payload as DteJson;
  return {
    invoice, document, signedDocument: payload.signedDocument, seal,
    voided: invoice.status === "VOIDED",
    qrUrl: consultaPublicaUrl({ ambiente: document.identificacion.ambiente, codigoGeneracion: generationCode, fecEmi: document.identificacion.fecEmi }),
  };
}

/** El archivo JSON del receptor: el documento, su firma y el sello de Hacienda. */
export function receiverJson(deliverable: NonNullable<DteDeliverable>): string {
  return `${JSON.stringify({ ...deliverable.document, firmaElectronica: deliverable.signedDocument, selloRecibido: deliverable.seal }, null, 2)}\n`;
}

/** Nombre de archivo: el codigo de generacion, como lo identifica Hacienda. */
export function deliverableFileName(deliverable: NonNullable<DteDeliverable>, extension: "pdf" | "json"): string {
  return `${deliverable.invoice.generationCode}.${extension}`;
}

/** Lo que la representacion lee del JSON firmado (Factura v2, CCF v4, NC v4). */
export type DteJson = {
  identificacion: { version: number; ambiente: string; tipoDte: string; numeroControl: string; codigoGeneracion: string; fecEmi: string; horEmi: string; tipoModelo?: number };
  documentoRelacionado?: { tipoDocumento: string; numeroDocumento: string; fechaEmision: string }[] | null;
  emisor: {
    nit: string; nrc: string; nombre: string; nombreComercial?: string | null; descActividad: string;
    direccion: { complemento: string }; telefono: string; correo: string;
  };
  receptor: {
    nombre?: string | null; nit?: string | null; nrc?: string | null; tipoDocumento?: string | null; numDocumento?: string | null;
    correo?: string | null; telefono?: string | null; descActividad?: string | null; direccion?: { complemento?: string } | null;
  } | null;
  cuerpoDocumento: {
    numItem: number; codigo?: string | null; descripcion: string; cantidad: number; precioUni: number;
    montoDescu?: number; ventaGravada: number; ivaItem?: number;
  }[];
  resumen: {
    totalGravada: number; subTotal?: number; totalIva?: number; tributos?: { codigo: string; descripcion: string; valor: number }[] | null;
    ivaRete1?: number; ivaRete?: number; montoTotalOperacion: number; totalPagar?: number; totalLetras: string;
  };
};
