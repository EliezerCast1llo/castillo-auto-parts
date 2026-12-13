"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { writeAdminAuditLog } from "@/lib/admin-audit";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { DteAdminError, parseDteView, reissueRejectedSale, retryDte } from "@/lib/dte/admin";
import { runDteMaintenance } from "@/lib/dte/maintenance";
import { logError } from "@/lib/logger";

const PATH = "/admin/dte";

function back(formData: FormData, estado: string): never {
  const vista = parseDteView(String(formData.get("vista") ?? ""));
  redirect(`${PATH}?vista=${vista}&estado=${estado}`);
}

async function audit(action: string, invoiceId: string, metadata: Record<string, string | null>) {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  const invoice = await db.invoiceDte.findUnique({ where: { id: invoiceId }, select: { controlNumber: true, order: { select: { orderNumber: true } } } });
  await db.$transaction((tx) => writeAdminAuditLog(tx, {
    action, adminUserEmail: adminUser.email, adminUserId: adminUser.id, entityId: invoiceId,
    entityLabel: invoice ? `${invoice.order.orderNumber} · ${invoice.controlNumber ?? "sin número"}` : invoiceId,
    entityType: "InvoiceDte", metadata,
  }));
}

function outcomeOf(error: unknown): string {
  if (error instanceof DteAdminError) return error.code;
  logError({ context: "admin-action" }, error);
  return "error";
}

export async function retryDteAction(formData: FormData) {
  await requireAdminRole("ADMIN", "ACCOUNTING");
  const invoiceId = String(formData.get("invoiceId") ?? "");
  let estado: string;
  try {
    const status = await retryDte(invoiceId);
    await audit("dte.retried", invoiceId, { status });
    estado = `retried_${status}`;
  } catch (error) {
    estado = outcomeOf(error);
  }
  revalidatePath(PATH);
  back(formData, estado);
}

export async function reissueDteAction(formData: FormData) {
  await requireAdminRole("ADMIN", "ACCOUNTING");
  const invoiceId = String(formData.get("invoiceId") ?? "");
  let estado: string;
  try {
    const outcome = await reissueRejectedSale(invoiceId);
    await audit(outcome.kind === "recovered" ? "dte.recovered" : "dte.reissued", invoiceId, {
      newInvoiceId: outcome.invoiceId, status: outcome.kind === "reissued" ? outcome.status : "ISSUED",
    });
    estado = outcome.kind === "recovered" ? "recovered" : `reissued_${outcome.status ?? "PENDING"}`;
  } catch (error) {
    estado = outcomeOf(error);
  }
  revalidatePath(PATH);
  back(formData, estado);
}

/** Corre ya el barrido del cron: contingencia, reconciliacion, entregas y avisos. */
export async function runDteSweepAction(formData: FormData) {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  await runDteMaintenance();
  await db.$transaction((tx) => writeAdminAuditLog(tx, {
    action: "dte.sweep", adminUserEmail: adminUser.email, adminUserId: adminUser.id, entityId: "dte", entityLabel: "Barrido DTE", entityType: "InvoiceDte",
  }));
  revalidatePath(PATH);
  back(formData, "swept");
}
