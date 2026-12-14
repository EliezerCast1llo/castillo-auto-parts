"use client";

import { cloneElement, useActionState, useEffect, useMemo, useState, type ChangeEvent, type ReactElement } from "react";
import { correctFiscalDataAction } from "../../actions";
import type { ActividadEconomica } from "@/lib/dte/catalogs/actividades-economicas";
import type { Distrito } from "@/lib/dte/catalogs/distritos";

const inputClass = "mt-2 h-11 w-full rounded-md border border-border bg-background px-3 text-sm";
const MAX_ACTIVITY_OPTIONS = 60;
const plain = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export type FiscalFormValues = {
  receiverName: string;
  receiverDocumentType: string;
  receiverDocument: string;
  receiverNrc: string;
  activityCode: string;
  distrito: string;
  addressLine: string;
  phone: string;
  email: string;
};

type FiscalFormState = { fieldErrors: Partial<Record<keyof FiscalFormValues, string>>; formError?: string };
type Catalogs = { activities: ReadonlyArray<ActividadEconomica>; districts: ReadonlyArray<Distrito> };

export function FiscalCorrectionForm({
  documentType,
  initial,
  orderContact,
  orderNumber,
  rejectionMessage,
}: {
  documentType: "01" | "03";
  initial: FiscalFormValues;
  orderContact: { name: string; phone: string; email: string };
  orderNumber: string;
  rejectionMessage: string | null;
}) {
  const [state, formAction, pending] = useActionState<FiscalFormState | null, FormData>(correctFiscalDataAction, null);
  const [values, setValues] = useState(initial);
  const [catalogs, setCatalogs] = useState<Catalogs | null>(null);
  const [activitySearch, setActivitySearch] = useState("");
  const errors = state?.fieldErrors ?? {};
  const set = (key: keyof FiscalFormValues) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setValues((current) => ({ ...current, [key]: event.target.value }));
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      import("@/lib/dte/catalogs/actividades-economicas"),
      import("@/lib/dte/catalogs/distritos"),
    ]).then(([activities, districts]) => {
      if (!cancelled) setCatalogs({ activities: activities.ACTIVIDADES_ECONOMICAS, districts: districts.DISTRITOS });
    });
    return () => { cancelled = true; };
  }, []);

  const activityOptions = useMemo(() => {
    if (!catalogs) return [];
    const query = plain(activitySearch.trim());
    const matches = query
      ? catalogs.activities.filter((row) => row.codigo.startsWith(query) || plain(row.descripcion).includes(query))
      : catalogs.activities;
    const shown = matches.slice(0, MAX_ACTIVITY_OPTIONS);
    const selected = catalogs.activities.find((row) => row.codigo === values.activityCode);
    return selected && !shown.includes(selected) ? [selected, ...shown] : shown;
  }, [catalogs, activitySearch, values.activityCode]);

  const districtGroups = useMemo(() => {
    const groups = new Map<string, Distrito[]>();
    for (const row of catalogs?.districts ?? []) {
      groups.set(row.departamentoNombre, [...(groups.get(row.departamentoNombre) ?? []), row]);
    }
    return [...groups].map(([name, rows]) => ({ name, rows: [...rows].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")) }));
  }, [catalogs]);

  return (
    <form action={formAction} className="mt-5 max-w-3xl rounded-md border border-border bg-card p-5">
      <input name="orderNumber" type="hidden" value={orderNumber} />
      {rejectionMessage ? <p className="text-sm text-danger">{rejectionMessage}</p> : null}
      {state?.formError ? <p className="mt-3 text-sm font-semibold text-danger" role="alert">{state.formError}</p> : null}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field className="sm:col-span-2" error={errors.receiverName} label={documentType === "03" ? "Nombre o razón social" : "Nombre en la factura"}>
          <input className={inputClass} maxLength={250} name="receiverName" onChange={set("receiverName")} value={values.receiverName} />
        </Field>
        {documentType === "03" ? (
          <>
            <Field error={errors.receiverDocument} label="NIT">
              <input className={inputClass} inputMode="numeric" maxLength={20} name="receiverDocument" onChange={set("receiverDocument")} value={values.receiverDocument} />
            </Field>
            <Field error={errors.receiverNrc} label="NRC">
              <input className={inputClass} inputMode="numeric" maxLength={12} name="receiverNrc" onChange={set("receiverNrc")} value={values.receiverNrc} />
            </Field>
            <Field className="sm:col-span-2" label="Buscar actividad">
              <input className={inputClass} onChange={(event) => setActivitySearch(event.target.value)} type="search" value={activitySearch} />
            </Field>
            <Field className="sm:col-span-2" error={errors.activityCode} label="Actividad económica">
              <select className={inputClass} name="activityCode" onChange={set("activityCode")} value={values.activityCode}>
                <option value="">{catalogs ? "Selecciona la actividad económica" : "Cargando catálogos…"}</option>
                {values.activityCode && !activityOptions.some((row) => row.codigo === values.activityCode) ? <option value={values.activityCode}>{values.activityCode}</option> : null}
                {activityOptions.map((row) => <option key={row.codigo} value={row.codigo}>{`${row.codigo} · ${row.descripcion}`}</option>)}
              </select>
            </Field>
          </>
        ) : (
          <>
            <Field error={errors.receiverDocumentType} label="Documento en la factura">
              <select className={inputClass} name="receiverDocumentType" onChange={set("receiverDocumentType")} value={values.receiverDocumentType}>
                <option value="">Sin documento</option>
                <option value="13">DUI</option>
                <option value="36">NIT</option>
              </select>
            </Field>
            <Field error={errors.receiverDocument} label="Número de documento">
              <input className={inputClass} inputMode="numeric" maxLength={20} name="receiverDocument" onChange={set("receiverDocument")} value={values.receiverDocument} />
            </Field>
          </>
        )}
        <Field className="sm:col-span-2" error={errors.distrito} label="Distrito del domicilio fiscal">
          <select className={inputClass} name="distrito" onChange={set("distrito")} value={values.distrito}>
            <option value="">{catalogs ? "Selecciona el distrito" : "Cargando catálogos…"}</option>
            {values.distrito && !catalogs?.districts.some((row) => row.key === values.distrito) ? <option value={values.distrito}>{values.distrito}</option> : null}
            {districtGroups.map((group) => (
              <optgroup key={group.name} label={group.name}>
                {group.rows.map((row) => <option key={row.key} value={row.key}>{`${row.nombre} · ${row.municipioNombre}`}</option>)}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field className="sm:col-span-2" error={errors.addressLine} label="Dirección">
          <input className={inputClass} maxLength={200} name="addressLine" onChange={set("addressLine")} value={values.addressLine} />
        </Field>
        <Field error={errors.phone} label="Teléfono">
          <input className={inputClass} inputMode="tel" maxLength={30} name="phone" onChange={set("phone")} value={values.phone} />
        </Field>
        <Field error={errors.email} label="Correo">
          <input className={inputClass} inputMode="email" maxLength={100} name="email" onChange={set("email")} value={values.email} />
        </Field>
      </div>
      <p className="mt-4 text-sm leading-6 text-muted-foreground">
        Teléfono y correo son opcionales. Si dejas el nombre, el teléfono o el correo vacíos, el documento usa los de la orden: {orderContact.name}, {orderContact.phone}, {orderContact.email}. Guardar no reemite: si la venta está rechazada, pulsa Reemitir después.
      </p>
      <button className="mt-4 inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-white disabled:opacity-60" disabled={pending} type="submit">
        {pending ? "Guardando…" : "Guardar datos fiscales"}
      </button>
    </form>
  );
}

function Field({
  children,
  className,
  error,
  label,
}: {
  children: ReactElement<{ "aria-describedby"?: string; "aria-invalid"?: boolean }>;
  className?: string;
  error?: string;
  label: string;
}) {
  const errorId = error ? `fiscal-${label.replace(/\s+/g, "-").toLowerCase()}-error` : undefined;
  return (
    <div className={className}>
      <label className="block text-sm font-semibold">
        {label}
        {cloneElement(children, { "aria-describedby": errorId, "aria-invalid": error ? true : undefined })}
      </label>
      {error ? <p className="mt-1 text-sm text-danger" id={errorId} role="alert">{error}</p> : null}
    </div>
  );
}
