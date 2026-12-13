import "server-only";
import type { FiscalProfile, Prisma } from "@prisma/client";
import { z } from "zod";
import { actividadEconomica } from "./catalogs/actividades-economicas";
import { TIPO_DOCUMENTO_IDENTIFICACION } from "./catalogs/codes";
import { distritoByKey } from "./catalogs/distritos";
import { DteCertificateError, assertCertificatePassword, parseDteCertificate, sealDteCertificate, unsealDteCertificate } from "./certificate";
import { sealDteCredentials, unsealDteCredentials } from "./credentials";
import { isEstablishmentCode, isPointOfSaleCode } from "./numero-control";

/**
 * Perfil fiscal del emisor: lo que el panel de administracion guarda en `FiscalProfile`.
 *
 * Las contrasenas (API de Hacienda y llave privada del certificado) y el certificado de firma
 * solo se escriben: se guardan sellados y nunca vuelven al navegador. Dejar un campo vacio
 * conserva lo que ya estaba.
 *
 * Pruebas y produccion tienen credenciales y certificado distintos: al cambiar de ambiente
 * hay que volver a darlos todos.
 */
const digits = (value: string) => value.replace(/\D/g, "");
const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().trim().max(max).transform((value) => value || null);
const DOCUMENT_TYPES = Object.values(TIPO_DOCUMENTO_IDENTIFICACION) as [string, ...string[]];
/** El Salvador no usa horario de verano: UTC-6 todo el ano. */
const SV_OFFSET = "-06:00";

const fields = z.object({
  legalName: text(250),
  tradeName: optional(150),
  nit: z.string().transform(digits).refine((value) => value.length === 14 || value.length === 9),
  nrc: z.string().transform(digits).refine((value) => value.length >= 2 && value.length <= 8),
  activityCode: z.string().trim().refine((value) => Boolean(actividadEconomica(value))),
  distrito: z.string().trim().refine((value) => Boolean(distritoByKey(value))),
  addressLine: text(200),
  phone: z.string().transform(digits).refine((value) => value.length >= 8 && value.length <= 30),
  email: z.string().trim().email().max(100),
  establishmentCode: z.string().trim().toUpperCase().refine(isEstablishmentCode),
  pointOfSaleCode: z.string().trim().toUpperCase().refine(isPointOfSaleCode),
  environment: z.enum(["test", "production"]),
  /** `YYYY-MM-DDTHH:mm` en hora de El Salvador, como lo entrega un `datetime-local`. */
  issueOrdersPaidFrom: z.string().trim().refine((value) => value === "" || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)),
  certificateExpiresAt: z.string().trim().refine((value) => value === "" || /^\d{4}-\d{2}-\d{2}$/.test(value)),
  eventResponsibleName: optional(100),
  eventResponsibleDocType: z.string().trim().refine((value) => value === "" || DOCUMENT_TYPES.includes(value)),
  eventResponsibleDocNumber: optional(20),
  // Hacienda exige de 13 a 25 caracteres en la contrasena de la API.
  apiPassword: z.string().refine((value) => value === "" || (value.length >= 13 && value.length <= 25)),
  certPassword: z.string().max(200),
});
const schema = fields.superRefine((value, context) => {
  // El responsable de los eventos va completo o no va.
  const responsible = [value.eventResponsibleName, value.eventResponsibleDocType, value.eventResponsibleDocNumber].filter(Boolean).length;
  if (responsible !== 0 && responsible !== 3) context.addIssue({ code: "custom", path: ["eventResponsibleName"], message: "incomplete" });
});

export const FISCAL_PROFILE_FIELDS: string[] = Object.keys(fields.shape);
export type FiscalProfileInput = z.infer<typeof schema>;
export type FiscalProfileParse = { ok: true; data: FiscalProfileInput } | { ok: false; field: string };

export function parseFiscalProfile(raw: Record<string, string>): FiscalProfileParse {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, field: String(parsed.error.issues[0]?.path[0] ?? "form") };
}

export type FiscalProfileErrorCode =
  | "credentials_required" | "environment_credentials" | "certificate_invalid" | "certificate_password" | "certificate_nit";

export class FiscalProfileError extends Error {
  constructor(readonly code: FiscalProfileErrorCode) {
    super(code);
    this.name = "FiscalProfileError";
  }
}

/** `datetime-local` de El Salvador a instante. */
export const svLocalToDate = (value: string) => new Date(`${value}:00${SV_OFFSET}`);
/** Instante a `datetime-local` de El Salvador. */
export const dateToSvLocal = (value: Date) => new Date(value.getTime() - 6 * 3_600_000).toISOString().slice(0, 16);

/**
 * Guarda el perfil y devuelve que cambio, para la bitacora de auditoria. Nunca devuelve ni
 * registra una contrasena.
 */
