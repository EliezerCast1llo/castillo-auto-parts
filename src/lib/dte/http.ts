import "server-only";
import { DTE_USER_AGENT } from "./config";

/** Lo que una llamada puede concluir: hubo respuesta (cualquier status) o no la hubo. */
export type DteCall =
  | { kind: "answered"; status: number; body: unknown }
  | { kind: "transport" };

/**
 * Una sola peticion, sin reintentos: quien reintenta es el llamador, con la regla de Hacienda.
 * Nunca sigue redirecciones (reenviarian credenciales o documentos firmados a otro destino) y
 * nunca deja escapar el error de `fetch`, que puede traer la URL o el cuerpo.
 */
export async function dteFetch(url: string, init: RequestInit, timeoutMs: number): Promise<DteCall> {
  try {
    const response = await fetch(url, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": DTE_USER_AGENT, ...init.headers },
    });
    const text = await response.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { kind: "answered", status: response.status, body };
  } catch {
    return { kind: "transport" };
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Un escalar de Hacienda como texto; cualquier otra cosa es ausencia. */
export function text(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}
