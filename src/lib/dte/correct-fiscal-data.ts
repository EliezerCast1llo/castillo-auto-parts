import "server-only";
import type { Prisma, UserRole } from "@prisma/client";
import { writeAdminAuditLog } from "../admin-audit";
import { db } from "../db";
import { dteMode } from "./config";
import { PAID_ORDER_STATUSES } from "./emit";
import {
  fiscalCorrectionGate,
  storedDocumentType,
  validateFiscalCorrection,
  type CorrectedFiscalFields,
  type FiscalCorrectionBlock,
  type FiscalCorrectionInput,
  type FiscalFieldErrors,
} from "./fiscal-correction";

/**
 * Guarda los datos fiscales del receptor. La comprobación del estado va en la
 * misma transacción que el cambio: si la venta se selló mientras el formulario
 * estaba abierto, no se escribe nada.
 *
 * No toca líneas, precios ni `requestedDocumentType`.
 */

const FISCAL_ROLES = new Set<UserRole>(["ADMIN", "ACCOUNTING"]);

const TRACKED = [
  "receiverName",
  "receiverDocumentType",
  "receiverDocument",
  "receiverNrc",
  "activityCode",
  "activityDescription",
  "departamento",
  "municipio",
  "distrito",
  "addressLine",
  "phone",
  "email",
] as const satisfies ReadonlyArray<keyof CorrectedFiscalFields>;

export class FiscalCorrectionError extends Error {
  constructor(readonly code: FiscalCorrectionBlock | "forbidden" | "not_found") {
    super(code);
    this.name = "FiscalCorrectionError";
  }
}

export type CorrectFiscalResult =
  | { ok: true; kind: "rejected" | "pending" }
  | { ok: false; fieldErrors: FiscalFieldErrors };

function changesOf(before: Partial<CorrectedFiscalFields> | null, after: CorrectedFiscalFields) {
  const changes: Record<string, { before: string | null; after: string | null }> = {};
  for (const key of TRACKED) {
    const previous = before?.[key] ?? null;
    const next = after[key];
    if (previous !== next) changes[key] = { before: previous, after: next };
  }
  return changes;
}

export async function correctOrderFiscalData(input: {
  orderNumber: string;
  actor: { id: string; email: string; role: UserRole };
  fields: FiscalCorrectionInput;
}): Promise<CorrectFiscalResult> {
  if (!FISCAL_ROLES.has(input.actor.role)) throw new FiscalCorrectionError("forbidden");

  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Order" WHERE "orderNumber" = ${input.orderNumber} FOR UPDATE`;
    if (locked.length === 0) throw new FiscalCorrectionError("not_found");

    const order = await tx.order.findUnique({
      where: { orderNumber: input.orderNumber },
      include: {
        payment: { select: { status: true } },
        fiscalData: true,
        invoices: {
          where: { kind: "SALE", supersededAt: null },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true, status: true, supersededAt: true },
        },
      },
    });
    if (!order) throw new FiscalCorrectionError("not_found");

    const orderPaid = (PAID_ORDER_STATUSES as readonly string[]).includes(order.status) && order.payment?.status === "PAID";
    const gate = fiscalCorrectionGate({ mode: dteMode(), orderPaid, liveSale: order.invoices[0] ?? null });
    if (!gate.ok) throw new FiscalCorrectionError(gate.code);

    const documentType = storedDocumentType(order.fiscalData?.requestedDocumentType);
    if (!documentType) throw new FiscalCorrectionError("not_correctable");
    const parsed = validateFiscalCorrection(documentType, input.fields);
    if (!parsed.ok) return parsed;

    const data = parsed.data;
    await tx.orderFiscalData.upsert({
      where: { orderId: order.id },
      create: { orderId: order.id, requestedDocumentType: documentType, ...data },
      update: data,
    });
    await writeAdminAuditLog(tx, {
      action: "dte.fiscal_data_updated",
      adminUserEmail: input.actor.email,
      adminUserId: input.actor.id,
      entityId: order.id,
      entityLabel: order.orderNumber,
      entityType: "OrderFiscalData",
      metadata: {
        orderNumber: order.orderNumber,
        rejectedInvoiceId: gate.rejectedInvoiceId,
        changes: changesOf(order.fiscalData, data),
      } satisfies Prisma.InputJsonObject,
    });
    return { ok: true, kind: gate.kind };
  });
}
