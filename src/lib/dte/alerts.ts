import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getEmailProvider, getTransactionalEmailFrom } from "../email";
import { logError } from "../logger";
import { dteError } from "./config";

/**
 * Avisos fiscales para operaciones, por correo y Telegram (los mismos destinos que Boxful:
 * `OPS_ALERT_EMAIL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`).
 *
 * Cada aviso es una fila con una llave propia: lo mismo no se avisa dos veces. Se encolan
 * dentro de la transaccion que registra el hecho y el cron los envia despues; un canal caido
 * no pierde el aviso, queda pendiente para la siguiente pasada.
 *
 * Un aviso nunca lleva datos del cliente: numero de orden, codigo y el mensaje de Hacienda.
 */
export const DTE_ALERT_LABELS = {
  DTE_REJECTED: "Hacienda rechazó un documento",
  AUTH_REJECTED: "Hacienda rechazó la contraseña de la API: emisión en pausa",
  DTE_STUCK: "Documento sin poder emitirse",
  CONTINGENCY_OPEN: "Documentos en contingencia",
  CONTINGENCY_BLOCKED: "Contingencia detenida: falta el responsable en el perfil fiscal",
  CONTINGENCY_EVENT_REJECTED: "Hacienda rechazó el evento de contingencia",
  CONTINGENCY_LOT_REJECTED: "Hacienda rechazó el lote de contingencia",
  CONTINGENCY_OVERDUE: "Contingencia cerca de vencer su plazo",
  CERTIFICATE_EXPIRING: "Certificado de firma por vencer",
  API_PASSWORD_EXPIRING: "Contraseña de la API de Hacienda por vencer",
} as const;
export type DteAlertCode = keyof typeof DTE_ALERT_LABELS;

const STUCK_AFTER_MS = 30 * 60_000;
const EVENT_DEADLINE_WARNING_MS = 12 * 3_600_000;
const LOT_DEADLINE_WARNING_MS = 48 * 3_600_000;
const DAY_MS = 86_400_000;
/** Hacienda vence la contrasena de la API cada 90 dias. */
const API_PASSWORD_DAYS = 90;
const LEASE_MS = 60_000;
const BATCH = 20;

export async function queueDteAlert(
  tx: Prisma.TransactionClient | typeof db,
  alert: { id: string; code: DteAlertCode; orderNumber?: string | null; detail?: string | null },
): Promise<void> {
  await tx.dteAlert.createMany({
    data: { id: alert.id, code: alert.code, orderNumber: alert.orderNumber ?? null, detail: alert.detail?.slice(0, 500) || null },
    skipDuplicates: true,
  });
}

/** Lo que solo se nota con el paso del tiempo: documentos atascados, plazos y vencimientos. */
export async function detectDteAlerts(now = new Date()): Promise<void> {
  const stuck = await db.invoiceDte.findMany({
    where: { status: { in: ["DRAFT", "SIGNING", "TRANSMITTING"] }, createdAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
    select: { id: true, kind: true, lastErrorCode: true, order: { select: { orderNumber: true } } }, take: BATCH,
  });
  for (const row of stuck) {
    await queueDteAlert(db, { id: `stuck:${row.id}`, code: "DTE_STUCK", orderNumber: row.order.orderNumber, detail: `${row.kind}: ${row.lastErrorCode ?? "sin respuesta"}` });
  }

  // Evento: 24 horas desde que cesa la causa. Lote: 72 horas desde el sello del evento.
  const batches = await db.dteContingencyBatch.findMany({
    where: { status: { in: ["EVENT_PENDING", "LOT_PENDING", "LOT_RECEIVED"] } },
    select: { id: true, status: true, createdAt: true, eventSealedAt: true, lastMessage: true },
  });
  for (const batch of batches) {
    const waitingEvent = batch.status === "EVENT_PENDING";
    const since = waitingEvent ? batch.createdAt : batch.eventSealedAt;
    if (!since || now.getTime() - since.getTime() < (waitingEvent ? EVENT_DEADLINE_WARNING_MS : LOT_DEADLINE_WARNING_MS)) continue;
    await queueDteAlert(db, {
      id: `overdue:${batch.id}:${waitingEvent ? "event" : "lot"}`, code: "CONTINGENCY_OVERDUE",
      detail: waitingEvent ? "El evento lleva más de 12 horas sin sello (plazo: 24 horas)." : "El lote lleva más de 48 horas sin resolverse (plazo: 72 horas).",
    });
  }

  const profile = await db.fiscalProfile.findUnique({ where: { id: "default" }, select: { certificateExpiresAt: true, apiPasswordChangedAt: true } });
  if (profile?.certificateExpiresAt) {
    await expiryAlert(profile.certificateExpiresAt, now, [30, 7], "certificate", "CERTIFICATE_EXPIRING", "El certificado ya venció: no se puede firmar.");
  }
  if (profile?.apiPasswordChangedAt) {
    const expiresAt = new Date(profile.apiPasswordChangedAt.getTime() + API_PASSWORD_DAYS * DAY_MS);
    await expiryAlert(expiresAt, now, [14, 3], "api-password", "API_PASSWORD_EXPIRING", "La contraseña de la API ya venció: cámbiela en Hacienda y en el perfil fiscal.");
  }
}

/** Un aviso por umbral (por ejemplo 30 y 7 dias antes) y otro al vencer. */
async function expiryAlert(expiresAt: Date, now: Date, thresholds: number[], key: string, code: DteAlertCode, expired: string) {
  const days = Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS);
  const threshold = days <= 0 ? 0 : [...thresholds].sort((a, b) => a - b).find((limit) => days <= limit);
  if (threshold === undefined) return;
  await queueDteAlert(db, {
    id: `${key}:${expiresAt.toISOString().slice(0, 10)}:${threshold}`, code,
    detail: days <= 0 ? expired : `Vence en ${days} día${days === 1 ? "" : "s"}.`,
  });
}

