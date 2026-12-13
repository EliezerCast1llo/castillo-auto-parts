import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getEmailProvider, getTransactionalEmailFrom } from "../email";
import type { EmailMessage } from "../email/provider";
import { logError } from "../logger";
import { localErrorCode } from "../monitoring-event";
import { dteEvent } from "./emit";
import { renderDtePdf } from "./pdf";
import { TEST_SUITE_PREFIX } from "./test-suite-data";
import { DELIVERABLE_KINDS, deliverableFileName, loadDeliverable, receiverJson, type DteDeliverable } from "./representation";

/**
 * Entrega al receptor (Manual Tecnologico v2.0, seccion 6.5): un correo con la representacion
 * grafica (PDF) y el archivo JSON (documento, firma y sello). Si despues el documento se
 * invalida, un segundo correo se lo avisa con el PDF marcado ANULADO.
 *
 * Lo hace el cron, no el pago: renderizar y enviar no debe alargar la respuesta al proveedor
 * de pagos. Cada correo se envia una sola vez por documento: una toma exclusiva evita dos
 * envios simultaneos y la llave de idempotencia del proveedor cubre un reintento tras una
 * respuesta perdida.
 */
const LEASE_MS = 2 * 60_000;
const TEMPLATE = { delivery: "dte_delivery", voided: "dte_void_notice" } as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const TITLES: Record<string, string> = { "01": "Factura", "03": "Comprobante de Crédito Fiscal", "05": "Nota de Crédito" };

type Notice = keyof typeof TEMPLATE;

function recipient(deliverable: NonNullable<DteDeliverable>): string | null {
  const email = (deliverable.document.receptor?.correo ?? deliverable.invoice.receiverEmail ?? deliverable.invoice.order.customerEmail)?.trim();
  return email && EMAIL.test(email) ? email : null;
}

async function message(deliverable: NonNullable<DteDeliverable>, to: string, notice: Notice): Promise<EmailMessage> {
  const { document, invoice } = deliverable;
  const id = document.identificacion;
  const title = TITLES[id.tipoDte] ?? "Documento tributario electrónico";
  const testing = id.ambiente !== "01";
  const lines = notice === "delivery"
    ? [`Adjuntamos su ${title} electrónica de la orden ${invoice.order.orderNumber}.`]
    : [`Su ${title} electrónica de la orden ${invoice.order.orderNumber} fue invalidada ante el Ministerio de Hacienda y ya no tiene validez.`];
  lines.push(
    "",
    `Número de control: ${id.numeroControl}`,
    `Código de generación: ${id.codigoGeneracion}`,
    `Sello de recepción: ${deliverable.seal}`,
    `Fecha de emisión: ${id.fecEmi}`,
    "",
    `Consúltela en el Ministerio de Hacienda: ${deliverable.qrUrl}`,
  );
  if (testing) lines.push("", "Documento emitido en el ambiente de pruebas de Hacienda: no tiene validez fiscal.");
  const text = lines.join("\n");
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const html = `<div style="font-size:14px;line-height:1.5">${lines
    .map((line) => (line ? `<p style="margin:0">${escape(line).replace(escape(deliverable.qrUrl), `<a href="${escape(deliverable.qrUrl)}">${escape(deliverable.qrUrl)}</a>`)}</p>` : "<br>"))
    .join("")}</div>`;
  const subject = notice === "delivery"
    ? `${title} electrónica ${id.numeroControl}`
    : `${title} electrónica ${id.numeroControl} invalidada`;
  return {
    to, from: getTransactionalEmailFrom(), subject: testing ? `[PRUEBAS] ${subject}` : subject, text, html,
    idempotencyKey: `dte-${notice}:${invoice.id}`, signal: AbortSignal.timeout(15_000),
    attachments: [
      { filename: deliverableFileName(deliverable, "pdf"), content: await renderDtePdf(deliverable), contentType: "application/pdf" },
      ...(notice === "delivery"
        ? [{ filename: deliverableFileName(deliverable, "json"), content: Buffer.from(receiverJson(deliverable)), contentType: "application/json" }]
        : []),
    ],
  };
}

/**
 * Envia un correo de un documento. True si quedo enviado por esta llamada. Sin correo valido
 * del receptor se da por resuelto (no hay a quien entregar) y queda en la bitacora.
 */
