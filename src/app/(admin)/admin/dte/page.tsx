import { FileWarning, ReceiptText } from "lucide-react";
import Link from "next/link";
import { AdminNav } from "@/components/admin/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { DTE_VIEWS, dteCounts, dteViewWhere, parseDteView, type DteView } from "@/lib/dte/admin";
import { DTE_ALERT_LABELS } from "@/lib/dte/alerts";
import { dteMode } from "@/lib/dte/config";
import { dteSweepCutoff, IN_FLIGHT, PAID_ORDER_STATUSES } from "@/lib/dte/emit";
import { DTE_ERROR_LABELS, DTE_KIND_LABELS, DTE_TYPE_LABELS, dteStatusLabel } from "@/lib/dte/labels";
import { defaultLocale } from "@/lib/i18n/config";
import { formatCurrency } from "@/lib/money";
import { formatDateTime } from "@/lib/order-formatters";
import { firstValue } from "@/lib/url-utils";
import { reissueDteAction, retryDteAction, runDteSweepAction } from "./actions";

export const dynamic = "force-dynamic";

type Props = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

const PAGE_SIZE = 50;

export default async function AdminDtePage({ searchParams }: Props) {
  const adminUser = await requireAdminRole("ADMIN", "ACCOUNTING");
  const params = searchParams ? await searchParams : {};
  const view = parseDteView(firstValue(params.vista));
  const message = statusMessage(firstValue(params.estado));
  const manual = dteMode() === "manual";

  const [invoices, counts, alerts, profile] = await Promise.all([
    db.invoiceDte.findMany({
      where: dteViewWhere(view),
      orderBy: { createdAt: "desc" },
      take: PAGE_SIZE,
      select: {
        id: true, kind: true, status: true, documentType: true, controlNumber: true, generationCode: true, receptionSeal: true,
        totalCents: true, errorMessage: true, lastErrorCode: true, attempts: true, createdAt: true, issuedAt: true,
        supersededAt: true, deliveredAt: true, order: { select: { orderNumber: true } },
      },
    }),
    dteCounts(),
    db.dteAlert.findMany({ orderBy: { createdAt: "desc" }, take: 8 }),
    db.fiscalProfile.findUnique({ where: { id: "default" }, select: { issueOrdersPaidFrom: true } }),
  ]);
  const pendingSince = dteSweepCutoff();
  const pendingOrders = manual || !profile?.issueOrdersPaidFrom ? [] : await db.order.findMany({
    where: {
      status: { in: [...PAID_ORDER_STATUSES] },
      payment: { status: "PAID" },
      paidAt: { gte: profile.issueOrdersPaidFrom, lt: pendingSince },
      invoices: { none: { kind: "SALE", supersededAt: null } },
    },
    orderBy: { paidAt: "desc" },
    take: PAGE_SIZE,
    select: { orderNumber: true, fiscalData: { select: { requestedDocumentType: true } } },
  });

  return (
    <main className="min-h-screen bg-background text-foreground">
      <SiteHeader locale={defaultLocale} />

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <section className="rounded-md border border-border bg-card p-5">
          <p className="text-sm font-semibold text-success">Admin protegido</p>
          <div className="mt-1 flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h1 className="text-2xl font-bold text-primary">Facturación electrónica</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                Documentos enviados a Hacienda: rechazos por reemitir, contingencia y documentos que no han podido salir.
              </p>
            </div>
            <AdminNav active="dte" user={adminUser} />
          </div>
        </section>

        {manual ? (
          <p className="mt-5 rounded-md border border-border bg-card p-4 text-sm">
            La emisión directa está apagada (<code>DTE_MODE=manual</code>): no se reintenta ni reemite desde aquí.
          </p>
        ) : null}
        {message ? (
          <p className={`mt-5 rounded-md border p-4 text-sm font-semibold ${message.tone === "error" ? "border-danger text-danger" : "border-border bg-card"}`} role="status">
            {message.text}
          </p>
        ) : null}

        <section className="mt-5 grid gap-3 md:grid-cols-3">
          <Metric label="Rechazados sin reemitir" value={counts.rejected} />
          <Metric label="En contingencia" value={counts.contingency} />
          <Metric label="En proceso" value={counts.in_flight} />
        </section>

        <section className="mt-5 grid gap-5 lg:grid-cols-[1fr_320px]">
          <div>
          {pendingOrders.length > 0 ? (
            <div className="mb-5 rounded-md border border-border bg-card p-5">
              <h2 className="text-lg font-bold text-primary">Órdenes pagadas sin documento</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Pasó el barrido de cinco minutos y la venta sigue sin documento. Completa los datos fiscales y el siguiente intento la emite.
              </p>
              <ul className="mt-3 divide-y divide-border text-sm">
                {pendingOrders.map((order) => (
                  <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={order.orderNumber}>
                    <span>
                      <span className="font-bold">{order.orderNumber}</span>
                      {order.fiscalData?.requestedDocumentType === "03" ? " · CCF incompleto" : ""}
                    </span>
                    <Link className="inline-flex h-9 items-center rounded-md border border-border px-3 font-semibold" href={`/admin/dte/corregir/${order.orderNumber}`}>
                      Corregir datos fiscales
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="rounded-md border border-border bg-card shadow-ca-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-5">
              <div className="flex items-center gap-2">
                <ReceiptText className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold text-primary">{DTE_VIEWS[view]}</h2>
              </div>
              <nav aria-label="Vistas" className="flex flex-wrap gap-2 text-sm">
                {(Object.keys(DTE_VIEWS) as DteView[]).map((key) => (
                  <Link
                    aria-current={key === view ? "page" : undefined}
                    className={`rounded-md px-3 py-1.5 font-semibold ${key === view ? "bg-primary text-white" : "border border-border"}`}
                    href={`/admin/dte?vista=${key}`}
                    key={key}
                  >
                    {DTE_VIEWS[key]}
                  </Link>
                ))}
              </nav>
            </div>

            {invoices.length > 0 ? (
              <ul className="divide-y divide-border">
                {invoices.map((invoice) => {
                  const retryable = !manual && IN_FLIGHT.includes(invoice.status);
                  const reissuable = !manual && invoice.kind === "SALE" && invoice.status === "REJECTED" && !invoice.supersededAt;
                  return (
                    <li className="grid gap-3 p-5 md:grid-cols-[1fr_auto]" key={invoice.id}>
                      <div className="min-w-0 text-sm">
                        <p className="flex flex-wrap items-center gap-2">
                          <Link className="font-bold text-primary" href={`/admin/orders/${invoice.order.orderNumber}`}>{invoice.order.orderNumber}</Link>
                          <span className="font-semibold">
                            {invoice.documentType ? DTE_TYPE_LABELS[invoice.documentType] ?? invoice.documentType : DTE_KIND_LABELS[invoice.kind]}
                          </span>
                          <span className="rounded-md border border-border px-2 py-0.5 text-xs font-semibold">{dteStatusLabel(invoice)}</span>
                        </p>
                        <p className="mt-1 break-all text-xs text-muted-foreground">{invoice.controlNumber ?? invoice.generationCode ?? "Sin número"}</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Creado {formatDateTime(invoice.createdAt, defaultLocale)}
                          {invoice.totalCents !== null ? ` · ${formatCurrency(invoice.totalCents)}` : ""}
                          {invoice.attempts > 1 ? ` · ${invoice.attempts} intentos` : ""}
                          {invoice.receptionSeal ? (invoice.deliveredAt ? " · enviado al cliente" : " · sin enviar al cliente") : ""}
                        </p>
                        {invoice.status === "REJECTED" && invoice.errorMessage ? <p className="mt-1 text-xs text-danger">{invoice.errorMessage}</p> : null}
                        {invoice.status !== "REJECTED" && invoice.lastErrorCode ? (
                          <p className="mt-1 text-xs text-danger">{DTE_ERROR_LABELS[invoice.lastErrorCode] ?? invoice.lastErrorCode}</p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-start gap-2 md:justify-end">
                        {invoice.receptionSeal && (invoice.kind === "SALE" || invoice.kind === "CREDIT_NOTE") ? (
                          <>
                            <a className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-semibold" href={`/api/dte/${invoice.id}/pdf`}>PDF</a>
                            <a className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-semibold" href={`/api/dte/${invoice.id}/json`}>JSON</a>
                          </>
                        ) : null}
                        {retryable ? (
                          <form action={retryDteAction}>
                            <input name="invoiceId" type="hidden" value={invoice.id} />
                            <input name="vista" type="hidden" value={view} />
                            <button className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-semibold text-white">Reintentar</button>
                          </form>
                        ) : null}
                        {reissuable ? (
                          <>
                            <Link className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-semibold" href={`/admin/dte/corregir/${invoice.order.orderNumber}`}>
                              Corregir datos fiscales
                            </Link>
                            <form action={reissueDteAction}>
                              <input name="invoiceId" type="hidden" value={invoice.id} />
                              <input name="vista" type="hidden" value={view} />
                              <button className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-semibold text-white">Reemitir</button>
                            </form>
                          </>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="p-8 text-center">
                <ReceiptText className="mx-auto h-10 w-10 text-primary" />
                <h3 className="mt-4 text-lg font-bold text-primary">Nada en esta vista</h3>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">
                  {view === "attention" ? "Todos los documentos salieron bien." : "No hay documentos en este estado."}
                </p>
              </div>
            )}
          </div>
          </div>

          <aside className="space-y-5">
            <div className="rounded-md border border-border bg-card p-5 text-sm">
              <h2 className="text-lg font-bold text-primary">Cómo se resuelve</h2>
              <ul className="mt-3 space-y-2 leading-6 text-muted-foreground">
                <li><strong className="text-foreground">Rechazado:</strong> abre Corregir datos fiscales, guarda la corrección y luego reemite. Sale un documento nuevo, con otro número de control.</li>
                <li><strong className="text-foreground">Datos del emisor:</strong> si el rechazo es del perfil de la empresa, se corrige en Ajustes, perfil fiscal. Eso solo lo hace un administrador.</li>
                <li><strong className="text-foreground">En proceso con error:</strong> el cron lo reintenta cada cinco minutos; Reintentar lo hace ya.</li>
                <li><strong className="text-foreground">Contingencia:</strong> el cron avisa a Hacienda y envía el lote cuando vuelve a responder.</li>
              </ul>
              {!manual ? (
                <form action={runDteSweepAction} className="mt-4">
                  <input name="vista" type="hidden" value={view} />
                  <button className="inline-flex h-10 w-full items-center justify-center rounded-md border border-border px-3 font-semibold">Ejecutar el barrido ahora</button>
                </form>
              ) : null}
            </div>

            <div className="rounded-md border border-border bg-card p-5 text-sm">
              <div className="flex items-center gap-2">
                <FileWarning className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold text-primary">Últimos avisos</h2>
              </div>
              {alerts.length > 0 ? (
                <ul className="mt-3 space-y-3">
                  {alerts.map((alert) => (
                    <li key={alert.id}>
                      <p className="font-semibold">{DTE_ALERT_LABELS[alert.code as keyof typeof DTE_ALERT_LABELS] ?? alert.code}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(alert.createdAt, defaultLocale)}{alert.orderNumber ? ` · ${alert.orderNumber}` : ""}
                      </p>
                      {alert.detail ? <p className="mt-1 break-words text-xs text-muted-foreground">{alert.detail}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-muted-foreground">Sin avisos.</p>
              )}
            </div>
          </aside>
        </section>
      </div>
    </main>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-border bg-card p-4">
      <p className="text-sm font-semibold text-muted-foreground">{label}</p>
      <p className="mt-2 text-2xl font-bold text-primary">{value}</p>
    </div>
  );
}

function statusMessage(estado: string | undefined): { text: string; tone: "ok" | "error" } | null {
  if (!estado) return null;
  if (estado.startsWith("retried_")) {
    const status = estado.slice("retried_".length);
    return { text: `Reintento hecho. Estado: ${dteStatusLabel({ status })}.`, tone: status === "REJECTED" ? "error" : "ok" };
  }
  if (estado.startsWith("reissued_")) {
    const status = estado.slice("reissued_".length);
    return {
      text: status === "PENDING" ? "Venta reemitida: el cron termina de emitirla." : `Venta reemitida con un documento nuevo. Estado: ${dteStatusLabel({ status })}.`,
      tone: status === "REJECTED" ? "error" : "ok",
    };
  }
  const messages: Record<string, { text: string; tone: "ok" | "error" }> = {
    recovered: { text: "Hacienda sí había sellado el documento: quedó emitido y no hizo falta reemitir.", tone: "ok" },
    swept: { text: "Barrido ejecutado.", tone: "ok" },
    not_found: { text: "No encontramos ese documento.", tone: "error" },
    not_retryable: { text: "Ese documento ya no está en proceso: no hay nada que reintentar.", tone: "error" },
    not_reissuable: { text: "Solo se reemite una venta rechazada que no se haya reemitido ya.", tone: "error" },
    late_seal_pending: { text: "Ese rechazo puede esconder un sello de un envío anterior. Espera media hora a que la reconciliación lo confirme y vuelve a intentarlo.", tone: "error" },
    fiscal_saved_rejected: { text: "Datos fiscales guardados. Pulsa Reemitir para generar un documento nuevo con estos datos.", tone: "ok" },
    fiscal_saved_pending: { text: "Datos fiscales guardados. El siguiente intento de emisión usará estos datos.", tone: "ok" },
    manual_mode: { text: "La emisión directa está apagada.", tone: "error" },
    unavailable: { text: "No pudimos consultar a Hacienda antes de reemitir. Inténtalo de nuevo en unos minutos.", tone: "error" },
    error: { text: "No se pudo completar la acción. Quedó registrado en los logs.", tone: "error" },
  };
  return messages[estado] ?? null;
}
