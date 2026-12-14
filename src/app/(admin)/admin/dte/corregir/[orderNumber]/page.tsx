import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminNav } from "@/components/admin/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { dteMode } from "@/lib/dte/config";
import { PAID_ORDER_STATUSES } from "@/lib/dte/emit";
import { fiscalCorrectionDeniedMessage, fiscalCorrectionGate, storedDocumentType } from "@/lib/dte/fiscal-correction";
import { DTE_TYPE_LABELS } from "@/lib/dte/labels";
import { defaultLocale } from "@/lib/i18n/config";
import { FiscalCorrectionForm, type FiscalFormValues } from "./form";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ orderNumber: string }> };

export default async function CorrectFiscalDataPage({ params }: Props) {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  const { orderNumber } = await params;
  const order = await db.order.findUnique({
    where: { orderNumber },
    include: {
      payment: { select: { status: true } },
      fiscalData: true,
      invoices: {
        where: { kind: "SALE", supersededAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, status: true, supersededAt: true, errorMessage: true },
      },
    },
  });
  if (!order) notFound();

  const documentType = storedDocumentType(order.fiscalData?.requestedDocumentType);
  const orderPaid = (PAID_ORDER_STATUSES as readonly string[]).includes(order.status) && order.payment?.status === "PAID";
  const gate = fiscalCorrectionGate({ mode: dteMode(), orderPaid, liveSale: order.invoices[0] ?? null });
  const blocked = !documentType ? "not_correctable" as const : gate.ok ? null : gate.code;
  const fiscal = order.fiscalData;
  const initial: FiscalFormValues = {
    receiverName: fiscal?.receiverName ?? "",
    receiverDocumentType: documentType === "03" ? "" : fiscal?.receiverDocumentType ?? "",
    receiverDocument: fiscal?.receiverDocument ?? "",
    receiverNrc: fiscal?.receiverNrc ?? "",
    activityCode: fiscal?.activityCode ?? "",
    distrito: fiscal?.departamento && fiscal.municipio && fiscal.distrito ? `${fiscal.departamento}-${fiscal.municipio}-${fiscal.distrito}` : "",
    addressLine: fiscal?.addressLine ?? "",
    phone: fiscal?.phone ?? "",
    email: fiscal?.email ?? "",
  };
  const rejectionMessage = gate.ok && gate.kind === "rejected" && order.invoices[0]?.errorMessage ? order.invoices[0].errorMessage : null;

  return (
    <main className="min-h-screen bg-background text-foreground">
      <SiteHeader locale={defaultLocale} />
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <section className="rounded-md border border-border bg-card p-5">
          <p className="text-sm font-semibold text-success">Admin protegido</p>
          <div className="mt-1 flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h1 className="text-2xl font-bold text-primary">Corregir datos fiscales</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                Orden {order.orderNumber}
                {documentType ? ` · ${DTE_TYPE_LABELS[documentType]}` : ""}. El tipo de documento no cambia, y tampoco las líneas ni los montos.
              </p>
            </div>
            <AdminNav active="dte" user={adminUser} />
          </div>
        </section>

        <p className="mt-5 text-sm">
          <Link className="font-semibold text-primary" href="/admin/dte">Volver a facturación</Link>
        </p>

        {blocked || !documentType ? (
          <p className="mt-5 max-w-3xl rounded-md border border-danger p-4 text-sm font-semibold text-danger" role="alert">
            {fiscalCorrectionDeniedMessage(blocked ?? "not_correctable")}
          </p>
        ) : (
          <FiscalCorrectionForm
            documentType={documentType}
            initial={initial}
            orderContact={{ name: order.customerName, phone: order.customerPhone, email: order.customerEmail }}
            orderNumber={order.orderNumber}
            rejectionMessage={rejectionMessage}
          />
        )}
      </div>
    </main>
  );
}