export async function saveFiscalProfile(tx: Prisma.TransactionClient, input: FiscalProfileInput, certificateXml: string | null = null) {
  const existing = await tx.fiscalProfile.findUnique({ where: { id: "default" } });
  const distrito = distritoByKey(input.distrito)!;
  const activity = actividadEconomica(input.activityCode)!;

  // Otro ambiente, otras credenciales: nada de lo guardado para el anterior sirve.
  if (existing && existing.environment !== input.environment && (existing.encryptedCredentials || existing.encryptedCertificate)) {
    if (!input.apiPassword || !input.certPassword || (existing.encryptedCertificate && !certificateXml)) {
      throw new FiscalProfileError("environment_credentials");
    }
  }

  let encryptedCredentials = existing?.encryptedCredentials ?? null;
  const credentialsChanged = Boolean(input.apiPassword || input.certPassword);
  const current = existing?.encryptedCredentials ? unsealDteCredentials(existing.encryptedCredentials) : null;
  const certPassword = input.certPassword || current?.certPassword;
  if (credentialsChanged) {
    const apiPassword = input.apiPassword || current?.apiPassword;
    // La primera vez hacen falta las dos.
    if (!apiPassword || !certPassword) throw new FiscalProfileError("credentials_required");
    encryptedCredentials = sealDteCredentials({ apiPassword, certPassword });
  }

  // El certificado se valida contra el NIT y la contrasena antes de guardarlo; una contrasena
  // nueva se valida contra el certificado que ya estaba.
  let encryptedCertificate = existing?.encryptedCertificate ?? null;
  try {
    if (certificateXml) {
      if (!certPassword) throw new FiscalProfileError("credentials_required");
      encryptedCertificate = sealDteCertificate(certificateXml, { nit: input.nit, password: certPassword });
    } else if (encryptedCertificate && input.certPassword) {
      const stored = parseDteCertificate(unsealDteCertificate(encryptedCertificate));
      if (stored.nit !== input.nit) throw new DteCertificateError("nit");
      assertCertificatePassword(stored, input.certPassword);
    }
  } catch (error) {
    if (error instanceof DteCertificateError) {
      throw new FiscalProfileError(error.reason === "password" ? "certificate_password" : error.reason === "nit" ? "certificate_nit" : "certificate_invalid");
    }
    throw error;
  }

  const data = {
    legalName: input.legalName, tradeName: input.tradeName, nit: input.nit, nrc: input.nrc,
    activityCode: activity.codigo, activityDescription: activity.descripcion,
    departamento: distrito.departamento, municipio: distrito.municipio, distrito: distrito.distrito,
    addressLine: input.addressLine, phone: input.phone, email: input.email,
    establishmentCode: input.establishmentCode, pointOfSaleCode: input.pointOfSaleCode, environment: input.environment,
    issueOrdersPaidFrom: input.issueOrdersPaidFrom ? svLocalToDate(input.issueOrdersPaidFrom) : null,
    certificateExpiresAt: input.certificateExpiresAt ? new Date(`${input.certificateExpiresAt}T00:00:00${SV_OFFSET}`) : null,
    eventResponsibleName: input.eventResponsibleName, eventResponsibleDocType: input.eventResponsibleDocType || null,
    eventResponsibleDocNumber: input.eventResponsibleDocNumber, encryptedCredentials, encryptedCertificate,
    ...(input.apiPassword ? { apiPasswordChangedAt: new Date() } : {}),
  } satisfies Omit<Prisma.FiscalProfileUncheckedCreateInput, "id">;

  const saved = await tx.fiscalProfile.upsert({
    where: { id: "default" },
    create: { ...data, credentialRevision: credentialsChanged ? 1 : 0 },
    // Una revision nueva invalida los tokens de Hacienda guardados en memoria.
    update: { ...data, ...(credentialsChanged ? { credentialRevision: { increment: 1 } } : {}) },
  });
  return {
    profile: saved,
    created: !existing,
    credentialsChanged,
    certificateChanged: Boolean(certificateXml),
    environmentChanged: Boolean(existing) && existing?.environment !== saved.environment,
  };
}

/** Lo que la pantalla necesita para mostrar el formulario: ningun secreto. */
export function fiscalProfileFormValues(profile: FiscalProfile | null) {
  return {
    legalName: profile?.legalName ?? "", tradeName: profile?.tradeName ?? "", nit: profile?.nit ?? "", nrc: profile?.nrc ?? "",
    activityCode: profile?.activityCode ?? "",
    distrito: profile ? `${profile.departamento}-${profile.municipio}-${profile.distrito}` : "",
    addressLine: profile?.addressLine ?? "", phone: profile?.phone ?? "", email: profile?.email ?? "",
    establishmentCode: profile?.establishmentCode ?? "M001", pointOfSaleCode: profile?.pointOfSaleCode ?? "P001",
    environment: profile?.environment === "production" ? "production" : "test",
    issueOrdersPaidFrom: profile?.issueOrdersPaidFrom ? dateToSvLocal(profile.issueOrdersPaidFrom) : "",
    certificateExpiresAt: profile?.certificateExpiresAt ? dateToSvLocal(profile.certificateExpiresAt).slice(0, 10) : "",
    eventResponsibleName: profile?.eventResponsibleName ?? "", eventResponsibleDocType: profile?.eventResponsibleDocType ?? "",
    eventResponsibleDocNumber: profile?.eventResponsibleDocNumber ?? "",
    hasCredentials: Boolean(profile?.encryptedCredentials),
    hasCertificate: Boolean(profile?.encryptedCertificate),
    /** Hacienda rechazo las credenciales vigentes: la emision esta en pausa. */
    authRejectedAt: profile && profile.authRejectedRevision === profile.credentialRevision ? profile.authRejectedAt : null,
  };
}