type Channel = { field: "emailSentAt" | "telegramSentAt"; send(text: string, ids: string[]): Promise<void> };

function channels(): Channel[] {
  const list: Channel[] = [];
  const to = process.env.OPS_ALERT_EMAIL?.trim();
  if (to && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    list.push({
      field: "emailSentAt",
      async send(text, ids) {
        await getEmailProvider().sendEmail({
          to, from: getTransactionalEmailFrom(), subject: "Facturación electrónica: requiere atención", text,
          signal: AbortSignal.timeout(5000), idempotencyKey: createHash("sha256").update(ids.join(":")).digest("hex"),
          html: `<pre>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</pre>`,
        });
      },
    });
  }
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (token && chatId) {
    list.push({
      field: "telegramSentAt",
      async send(text) {
        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST", signal: AbortSignal.timeout(5000), headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
        });
        const data = await response.json() as { ok?: unknown };
        if (!response.ok || data.ok !== true) throw dteError("PROVIDER_UNAVAILABLE");
      },
    });
  }
  return list;
}

function orderUrl(orderNumber: string): string | null {
  try { return new URL(`/admin/orders/${encodeURIComponent(orderNumber)}`, process.env.NEXT_PUBLIC_SITE_URL || "").toString(); } catch { return null; }
}

/** Envia los avisos pendientes, un mensaje por canal. Un canal sin configurar se omite. */
export async function flushDteAlerts(now = new Date()): Promise<void> {
  for (const channel of channels()) {
    const pending = await db.dteAlert.findMany({
      where: { [channel.field]: null, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      orderBy: { createdAt: "asc" }, take: BATCH,
    });
    if (!pending.length) continue;
    const ids = pending.map((row) => row.id).sort();
    // Dos pasadas simultaneas no envian lo mismo: solo sigue la que toma todas las filas.
    const claimed = await db.dteAlert.updateMany({
      where: { id: { in: ids }, [channel.field]: null, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedUntil: new Date(now.getTime() + LEASE_MS) },
    });
    if (claimed.count !== ids.length) continue;
    const lines = pending.map((row) => {
      const url = row.orderNumber ? orderUrl(row.orderNumber) : null;
      return [`${DTE_ALERT_LABELS[row.code as DteAlertCode] ?? row.code}${row.orderNumber ? ` (${row.orderNumber})` : ""}`, row.detail, url].filter(Boolean).join("\n");
    });
    try {
      await channel.send(`Facturación electrónica: requiere atención (${pending.length})\n\n${lines.join("\n\n")}`, ids);
      await db.dteAlert.updateMany({ where: { id: { in: ids } }, data: { [channel.field]: new Date(), lockedUntil: null } });
    } catch {
      await db.dteAlert.updateMany({ where: { id: { in: ids } }, data: { lockedUntil: null } });
      await logError({ context: "dte_reconcile", outcome: "failed" }, dteError("PROVIDER_UNAVAILABLE"));
    }
  }
}
