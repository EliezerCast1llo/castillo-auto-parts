"use server";

import { assertAdminWriteEnabled } from "@/lib/demo-guards";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { writeAdminAuditLog } from "@/lib/admin-audit";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { DteAdminError, parseDteView, reissueRejectedSale, retryDte } from "@/lib/dte/admin";
import { correctOrderFiscalData, FiscalCorrectionError } from "@/lib/dte/correct-fiscal-data";
import { fiscalCorrectionDeniedMessage } from "@/lib/dte/fiscal-correction";
import { runDteMaintenance } from "@/lib/dte/maintenance";
import { logError } from "@/lib/logger";

const PATH = "/admin/dte";

function back(formData: FormData, estado: string): never {
  const vista = parseDteView(String(formData.get("vista") ?? ""));
  redirect(`${PATH}?vista=${vista}&estado=${estado}`);
}

async function audit(action: string, invoiceId: string, metadata: Record<string, string | null>) {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  assertAdminWriteEnabled();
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
  assertAdminWriteEnabled();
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
  assertAdminWriteEnabled();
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

export async function correctFiscalDataAction(
  _previous: { fieldErrors: Partial<Record<string, string>>; formError?: string } | null,
  formData: FormData,
): Promise<{ fieldErrors: Partial<Record<string, string>>; formError?: string }> {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  assertAdminWriteEnabled();
  const orderNumber = String(formData.get("orderNumber") ?? "");
  const fields = {
    receiverName: String(formData.get("receiverName") ?? ""),
    receiverDocumentType: String(formData.get("receiverDocumentType") ?? ""),
    receiverDocument: String(formData.get("receiverDocument") ?? ""),
    receiverNrc: String(formData.get("receiverNrc") ?? ""),
    activityCode: String(formData.get("activityCode") ?? ""),
    distrito: String(formData.get("distrito") ?? ""),
    addressLine: String(formData.get("addressLine") ?? ""),
    phone: String(formData.get("phone") ?? ""),
    email: String(formData.get("email") ?? ""),
  };
  let kind: "rejected" | "pending";
  try {
    const result = await correctOrderFiscalData({
      orderNumber,
      actor: { id: adminUser.id, email: adminUser.email, role: adminUser.role },
      fields,
    });
    if (!result.ok) return { fieldErrors: result.fieldErrors };
    kind = result.kind;
  } catch (error) {
    if (error instanceof FiscalCorrectionError) return { fieldErrors: {}, formError: fiscalCorrectionDeniedMessage(error.code) };
    logError({ context: "admin-action" }, error);
    return { fieldErrors: {}, formError: "No se pudo guardar. Quedó registrado en los logs." };
  }
  revalidatePath(PATH);
  redirect(`${PATH}?estado=fiscal_saved_${kind}`);
}

/** Corre ya el barrido del cron: contingencia, reconciliacion, entregas y avisos. */
export async function runDteSweepAction(formData: FormData) {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  assertAdminWriteEnabled();
  await runDteMaintenance();
  await db.$transaction((tx) => writeAdminAuditLog(tx, {
    action: "dte.sweep", adminUserEmail: adminUser.email, adminUserId: adminUser.id, entityId: "dte", entityLabel: "Barrido DTE", entityType: "InvoiceDte",
  }));
  revalidatePath(PATH);
  back(formData, "swept");
}
