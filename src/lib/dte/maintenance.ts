import "server-only";
import { db } from "../db";
import { logError } from "../logger";
import { detectDteAlerts, flushDteAlerts } from "./alerts";
import { dteMode } from "./config";
import { deliverPendingDtes } from "./delivery";
import { drainContingency, markContingency, recoverLateSeals } from "./contingency";
import { IN_FLIGHT, LEASE_MS, PAID_ORDER_STATUSES, ensureOrderDte, resumeDte } from "./emit";
import { dteGateway } from "./gateway";

/** Un paso que falla no detiene a los demas. */
async function step(run: () => Promise<unknown>) {
  try { await run(); } catch (error) { await logError({ context: "dte_reconcile", outcome: "failed" }, error); }
}

/** Retoma documentos en vuelo cuyo intento caduco y ordenes pagadas que quedaron sin documento. */
async function resumeInFlight(limit: number) {
  const profile = await db.fiscalProfile.findUnique({ where: { id: "default" }, select: { issueOrdersPaidFrom: true } });
  const stale = new Date(Date.now() - LEASE_MS);
  const pending = await db.invoiceDte.findMany({
    where: { status: { in: IN_FLIGHT }, OR: [{ attemptedAt: null }, { attemptedAt: { lt: stale } }] },
    select: { id: true, kind: true, order: { select: { orderNumber: true } } }, orderBy: { attemptedAt: "asc" }, take: limit,
  });
  // Una reversion pendiente se termina aunque la emision de ventas este detenida.
  for (const row of pending) if (row.kind !== "SALE") await resumeDte(row.id);
  if (!profile?.issueOrdersPaidFrom) return;
  const missing = await db.order.findMany({
    where: {
      status: { in: [...PAID_ORDER_STATUSES] }, payment: { status: "PAID" }, paidAt: { gte: profile.issueOrdersPaidFrom, lt: stale },
      // Una venta reemplazada no cuenta: si la reemision no llego a crear la nueva, se crea aqui.
      invoices: { none: { kind: "SALE", supersededAt: null } },
    },
    select: { orderNumber: true }, orderBy: { paidAt: "asc" }, take: limit,
  });
  const sales = pending.filter((row) => row.kind === "SALE").map((row) => row.order.orderNumber);
  for (const orderNumber of new Set([...sales, ...missing.map((row) => row.orderNumber)])) {
    await ensureOrderDte(orderNumber);
  }
}

/**
 * Barrido del cron de cada cinco minutos. En orden:
 *
 * 1. Lo que Hacienda no recibio tras reintentar pasa a contingencia.
 * 2. Se retoma lo que quedo a medias (con consulta previa a cualquier reenvio).
 * 3. Contingencia: evento, lote y resultado, hasta donde Hacienda responda.
 * 4. Rechazos recientes que en realidad quedaron sellados.
 * 5. Entrega al receptor: PDF y JSON por correo, y aviso de invalidacion.
 * 6. Avisos a operaciones.
 *
 * El paso 1 va antes del 2 a proposito: asi un documento solo entra a contingencia despues de
 * que una pasada anterior lo reintento y volvio a quedar sin respuesta.
 */
export async function runDteMaintenance(limit = 5): Promise<void> {
  try {
    if (dteMode() === "manual") return;
    await step(() => markContingency());
    await step(() => resumeInFlight(limit));
    const profile = await db.fiscalProfile.findUnique({ where: { id: "default" } });
    if (profile?.encryptedCredentials) {
      const gateway = await dteGateway();
      await step(() => drainContingency(profile, gateway));
      await step(() => recoverLateSeals(profile, gateway));
    }
    await step(() => deliverPendingDtes(limit));
    await step(() => detectDteAlerts());
    await step(() => flushDteAlerts());
  } catch (error) {
    await logError({ context: "dte_reconcile", outcome: "failed" }, error);
  }
}
