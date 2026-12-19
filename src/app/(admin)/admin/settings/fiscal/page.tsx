import { AdminMutationForm } from "@/components/admin/demo-read-only";
import Link from "next/link";
import { AdminNav } from "@/components/admin/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { ACTIVIDADES_ECONOMICAS } from "@/lib/dte/catalogs/actividades-economicas";
import { DISTRITOS } from "@/lib/dte/catalogs/distritos";
import { dteMode } from "@/lib/dte/config";
import { fiscalProfileFormValues } from "@/lib/dte/fiscal-profile";
import { defaultLocale } from "@/lib/i18n/config";
import { firstValue } from "@/lib/url-utils";
import { updateFiscalProfile } from "./actions";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Admin perfil fiscal | Castillo Auto Parts",
};

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

const MODE_LABELS = {
  manual: "Manual: la tienda no emite documentos.",
  mh: "Directo a Hacienda.",
  mock: "Simulado: nada de lo emitido es un documento fiscal.",
} as const;

const FIELD_LABELS: Record<string, string> = {
  activityCode: "actividad económica",
  addressLine: "dirección",
  apiPassword: "contraseña de la API (13 a 25 caracteres)",
  certPassword: "contraseña del certificado",
  certificateExpiresAt: "vencimiento del certificado",
  distrito: "distrito",
  email: "correo",
  establishmentCode: "código de establecimiento",
  eventResponsibleDocType: "documento del responsable",
  eventResponsibleName: "responsable de los eventos (nombre, tipo y número de documento van juntos)",
  issueOrdersPaidFrom: "fecha de inicio de emisión",
  legalName: "razón social",
  nit: "NIT",
  nrc: "NRC",
  phone: "teléfono",
  pointOfSaleCode: "código de punto de venta",
};

const input = "mt-2 h-11 w-full rounded-md border border-border bg-card px-3 text-sm";