async function send(invoiceId: string, notice: Notice, now: Date): Promise<boolean> {
  const field = notice === "delivery" ? "deliveredAt" : "voidNoticeSentAt";
  const claimed = await db.invoiceDte.updateMany({
    where: {
      id: invoiceId, [field]: null, ...(notice === "voided" ? { status: "VOIDED", deliveredAt: { not: null } } : {}),
      OR: [{ deliveryLease: null }, { deliveryLease: { lt: now } }],
    },
    data: { deliveryLease: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return false;

  const release = (data: Prisma.InvoiceDteUpdateManyMutationInput = {}) =>
    db.invoiceDte.updateMany({ where: { id: invoiceId }, data: { ...data, deliveryLease: null } });
  const deliverable = await loadDeliverable(invoiceId);
  if (!deliverable) { await release(); return false; }
  const to = recipient(deliverable);
  if (!to) {
    await release({ [field]: now });
    await dteEvent(db, invoiceId, notice === "delivery" ? "delivered" : "void_notified", { sent: false, reason: "no_recipient" });
    return false;
  }

  const provider = getEmailProvider();
  let email: EmailMessage | null = null;
  try {
    email = await message(deliverable, to, notice);
    const result = await provider.sendEmail(email);
    await db.$transaction(async (tx) => {
      await tx.invoiceDte.updateMany({ where: { id: invoiceId }, data: { [field]: new Date(), deliveryLease: null } });
      await dteEvent(tx, invoiceId, notice === "delivery" ? "delivered" : "void_notified", { sent: true, provider: result.provider });
      await tx.emailLog.create({
        data: {
          externalId: result.externalId, provider: result.provider, recipient: to, sentAt: new Date(), status: result.status,
          subject: email!.subject, template: TEMPLATE[notice], payloadJson: { subject: email!.subject, to, invoiceId },
        },
      });
    });
    return true;
  } catch (error) {
    await release();
    await logError({ context: "dte_delivery", outcome: "failed" }, error);
    await dteEvent(db, invoiceId, "delivery_failed", { notice, code: localErrorCode(error) });
    await db.emailLog.create({
      data: {
        errorMessage: localErrorCode(error), provider: provider.name, recipient: to, status: "FAILED",
        subject: email?.subject ?? TEMPLATE[notice], template: TEMPLATE[notice], payloadJson: { to, invoiceId },
      },
    }).catch(() => {});
    return false;
  }
}

export const deliverDte = (invoiceId: string, now = new Date()) => send(invoiceId, "delivery", now);
export const notifyVoidedDte = (invoiceId: string, now = new Date()) => send(invoiceId, "voided", now);

/**
 * Paso del cron: entrega lo sellado que aun no se entrego y avisa lo invalidado. Solo lo
 * emitido desde la fecha de arranque del perfil: el historial previo no recibe correos.
 */
export async function deliverPendingDtes(limit = 5, now = new Date()): Promise<void> {
  const profile = await db.fiscalProfile.findUnique({ where: { id: "default" }, select: { issueOrdersPaidFrom: true } });
  if (!profile?.issueOrdersPaidFrom) return;
  const since = { createdAt: { gte: profile.issueOrdersPaidFrom } };
  // Las ordenes sinteticas de las pruebas minimas no tienen a quien entregar.
  const kinds = { kind: { in: [...DELIVERABLE_KINDS] }, order: { orderNumber: { not: { startsWith: TEST_SUITE_PREFIX } } } };
  const pending = await db.invoiceDte.findMany({
    where: { ...since, ...kinds, deliveredAt: null, status: { in: ["ISSUED", "ISSUED_WITH_OBSERVATIONS", "VOID_PENDING"] }, receptionSeal: { not: null } },
    select: { id: true }, orderBy: { issuedAt: "asc" }, take: limit,
  });
  for (const row of pending) await deliverDte(row.id, now);
  const voided = await db.invoiceDte.findMany({
    where: { ...since, ...kinds, status: "VOIDED", deliveredAt: { not: null }, voidNoticeSentAt: null },
    select: { id: true }, orderBy: { updatedAt: "asc" }, take: limit,
  });
  for (const row of voided) await notifyVoidedDte(row.id, now);
}
