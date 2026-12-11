import "server-only";
import { OperationalError, type OperationalErrorCode } from "../operational-error";
import { isIsolatedE2EEnvironment } from "../production-environment";

/**
 * Configuracion de la emision de DTE. Fuente: Manual Tecnologico para la Integracion del
 * Sistema de Transmision v2.0 (Ministerio de Hacienda, 05/2026), seccion 4.
 *
 * - `manual`: no se emite nada desde la app (puente manual).
 * - `mock`: firma y Hacienda simuladas en proceso; solo desarrollo y E2E aislado.
 * - `mh`: firmador real + API de Hacienda.
 */
export type DteMode = "manual" | "mock" | "mh";
export type DteEnvironment = "test" | "production";
type Env = Record<string, string | undefined>;

/** Los hosts no son configurables: un valor equivocado enviaria documentos firmados a un tercero. */
const MH_HOSTS = {
  test: "https://apitest.dtes.mh.gob.sv",
  production: "https://api.dtes.mh.gob.sv",
} as const satisfies Record<DteEnvironment, string>;

/** Consulta publica; la misma URL para ambos ambientes (el ambiente viaja como parametro). */
export const DTE_QR_BASE_URL = "https://admin.factura.gob.sv/consultaPublica";
/** Hacienda exige User-Agent en cada llamada. */
export const DTE_USER_AGENT = "castillo-auto-parts-dte/1.0";

/** Presupuesto por intento. Hacienda fija 8 s antes de consultar y reenviar (seccion 3.3). */
export const DTE_TIMEOUT_MS = { login: 15_000, signing: 15_000, mh: 8_000 } as const;
/** Reenvios permitidos despues del primer intento (seccion 3.3). */
export const DTE_MAX_RESENDS = 2;

export function dteError(code: OperationalErrorCode = "CONFIG_INVALID") {
  return new OperationalError(code, "DTE operation unavailable.");
}

export function dteMode(env: Env = process.env): DteMode {
  const mode = (env.DTE_MODE || "manual").trim().toLowerCase();
  if (mode !== "manual" && mode !== "mock" && mode !== "mh") throw dteError();
  // Un sello simulado no es un documento fiscal: jamas en produccion real.
  if (mode === "mock" && env.NODE_ENV === "production" && !isIsolatedE2EEnvironment(env)) throw dteError();
  return mode;
}

export function ambienteOf(environment: DteEnvironment): "00" | "01" {
  return environment === "production" ? "01" : "00";
}

/**
 * Base de la API de Hacienda. El ambiente productivo pide doble llave, igual que Boxful:
 * un build de produccion y el interruptor explicito. Las pruebas de acreditacion corren
 * contra `test` desde la app desplegada, asi que `test` no pide ninguna.
 */
export function mhBaseUrl(environment: DteEnvironment, env: Env = process.env): string {
  if (environment === "production" && (env.NODE_ENV !== "production" || env.DTE_PRODUCTION_ENABLED !== "true")) {
    throw dteError();
  }
  return MH_HOSTS[environment];
}

/**
 * URL del firmador (svfe-api-firmador). La peticion lleva la contrasena del certificado y el
 * documento: viaja por HTTPS, salvo dentro de la red privada de Railway (cifrada por la
 * plataforma) o contra localhost fuera de produccion.
 */
export function firmadorUrl(env: Env = process.env): string {
  const raw = env.DTE_FIRMADOR_URL?.trim();
  if (!raw) throw dteError("CONFIG_MISSING");
  let url: URL;
  try { url = new URL(raw); } catch { throw dteError(); }
  if (url.username || url.password || url.search || url.hash) throw dteError();
  const local = ["localhost", "127.0.0.1"].includes(url.hostname) && env.NODE_ENV !== "production";
  const privateNetwork = url.hostname.endsWith(".railway.internal");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (local || privateNetwork))) throw dteError();
  return url.toString().replace(/\/$/, "");
}
