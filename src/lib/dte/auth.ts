import "server-only";
import { OperationalError } from "../operational-error";
import { DTE_TIMEOUT_MS, dteError, mhBaseUrl, type DteEnvironment } from "./config";
import { asRecord, dteFetch } from "./http";

/**
 * Autenticacion contra Hacienda: `POST /seguridad/auth` (form-urlencoded `user` = NIT, `pwd`).
 * Devuelve un JWT `Bearer`. Hacienda pide autenticarse una vez al dia, no por documento: el
 * token vive 24 h en produccion y 48 h en pruebas (Manual Tecnologico v2.0, secciones 1.1 y 3).
 * Se guarda en memoria con un margen amplio y un 401 en recepcion fuerza uno nuevo.
 *
 * Tres credenciales incorrectas seguidas bloquean al usuario en Hacienda: un rechazo nunca se
 * reintenta solo. Lo garantiza `guardLogin` (gateway.ts), que pausa la emision hasta que se
 * guarden credenciales nuevas.
 *
 * Nunca registrar la contrasena ni el token.
 */
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const cache = new Map<string, { token: string; fetchedAt: number }>();

/** Hacienda respondio y rechazo las credenciales (o el usuario esta bloqueado o inactivo). */
export class DteAuthError extends OperationalError {
  constructor(readonly httpStatus: number) {
    super(httpStatus >= 500 ? "PROVIDER_UNAVAILABLE" : "PROVIDER_REJECTED", "DTE authentication failed.");
    this.name = "DteAuthError";
  }
}

export type DteAuthInput = {
  environment: DteEnvironment;
  nit: string;
  apiPassword: string;
  /** `FiscalProfile.credentialRevision`: una contrasena nueva nunca reutiliza un token viejo. */
  revision: number;
  forceRefresh?: boolean;
};

export async function getDteToken(input: DteAuthInput): Promise<string> {
  const baseUrl = mhBaseUrl(input.environment);
  const key = `${baseUrl}|${input.nit}|${input.revision}`;
  const cached = cache.get(key);
  if (!input.forceRefresh && cached && Date.now() - cached.fetchedAt < TOKEN_TTL_MS) return cached.token;

  const call = await dteFetch(`${baseUrl}/seguridad/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ user: input.nit, pwd: input.apiPassword }),
  }, DTE_TIMEOUT_MS.login);
  if (call.kind === "transport") throw dteError("PROVIDER_UNAVAILABLE");

  const payload = asRecord(call.body);
  const ok = call.status >= 200 && call.status < 300;
  // Hacienda tambien devuelve errores controlados con HTTP 200 y `status` distinto de OK.
  if (!ok || (typeof payload?.status === "string" && payload.status !== "OK")) {
    throw new DteAuthError(ok ? 401 : call.status);
  }
  const minted = asRecord(payload?.body)?.token;
  // Un 2xx sin token no es un rechazo de credenciales: es un fallo del servicio.
  if (typeof minted !== "string" || minted === "") throw dteError("PROVIDER_UNAVAILABLE");

  const token = minted.startsWith("Bearer ") ? minted : `Bearer ${minted}`;
  cache.set(key, { token, fetchedAt: Date.now() });
  return token;
}

/** Olvida los tokens en memoria (rotacion de credenciales, cambio de ambiente, pruebas). */
export function clearDteTokens(): void {
  cache.clear();
}
