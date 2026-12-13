"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { ActividadEconomica } from "@/lib/dte/catalogs/actividades-economicas";
import type { Distrito } from "@/lib/dte/catalogs/distritos";

const inputClass = "mt-2 min-h-11 w-full rounded-xl border border-ca-border bg-ca-background px-3 py-2 text-sm text-ca-navy-950 outline-none focus:border-ca-navy-950";
const optionClass = "flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-ca-border bg-ca-background px-4 py-3 text-sm text-ca-navy-950";
const MAX_ACTIVITY_OPTIONS = 60;

type Catalogs = { activities: ReadonlyArray<ActividadEconomica>; districts: ReadonlyArray<Distrito> };
const plain = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Documento fiscal de la compra. Por defecto, Factura de consumidor final, que no pide nada:
 * la ley prohíbe exigir documento de identidad en ventas menores a USD 25,000, así que ese
 * dato es siempre opcional. El crédito fiscal sí exige los datos del contribuyente.
 *
 * Los catálogos de Hacienda (actividades y distritos) se cargan solo si se elige crédito
 * fiscal: la mayoría de compradores nunca los necesita.
 */
export function CheckoutFiscalFields() {
  const t = useTranslations("Checkout.fiscal");
  const [documentType, setDocumentType] = useState<"01" | "03">("01");
  const [identityKind, setIdentityKind] = useState("");
  const [catalogs, setCatalogs] = useState<Catalogs | null>(null);
  const [activitySearch, setActivitySearch] = useState("");
  const [activityCode, setActivityCode] = useState("");

  useEffect(() => {
    if (documentType !== "03" || catalogs) return;
    let cancelled = false;
    void Promise.all([
      import("@/lib/dte/catalogs/actividades-economicas"),
      import("@/lib/dte/catalogs/distritos"),
    ]).then(([activities, districts]) => {
      if (!cancelled) setCatalogs({ activities: activities.ACTIVIDADES_ECONOMICAS, districts: districts.DISTRITOS });
    });
    return () => { cancelled = true; };
  }, [documentType, catalogs]);

  const activityOptions = useMemo(() => {
    if (!catalogs) return [];
    const query = plain(activitySearch.trim());
    const matches = query
      ? catalogs.activities.filter((row) => row.codigo.startsWith(query) || plain(row.descripcion).includes(query))
      : catalogs.activities;
    const shown = matches.slice(0, MAX_ACTIVITY_OPTIONS);
    // La seleccion actual nunca desaparece de la lista aunque el filtro cambie.
    const selected = catalogs.activities.find((row) => row.codigo === activityCode);
    return selected && !shown.includes(selected) ? [selected, ...shown] : shown;
  }, [catalogs, activitySearch, activityCode]);

  const districtGroups = useMemo(() => {
    const groups = new Map<string, Distrito[]>();
    for (const row of catalogs?.districts ?? []) {
      groups.set(row.departamentoNombre, [...(groups.get(row.departamentoNombre) ?? []), row]);
    }
    return [...groups].map(([name, rows]) => ({ name, rows: [...rows].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")) }));
  }, [catalogs]);

  return (
    <div className="mt-4 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t("title")}>
        {(["01", "03"] as const).map((value) => (
          <label className={optionClass} key={value}>
            <input
              checked={documentType === value}
              className="mt-0.5 h-4 w-4 accent-ca-navy-950"
              name="fiscalDocumentType"
              onChange={() => setDocumentType(value)}
              type="radio"
              value={value}
            />
            <span>
              <span className="block font-bold">{t(value === "01" ? "invoice" : "taxCredit")}</span>
              <span className="mt-1 block text-ca-text-secondary">{t(value === "01" ? "invoiceHint" : "taxCreditHint")}</span>
            </span>
          </label>
        ))}
      </div>

      {documentType === "01" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-bold text-ca-navy-950">
            {t("identityKind")}
            <select className={inputClass} name="fiscalIdentityKind" onChange={(event) => setIdentityKind(event.target.value)} value={identityKind}>
              <option value="">{t("identityNone")}</option>
              <option value="13">{t("dui")}</option>
              <option value="36">{t("nit")}</option>
            </select>
          </label>
          {identityKind ? (
            <label className="block text-sm font-bold text-ca-navy-950">
              {t("identityNumber")}
              <input className={inputClass} inputMode="numeric" maxLength={20} name="fiscalIdentityNumber" required />
            </label>
          ) : null}
          <p className="text-sm text-ca-text-secondary sm:col-span-2">{t("identityOptional")}</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-bold text-ca-navy-950 sm:col-span-2">
            {t("legalName")}
            <input autoComplete="organization" className={inputClass} maxLength={250} minLength={2} name="fiscalName" required />
          </label>
          <label className="block text-sm font-bold text-ca-navy-950">
            {t("nit")}
            <input className={inputClass} inputMode="numeric" maxLength={20} name="fiscalNit" pattern="[0-9\-\s]{9,20}" required />
          </label>
          <label className="block text-sm font-bold text-ca-navy-950">
            {t("nrc")}
            <input className={inputClass} inputMode="numeric" maxLength={12} name="fiscalNrc" pattern="[0-9\-\s]{2,12}" required />
          </label>
          <label className="block text-sm font-bold text-ca-navy-950 sm:col-span-2">
            {t("activitySearch")}
            <input className={inputClass} onChange={(event) => setActivitySearch(event.target.value)} type="search" value={activitySearch} />
          </label>
          <label className="block text-sm font-bold text-ca-navy-950 sm:col-span-2">
            {t("activity")}
            <select className={inputClass} disabled={!catalogs} name="fiscalActivityCode" onChange={(event) => setActivityCode(event.target.value)} required value={activityCode}>
              <option value="">{catalogs ? t("selectActivity") : t("loading")}</option>
              {activityOptions.map((row) => <option key={row.codigo} value={row.codigo}>{`${row.codigo} · ${row.descripcion}`}</option>)}
            </select>
          </label>
          <label className="block text-sm font-bold text-ca-navy-950 sm:col-span-2">
            {t("district")}
            <select className={inputClass} defaultValue="" disabled={!catalogs} name="fiscalDistrito" required>
              <option value="">{catalogs ? t("selectDistrict") : t("loading")}</option>
              {districtGroups.map((group) => (
                <optgroup key={group.name} label={group.name}>
                  {group.rows.map((row) => <option key={row.key} value={row.key}>{`${row.nombre} · ${row.municipioNombre}`}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="block text-sm font-bold text-ca-navy-950 sm:col-span-2">
            {t("address")}
            <input autoComplete="street-address" className={inputClass} maxLength={200} minLength={5} name="fiscalAddress" required />
          </label>
          <p className="text-sm text-ca-text-secondary sm:col-span-2">{t("taxCreditNote")}</p>
        </div>
      )}
    </div>
  );
}
