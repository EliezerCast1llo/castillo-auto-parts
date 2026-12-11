import type { OrderStatus } from "@prisma/client";
import { ArrowLeft, CreditCard, MapPin, PackageCheck, Truck } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminNav } from "@/components/admin/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { dteMode } from "@/lib/dte/config";
import { orderFiscalState, type FiscalReversalAction } from "@/lib/dte/reversal";
import { formatCurrency } from "@/lib/money";
import {
  formatDateTime,
  formatOrderStatus,
  formatPaymentProvider,
  formatPaymentStatus,
  formatShipmentMethod,
  formatShipmentStatus,
  getOrderStatusClassName,
} from "@/lib/order-formatters";
import { firstValue } from "@/lib/url-utils";
import { retryBoxfulShipment, updateAdminOrderStatus } from "./actions";
import { defaultLocale } from "@/lib/i18n/config";

export const dynamic = "force-dynamic";

type AdminOrderDetailPageProps = {
  params: Promise<{
    orderNumber: string;
  }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

const orderStatusOptions: OrderStatus[] = [
  "PAID_PENDING_SHIPMENT",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "REFUNDED",
];

export async function generateMetadata({ params }: AdminOrderDetailPageProps) {
  const { orderNumber } = await params;

  return {
    title: `Admin ${orderNumber} | Castillo Auto Parts`,
  };
}

export default async function AdminOrderDetailPage({
  params,
  searchParams,
}: AdminOrderDetailPageProps) {
  const { orderNumber } = await params;
  const adminUser = await requireAdminRole("ADMIN", "SALES", "WAREHOUSE", "SUPPORT", "ACCOUNTING");

  const query = searchParams ? await searchParams : {};
  const statusMessage = getStatusMessage(firstValue(query.estado));
  const order = await db.order.findUnique({
    include: {
      address: true,
      items: true,
      payment: {
        include: {
          events: {
            orderBy: {
              receivedAt: "desc",
            },
            take: 5,
          },
        },
      },
      invoices: {
        orderBy: { createdAt: "asc" },
        select: { id: true, kind: true, status: true, documentType: true, controlNumber: true, generationCode: true, receptionSeal: true, errorMessage: true, deliveredAt: true },
      },
      shipment: true,
    },
    where: {
      orderNumber,
    },
  });

  if (!order) {
    notFound();
  }

  // Que hacer con el documento fiscal al cancelar o reembolsar lo deciden administracion y contabilidad.
  const fiscal = dteMode() === "manual" ? ({ kind: "none" } as const) : await orderFiscalState(db, order.id);
  const decidesFiscal = adminUser.role === "ADMIN" || adminUser.role === "ACCOUNTING";

  return (
    <main className="min-h-screen bg-background text-foreground">
      <SiteHeader locale={defaultLocale} />

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <Link href="/admin/orders" className="inline-flex items-center gap-2 text-sm font-semibold text-primary">
          <ArrowLeft className="h-4 w-4" />
          Volver a órdenes
        </Link>

        <section className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            <div className="rounded-md border border-border bg-card p-5">
              <p className="text-sm font-semibold text-success">Orden admin</p>
              <div className="mt-1 flex flex-col justify-between gap-3 md:flex-row md:items-start">
                <div>
                  <h1 className="text-2xl font-bold text-primary">{order.orderNumber}</h1>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    Creada el {formatDateTime(order.createdAt)}.
                  </p>
                </div>
                <div className="flex flex-col gap-3 sm:items-end">
                  <StatusBadge status={order.status} />
                  <AdminNav active="orders" user={adminUser} />
                </div>
              </div>
            </div>

            {statusMessage ? <AdminNotice message={statusMessage} /> : null}

            <section className="rounded-md border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <PackageCheck className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold text-primary">Productos</h2>
              </div>
              <div className="mt-4 space-y-3">
                {order.items.map((item) => (
                  <div
                    className="grid gap-3 rounded-md bg-background p-3 text-sm md:grid-cols-[1fr_120px_120px]"
                    key={item.id}
                  >
                    <div>
                      <p className="font-bold">{item.productNameSnapshot}</p>
                      <p className="mt-1 text-muted-foreground">
                        {item.brandSnapshot} · {item.skuSnapshot}
                      </p>
                    </div>
                    <InfoBlock label="Cantidad" value={`${item.quantity}`} />
                    <InfoBlock label="Total línea" value={formatCurrency(item.lineTotalCents)} />
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-md border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <Truck className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold text-primary">Entrega</h2>
              </div>
              <div className="mt-4 grid gap-3 text-sm md:grid-cols-2">
                <InfoBlock label="Método" value={formatShipmentMethod(order.shipment?.method)} />
                <InfoBlock label="Estado envío" value={formatShipmentStatus(order.shipment?.status)} />
                {order.shipment?.provider === "boxful" ? <div className="space-y-2 rounded border p-3">
                  <p>Guía: {order.shipment.shipmentNumber || "Pendiente"}</p>
                  <p>{order.shipment.creationState === "UNKNOWN" ? "Respuesta incierta. Solo se consultará la guía existente; no se creará otra automáticamente." : order.shipment.creationState === "FAILED" ? "Pagado, envío pendiente. Corrige el rechazo antes de reintentar." : order.shipment.creationState === "CREATED" ? "Guía creada" : "Envío pendiente"}</p>
                  {order.shipment.trackingUrl ? <a className="underline" target="_blank" rel="noreferrer" href={order.shipment.trackingUrl}>Rastrear envío</a> : null}
                  {order.shipment.labelUrl ? <a className="ml-3 underline" target="_blank" rel="noreferrer" href={order.shipment.labelUrl}>Etiqueta PDF</a> : null}
                  {order.payment?.status === "PAID" && order.shipment.creationState !== "CREATED" && ["ADMIN", "WAREHOUSE"].includes(adminUser.role) ? <form action={retryBoxfulShipment}><input type="hidden" name="orderNumber" value={order.orderNumber} /><button className="rounded border p-3">Revisar y reintentar envío</button></form> : null}
                  {["ADMIN", "ACCOUNTING"].includes(adminUser.role) ? <Link className="block underline" href="/admin/boxful">Saldo estimado y distritos de Boxful</Link> : null}
                </div> : null}
                <InfoBlock label="Paquetería" value={order.shipment?.courierName ?? "Pendiente"} />
                <InfoBlock label="Cobro de envío" value={formatCurrency(order.shipment?.chargedCents ?? order.shippingCents)} />
                <InfoBlock label="Costo de paquetería" value={order.shipment?.quotedCents == null ? "Pendiente" : formatCurrency(order.shipment.quotedCents)} />
                <InfoBlock label="Fecha estimada" value={order.shipment?.estimatedDeliveryAt ? order.shipment.estimatedDeliveryAt.toLocaleDateString("es-SV", { timeZone: "America/El_Salvador" }) : "Pendiente"} />
                {order.address?.landmark ? <InfoBlock label="Punto de referencia" value={order.address.landmark} /> : null}
                <InfoBlock label="Cliente" value={order.customerName} />
                {order.address ? (
                  <InfoBlock label="Dirección" value={order.address.formattedAddress} />
                ) : (
                  <InfoBlock label="Dirección" value="Retiro en bodega" />
                )}
                <InfoBlock label="Teléfono" value={order.customerPhone} />
              </div>
            </section>
          </div>

          <aside className="h-fit space-y-4">
            <section className="rounded-md border border-border bg-card p-5 shadow-ca-card">
              <h2 className="text-lg font-bold text-primary">Cambiar estado</h2>
              {order.status === "PAYMENT_PROCESSING" ? (
                <p className="mt-3 text-sm leading-6 text-muted-foreground">
                  El pago está en confirmación. Este estado solo puede cambiar mediante un evento
                  validado del proveedor de pago.
                </p>
              ) : (
                <form action={updateAdminOrderStatus} className="mt-4 space-y-3">
                  <input name="orderNumber" type="hidden" value={order.orderNumber} />
                  <label className="block text-sm font-semibold">
                    Estado de orden
                    <select
                      className="mt-2 h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
                      defaultValue={order.status}
                      name="status"
                    >
                      {orderStatusOptions.map((status) => (
                        <option key={status} value={status}>
                          {formatOrderStatus(status)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {fiscal.kind === "sealed" && decidesFiscal ? (
                    <fieldset className="space-y-3 rounded-md border border-border p-3">
                      <legend className="px-1 text-sm font-semibold">Documento fiscal</legend>
                      <p className="text-xs leading-5 text-muted-foreground">
                        Esta orden tiene un documento sellado por Hacienda. Si la cancelas o la
                        reembolsas, indica qué hacer con él.
                        {fiscal.invalidationWindow
                          ? fiscal.invalidationWindow.expired
                            ? " El plazo para invalidarlo ya venció."
                            : ` Se puede invalidar hasta el ${formatDateTime(fiscal.invalidationWindow.deadline, defaultLocale)}.`
                          : ""}
                      </p>
                      <label className="block text-sm font-semibold">
                        Acción fiscal
                        <select className="mt-2 h-11 w-full rounded-md border border-border bg-background px-3 text-sm" defaultValue="" name="fiscalAction">
                          <option value="">Elegir…</option>
                          {fiscal.actions.map((action) => (
                            <option key={action} value={action}>{fiscalActionLabels[action]}</option>
                          ))}
                          <option value="DEFER">Decidir después (queda pendiente de revisión)</option>
                        </select>
                      </label>
                      <label className="block text-sm font-semibold">
                        Motivo (opcional)
                        <input className="mt-2 h-11 w-full rounded-md border border-border bg-background px-3 text-sm" maxLength={200} name="fiscalReason" type="text" />
                      </label>
                    </fieldset>
                  ) : null}
                  {fiscal.kind === "in_flight" ? (
                    <p className="text-xs leading-5 text-muted-foreground">
                      El documento fiscal aún espera respuesta de Hacienda. Mientras tanto la orden
                      no se puede cancelar ni reembolsar.
                    </p>
                  ) : null}
                  <button className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-white">
                    Guardar estado
                  </button>
                </form>
              )}
            </section>

            {order.invoices.length > 0 ? (
              <section className="rounded-md border border-border bg-card p-5">
                <h2 className="text-lg font-bold text-primary">Documentos fiscales</h2>
                <ul className="mt-4 space-y-3 text-sm">
                  {order.invoices.map((invoice) => (
                    <li className="rounded-md bg-background p-3" key={invoice.id}>
                      <p className="font-semibold">{fiscalKindLabels[invoice.kind]} · {fiscalStatusLabels[invoice.status] ?? invoice.status}</p>
                      <p className="mt-1 break-all text-xs text-muted-foreground">{invoice.controlNumber ?? invoice.generationCode ?? "Sin número"}</p>
                      {invoice.receptionSeal ? <p className="mt-1 break-all text-xs text-muted-foreground">Sello: {invoice.receptionSeal}</p> : null}
                      {invoice.status === "REJECTED" && invoice.errorMessage ? <p className="mt-1 text-xs text-red-700">{invoice.errorMessage}</p> : null}
                      {invoice.receptionSeal && (invoice.kind === "SALE" || invoice.kind === "CREDIT_NOTE") ? (
                        <p className="mt-2 flex flex-wrap gap-3 text-xs">
                          <a className="font-semibold text-primary underline" href={`/api/dte/${invoice.id}/pdf`}>PDF</a>
                          <a className="font-semibold text-primary underline" href={`/api/dte/${invoice.id}/json`}>JSON</a>
                          <span className="text-muted-foreground">
                            {invoice.deliveredAt ? `Enviado al cliente el ${formatDateTime(invoice.deliveredAt, defaultLocale)}` : "Aún no enviado al cliente"}
                          </span>
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="rounded-md border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <CreditCard className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold text-primary">Pago</h2>
              </div>
              <div className="mt-4 space-y-3 text-sm">
                <InfoBlock label="Proveedor" value={formatPaymentProvider(order.payment?.provider)} />
                <InfoBlock label="Estado" value={formatPaymentStatus(order.payment?.status)} />
                <InfoBlock label="Referencia" value={order.payment?.externalPaymentId ?? "Pendiente"} />
              </div>
            </section>

            <section className="rounded-md border border-border bg-card p-5">
              <h2 className="text-lg font-bold text-primary">Resumen</h2>
              <dl className="mt-4 space-y-3 text-sm">
                <SummaryRow label="Productos" value={formatCurrency(order.subtotalCents)} />
                <SummaryRow label="Envío" value={formatCurrency(order.shippingCents)} />
                <SummaryRow label="Total" value={formatCurrency(order.totalCents)} strong />
              </dl>
            </section>

            <section className="rounded-md border border-border bg-card p-5">
              <div className="flex items-center gap-2">
                <MapPin className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-bold text-primary">Eventos de pago</h2>
              </div>
              <div className="mt-4 space-y-2">
                {order.payment?.events.length ? (
                  order.payment.events.map((event) => (
                    <div className="rounded-md bg-background p-3 text-sm" key={event.id}>
                      <p className="font-semibold">{event.eventType}</p>
                      <p className="mt-1 text-muted-foreground">
                        {formatDateTime(event.receivedAt)} · {event.isValid ? "Válido" : "No válido"}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-muted-foreground">Sin eventos registrados.</p>
                )}
              </div>
            </section>
          </aside>
        </section>
      </div>
    </main>
  );
}

function AdminNotice({ message }: { message: string }) {
  return (
    <div className="rounded-md bg-success/10 p-3 text-sm font-semibold text-success">
      {message}
    </div>
  );
}

function StatusBadge({ status }: { status: OrderStatus }) {
  const className = getOrderStatusClassName(status);

  return (
    <span className={`w-fit rounded-md px-2 py-1 text-xs font-bold ${className}`}>
      {formatOrderStatus(status)}
    </span>
  );
}

function InfoBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-background p-3">
      <p className="text-xs font-semibold uppercase text-muted-foreground">{label}</p>
      <p className="mt-1 font-semibold">{value}</p>
    </div>
  );
}

function SummaryRow({ label, strong, value }: { label: string; strong?: boolean; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={strong ? "text-xl font-bold text-primary" : "font-semibold"}>{value}</dd>
    </div>
  );
}

const fiscalActionLabels: Record<FiscalReversalAction, string> = {
  CREDIT_NOTE: "Emitir nota de crédito",
  INVALIDATION: "Invalidar el documento",
  RETURN_EVENT: "Registrar evento de retorno",
};

const fiscalKindLabels: Record<string, string> = {
  CREDIT_NOTE: "Nota de crédito",
  INVALIDATION: "Invalidación",
  RETURN_EVENT: "Evento de retorno",
  SALE: "Documento de venta",
};

const fiscalStatusLabels: Record<string, string> = {
  DRAFT: "En proceso",
  ISSUED: "Sellado",
  ISSUED_WITH_OBSERVATIONS: "Sellado con observaciones",
  REJECTED: "Rechazado por Hacienda",
  SIGNING: "En proceso",
  TRANSMITTING: "Esperando a Hacienda",
  VOIDED: "Invalidado",
  VOID_PENDING: "Invalidación en curso",
};

function getStatusMessage(status: string) {
  const messages: Record<string, string> = {
    db_unavailable: "No pudimos actualizar la orden. Revisa la conexión de base de datos.",
    invalid_transition: "No se puede realizar esa transición de estado desde este panel.",
    fiscal_action_invalid: "Esa acción fiscal no aplica a este documento o ya fue revertido.",
    fiscal_action_required: "La orden tiene un documento fiscal sellado. Elige qué hacer con él antes de cancelar o reembolsar.",
    fiscal_in_flight: "El documento fiscal aún espera respuesta de Hacienda. Intenta de nuevo en unos minutos.",
    fiscal_profile_incomplete: "Faltan datos del perfil fiscal para generar ese documento (por ejemplo, el responsable de los eventos).",
    not_found: "No encontramos esa orden.",
    updated: "Estado de orden actualizado.",
  };

  return messages[status] ?? "";
}