export default async function AdminFiscalProfilePage({ searchParams }: PageProps) {
  const adminUser = await requireAdminRole("ADMIN");
  const params = searchParams ? await searchParams : {};
  const status = firstValue(params.estado);
  const message = statusMessage(status, firstValue(params.campo));
  const values = fiscalProfileFormValues(await db.fiscalProfile.findUnique({ where: { id: "default" } }));

  return (
    <main className="min-h-screen bg-background text-foreground">
      <SiteHeader locale={defaultLocale} />

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <section className="rounded-md border border-border bg-card p-5">
          <p className="text-sm font-semibold text-success">Admin protegido</p>
          <div className="mt-1 flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h1 className="text-2xl font-bold text-primary">Perfil fiscal</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                Datos del emisor para los documentos tributarios electrónicos. Deben coincidir con
                la tarjeta de IVA. Modo de emisión actual: {MODE_LABELS[dteMode()]}
              </p>
              <Link className="mt-2 inline-block text-sm font-semibold text-primary underline" href="/admin/settings">
                Volver a ajustes
              </Link>
            </div>
            <AdminNav active="settings" user={adminUser} />
          </div>
        </section>

        {values.authRejectedAt ? (
          <div className="mt-5 rounded-md bg-danger/10 p-3 text-sm font-semibold text-danger" role="alert">
            Hacienda rechazó la contraseña de la API el {values.authRejectedAt.toLocaleString("es-SV", { timeZone: "America/El_Salvador" })}.
            La emisión está en pausa para no bloquear el usuario (Hacienda lo bloquea al tercer
            intento fallido). Los documentos quedan firmados y esperando: guarda la contraseña
            correcta y la emisión sigue sola.
          </div>
        ) : null}

        {message ? (
          <div className={`mt-5 rounded-md p-3 text-sm font-semibold ${status === "updated" ? "bg-success/10 text-success" : "bg-danger/10 text-danger"}`} role="status">
            {message}
          </div>
        ) : null}

        <AdminMutationForm action={updateFiscalProfile} className="mt-5 space-y-5">
          <section className="rounded-md border border-border bg-card p-5">
            <h2 className="text-lg font-bold text-primary">Emisor</h2>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Field defaultValue={values.legalName} label="Razón social" maxLength={250} name="legalName" required />
              <Field defaultValue={values.tradeName} label="Nombre comercial" maxLength={150} name="tradeName" />
              <Field defaultValue={values.nit} label="NIT" name="nit" required />
              <Field defaultValue={values.nrc} label="NRC" name="nrc" required />
              <label className="block text-sm font-semibold md:col-span-2">
                Actividad económica
                <select className={input} defaultValue={values.activityCode} name="activityCode" required>
                  <option value="">Elegir…</option>
                  {ACTIVIDADES_ECONOMICAS.map((activity) => (
                    <option key={activity.codigo} value={activity.codigo}>{activity.codigo} · {activity.descripcion}</option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-semibold md:col-span-2">
                Distrito del domicilio fiscal
                <select className={input} defaultValue={values.distrito} name="distrito" required>
                  <option value="">Elegir…</option>
                  {DISTRITOS.map((row) => (
                    <option key={row.key} value={row.key}>{row.departamentoNombre} · {row.municipioNombre} · {row.nombre}</option>
                  ))}
                </select>
              </label>
              <Field className="md:col-span-2" defaultValue={values.addressLine} label="Dirección" maxLength={200} name="addressLine" required />
              <Field defaultValue={values.phone} label="Teléfono" name="phone" required />
              <Field defaultValue={values.email} label="Correo de facturación" maxLength={100} name="email" required type="email" />
              <Field defaultValue={values.establishmentCode} label="Código de establecimiento" maxLength={4} name="establishmentCode" required />
              <Field defaultValue={values.pointOfSaleCode} label="Código de punto de venta" maxLength={4} name="pointOfSaleCode" required />
            </div>
          </section>

          <section className="rounded-md border border-border bg-card p-5">
            <h2 className="text-lg font-bold text-primary">Responsable de los eventos</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Hacienda exige identificar a quien realiza una invalidación. Sin estos datos no se
              puede invalidar un documento.
            </p>
            <div className="mt-4 grid gap-4 md:grid-cols-3">
              <Field defaultValue={values.eventResponsibleName} label="Nombre del responsable" maxLength={100} name="eventResponsibleName" />
              <label className="block text-sm font-semibold">
                Tipo de documento del responsable
                <select className={input} defaultValue={values.eventResponsibleDocType} name="eventResponsibleDocType">
                  <option value="">Sin definir</option>
                  <option value="13">DUI</option>
                  <option value="36">NIT</option>
                  <option value="03">Pasaporte</option>
                  <option value="02">Carné de residente</option>
                  <option value="37">Otro</option>
                </select>
              </label>
              <Field defaultValue={values.eventResponsibleDocNumber} label="Número de documento del responsable" maxLength={20} name="eventResponsibleDocNumber" />
            </div>
          </section>

          <section className="rounded-md border border-border bg-card p-5">
            <h2 className="text-lg font-bold text-primary">Emisión</h2>
            <div className="mt-4 grid gap-4 md:grid-cols-3">
              <label className="block text-sm font-semibold">
                Ambiente de Hacienda
                <select className={input} defaultValue={values.environment} name="environment">
                  <option value="test">Pruebas</option>
                  <option value="production">Producción</option>
                </select>
              </label>
              <Field defaultValue={values.issueOrdersPaidFrom} label="Emitir para órdenes pagadas desde" name="issueOrdersPaidFrom" type="datetime-local" />
              <Field defaultValue={values.certificateExpiresAt} label="Vencimiento del certificado" name="certificateExpiresAt" type="date" />
            </div>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              Sin fecha de inicio no se emite ningún documento. Las órdenes pagadas antes de esa
              fecha nunca se facturan desde aquí. Hora de El Salvador.
            </p>
          </section>

          <section className="rounded-md border border-border bg-card p-5">
            <h2 className="text-lg font-bold text-primary">Credenciales</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              {values.hasCredentials
                ? "Hay credenciales guardadas. Deja un campo vacío para conservar la contraseña actual."
                : "Aún no hay credenciales guardadas. La primera vez hacen falta las dos contraseñas."}
              {" "}Se guardan cifradas y no se vuelven a mostrar. Al cambiar de ambiente hay que
              darlas de nuevo, junto con el certificado de ese ambiente.
            </p>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Field autoComplete="new-password" label="Contraseña de la API de Hacienda" maxLength={25} name="apiPassword" type="password" />
              <Field autoComplete="new-password" label="Contraseña del certificado de firma" maxLength={200} name="certPassword" type="password" />
              <label className="block text-sm font-semibold md:col-span-2">
                Certificado de firma ({values.hasCertificate ? "cargado; elige otro solo para reemplazarlo" : "aún no cargado"})
                <input accept=".crt,.xml" className={`${input} pt-2`} name="certificate" type="file" />
                <span className="mt-1 block font-normal text-muted-foreground">
                  El archivo {"<NIT>.crt"} que entrega Hacienda. Se comprueba que sea del NIT del
                  emisor y que abra con la contraseña del certificado.
                </span>
              </label>
            </div>
          </section>

          <button className="inline-flex h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-white">
            Guardar perfil fiscal
          </button>
        </AdminMutationForm>
      </div>
    </main>
  );
}

function Field({ className, label, type = "text", ...props }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={`block text-sm font-semibold ${className ?? ""}`}>
      {label}
      <input className={input} type={type} {...props} />
    </label>
  );
}

function statusMessage(status: string, field: string) {
  if (status === "invalid") return `Revisa este dato: ${FIELD_LABELS[field] ?? "formulario"}.`;
  const messages: Record<string, string> = {
    credentials_key: "No se pudieron cifrar las credenciales: falta configurar la llave DTE_CREDENTIALS_KEY en el servidor.",
    credentials_required: "La primera vez hacen falta las dos contraseñas: la de la API y la del certificado.",
    environment_credentials: "Al cambiar de ambiente hay que dar de nuevo las dos contraseñas y el certificado de ese ambiente.",
    certificate_invalid: "El archivo no es un certificado de firma de Hacienda.",
    certificate_password: "La contraseña del certificado no corresponde al certificado.",
    certificate_nit: "El certificado es de otro NIT.",
    error: "No se pudo guardar el perfil fiscal.",
    updated: "Perfil fiscal guardado.",
  };
  return messages[status] ?? "";
}
