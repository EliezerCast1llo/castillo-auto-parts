"use server";

import { assertAdminWriteEnabled } from "@/lib/demo-guards";
import { sendRefundNotification } from "@/lib/email/refund";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  AdminOrderStatusError,
  parseAdminFiscalAction,
  parseAdminOrderStatus,
  updateOrderStatusForAdmin,
} from "@/lib/admin-orders";
import { requireAdminRole } from "@/lib/admin-auth";
import { formString } from "@/lib/form-utils";
import { logInfo, observeOperation } from "@/lib/logger";
import { db } from "@/lib/db";

export async function updateAdminOrderStatus(formData: FormData) {
  const orderNumber = formString(formData, "orderNumber");
  const status = parseAdminOrderStatus(formString(formData, "status"));

  const adminUser = await requireAdminRole("ADMIN", "SALES", "WAREHOUSE", "SUPPORT", "ACCOUNTING");
  assertAdminWriteEnabled();
  // Solo administracion y contabilidad deciden sobre un documento fiscal. Para los demas
  // roles la orden cambia y la decision queda pendiente.
  const decidesFiscal = adminUser.role === "ADMIN" || adminUser.role === "ACCOUNTING";
  const fiscalAction = decidesFiscal ? parseAdminFiscalAction(formString(formData, "fiscalAction")) : "DEFER";
  const fiscalReason = decidesFiscal ? formString(formData, "fiscalReason") : null;

  if (!orderNumber || !status) {
    redirect(`/admin/orders/${orderNumber || ""}?estado=invalid`);
  }

  try {
    await observeOperation("reconciliation", async () => {
      const result = await db.$transaction((tx) => updateOrderStatusForAdmin(tx, { orderNumber, status, fiscalAction, fiscalReason }));
      if (result?.nextStatus === "REFUNDED" && result.previousStatus !== "REFUNDED") {
        await sendRefundNotification(orderNumber);
      }
      await logInfo({ context: "reconciliation", outcome: "completed" });
      if (result?.fiscalInvoiceId) {
        // Despues del commit y sin lanzar: si Hacienda no responde, el cron lo retoma.
        const { resumeDte } = await import("@/lib/dte/emit");
        await resumeDte(result.fiscalInvoiceId);
      }
    }, undefined, { isExpectedError: (error) => error instanceof AdminOrderStatusError });
  } catch (error) {
    if (error instanceof AdminOrderStatusError) {
      redirect(`/admin/orders/${orderNumber}?estado=${error.code}`);
    }

    redirect(`/admin/orders/${orderNumber}?estado=db_unavailable`);
  }

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderNumber}`);
  redirect(`/admin/orders/${orderNumber}?estado=updated`);
}


export async function retryBoxfulShipment(formData: FormData) {
  await requireAdminRole("ADMIN", "WAREHOUSE");
  assertAdminWriteEnabled();
  const orderNumber = formString(formData, "orderNumber");
  if (!/^CAP-[A-Z0-9-]+$/.test(orderNumber)) redirect("/admin/orders");
  const { ensureBoxfulShipment } = await import("@/lib/boxful/shipments");
  await ensureBoxfulShipment(orderNumber);
  revalidatePath(`/admin/orders/${orderNumber}`);
  redirect(`/admin/orders/${orderNumber}`);
}
