import "server-only";
import { DTE_MAX_RESENDS, DTE_TIMEOUT_MS, ambienteOf, mhBaseUrl, type DteEnvironment } from "./config";
import { asRecord, dteFetch, text, type DteCall } from "./http";

/**
 * Transmision a Hacienda con la politica de reintentos que ella misma fija
 * (Manual Tecnologico v2.0, seccion 3.3):
 *
 *   1. `POST /fesv/recepciondte` con el documento firmado.
 *   2. Sin respuesta en 8 s: PRIMERO consultar (`/fesv/recepcion/consultadte`) si el
 *      documento llego. El codigo de generacion es estable, asi que esto vuelve imposible
 *      la doble emision.
 *   3. Si no llego, reenviar. Maximo 2 reenvios; despues, contingencia.
 *
 * Un RECHAZADO es un veredicto de validacion, no una falla de transporte: nunca se reintenta
 * a ciegas (se corrige y se retransmite con el mismo codigo de generacion).
 *
 * Las rutas van sin barra final: Hacienda lo exige (seccion 6.2).
 *
 * La lectura de respuestas es permisiva a proposito: un campo inesperado no cambia un veredicto
 * y una observacion mal formada no convierte un DTE sellado en una excepcion.
 */
export type DteReceptionResult = {
  outcome: "processed" | "processed_with_observations" | "rejected" | "unreachable";
  estado?: string;
  selloRecibido?: string | null;
  codigoMsg?: string;
  descripcionMsg?: string;
  observaciones?: string[];
  /** dd/MM/yyyy HH:mm:ss, hora de El Salvador. */
  fhProcesamiento?: string;
  /** Intento (desde 1) que produjo el veredicto. */
  attempts: number;
};

type MhVerdict = Omit<DteReceptionResult, "outcome" | "attempts">;
type Target = { environment: DteEnvironment; token: string };

function post(token: string, body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: token },
    body: JSON.stringify(body),
  };
}

const mh = (target: Target, path: string, init: RequestInit): Promise<DteCall> =>
  dteFetch(`${mhBaseUrl(target.environment)}${path}`, init, DTE_TIMEOUT_MS.mh);

/** Las observaciones como textos: Hacienda manda arreglos con cadenas vacias, null o un solo texto. */
function observacionesOf(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): string[] => {
    if (entry === null || entry === undefined) return [];
    if (typeof entry === "string") return entry.trim() ? [entry] : [];
    return [typeof entry === "object" ? JSON.stringify(entry) : String(entry)];
  });
}

function verdictOf(value: unknown): MhVerdict | null {
  const body = asRecord(value);
  if (!body) return null;
  // El sello es lo que vuelve legal al DTE: solo una cadena no vacia lo es.
  const sello = body.selloRecibido;
  return {
    estado: text(body.estado),
    selloRecibido: typeof sello === "string" && sello.trim() !== "" ? sello : null,
    codigoMsg: text(body.codigoMsg),
    descripcionMsg: text(body.descripcionMsg),
    observaciones: observacionesOf(body.observaciones),
    fhProcesamiento: text(body.fhProcesamiento),
  };
}

function toResult(verdict: MhVerdict, attempts: number): DteReceptionResult {
  if (verdict.estado === "PROCESADO" && verdict.selloRecibido) {
    const observed = (verdict.observaciones ?? []).length > 0;
    return { ...verdict, outcome: observed ? "processed_with_observations" : "processed", attempts };
  }
  return { ...verdict, outcome: "rejected", attempts };
}

export type ConsultInput = Target & { nitEmisor: string; tipoDte: string; codigoGeneracion: string };

/** Pregunta a Hacienda si ya recibio un DTE. Null: no respondio o no lo conoce. */
export async function consultDte(input: ConsultInput): Promise<DteReceptionResult | null> {
  const call = await mh(input, "/fesv/recepcion/consultadte", post(input.token, {
    nitEmisor: input.nitEmisor,
    tdte: input.tipoDte,
    codigoGeneracion: input.codigoGeneracion.toUpperCase(),
  }));
  if (call.kind !== "answered" || call.status < 200 || call.status >= 300) return null;
  const verdict = verdictOf(call.body);
  return verdict ? toResult(verdict, 1) : null;
}

export type TransmitInput = ConsultInput & {
  /** Version del JSON Schema; debe coincidir con `identificacion.version`. */
  version: number;
  /** El JWS que devolvio el firmador. */
  documento: string;
  /**
   * Obtiene un token nuevo. Un 401 significa token vencido o revocado, no red caida: sin esto
   * un DTE valido gastaria sus reenvios contra un token muerto. Se llama una vez como maximo.
   */
  refreshToken?: () => Promise<string>;
};

export async function transmitDte(input: TransmitInput): Promise<DteReceptionResult> {
  let token = input.token;
  let attempts = 0;
  let refreshed = false;

  while (attempts <= DTE_MAX_RESENDS) {
    attempts += 1;
    const call = await mh({ ...input, token }, "/fesv/recepciondte", post(token, {
      ambiente: ambienteOf(input.environment),
      idEnvio: 1,
      version: input.version,
      tipoDte: input.tipoDte,
      documento: input.documento,
      codigoGeneracion: input.codigoGeneracion.toUpperCase(),
    }));

    if (call.kind === "answered" && call.status === 401) {
      // Segundo 401 con token fresco: el problema son las credenciales; reintentar no ayuda.
      if (refreshed || !input.refreshToken) return { outcome: "unreachable", attempts };
      refreshed = true;
      try { token = await input.refreshToken(); } catch { return { outcome: "unreachable", attempts }; }
      // El documento nunca llego a validacion: este no fue uno de los reenvios permitidos.
      attempts -= 1;
      continue;
    }

    if (call.kind === "answered") {
      const verdict = verdictOf(call.body);
      const ok = call.status >= 200 && call.status < 300;
      // Un rechazo llega con HTTP 400 y `estado`; un 5xx sin veredicto es transporte.
      if (verdict && (ok || verdict.estado)) return toResult(verdict, attempts);
    }

    // Falla de transporte: consultar antes de cualquier reenvio.
    const consulted = await consultDte({ ...input, token });
    if (consulted?.selloRecibido) return { ...consulted, attempts };
  }
  return { outcome: "unreachable", attempts };
}

/**
 * Evento de invalidacion (`POST /fesv/anulardte`). Mismo veredicto que la recepcion:
 * PROCESADO + sello vuelve efectiva la invalidacion. Sin reenvios a ciegas: una falla de
 * transporte queda `unreachable` y el evento (con su mismo codigo) se reintenta despues.
 */
export async function transmitInvalidation(input: Target & { version: number; documento: string }): Promise<DteReceptionResult> {
  const call = await mh(input, "/fesv/anulardte", post(input.token, {
    ambiente: ambienteOf(input.environment),
    idEnvio: 1,
    version: input.version,
    documento: input.documento,
  }));
  const verdict = call.kind === "answered" ? verdictOf(call.body) : null;
  if (!verdict || (call.kind === "answered" && call.status >= 500 && !verdict.estado)) {
    return { outcome: "unreachable", attempts: 1 };
  }
  return toResult(verdict, 1);
}

export type ContingencyEventResult = {
  outcome: "received" | "rejected" | "unreachable";
  estado?: string;
  selloRecibido?: string | null;
  mensaje?: string;
  observaciones?: string[];
};

/**
 * Evento de contingencia (`POST /fesv/contingencia`). `RECIBIDO` + sello autoriza a transmitir
 * los DTE emitidos durante la contingencia, uno a uno o por lote.
 */
export async function transmitContingencyEvent(input: Target & { nit: string; documento: string }): Promise<ContingencyEventResult> {
  const call = await mh(input, "/fesv/contingencia", post(input.token, { nit: input.nit, documento: input.documento }));
  const body = call.kind === "answered" ? asRecord(call.body) : null;
  const estado = text(body?.estado);
  if (!body || !estado) return { outcome: "unreachable" };
  const sello = body.selloRecibido;
  const selloRecibido = typeof sello === "string" && sello.trim() !== "" ? sello : null;
  return {
    outcome: estado === "RECIBIDO" && selloRecibido ? "received" : "rejected",
    estado,
    selloRecibido,
    mensaje: text(body.mensaje),
    observaciones: observacionesOf(body.observaciones),
  };
}

export type LotResult = {
  outcome: "received" | "rejected" | "unreachable";
  codigoLote?: string | null;
  estado?: string;
  descripcionMsg?: string;
};

/**
 * Lote de DTE firmados (`POST /fesv/recepcionlote`). Modelo asincrono: Hacienda devuelve un
 * `codigoLote` y los resultados por documento se consultan despues con `consultLot`.
 * Maximo 100 documentos por lote.
 */
export async function transmitLot(input: Target & {
  nitEmisor: string;
  /** UUID v4 en mayusculas. */
  idEnvio: string;
  /** Version del JSON Schema de lotes. */
  version: number;
  documentos: string[];
}): Promise<LotResult> {
  if (input.documentos.length < 1 || input.documentos.length > 100) {
    throw new RangeError("A DTE lot holds 1 to 100 documents");
  }
  const call = await mh(input, "/fesv/recepcionlote", post(input.token, {
    ambiente: ambienteOf(input.environment),
    idEnvio: input.idEnvio.toUpperCase(),
    version: input.version,
    nitEmisor: input.nitEmisor,
    documentos: input.documentos,
  }));
  const body = call.kind === "answered" ? asRecord(call.body) : null;
  if (!body) return { outcome: "unreachable" };
  const codigoLote = text(body.codigoLote) || null;
  return {
    outcome: codigoLote ? "received" : "rejected",
    codigoLote,
    estado: text(body.estado),
    descripcionMsg: text(body.descripcionMsg),
  };
}

/**
 * Resultado de un lote (`GET /fesv/recepcion/consultadtelote/{codigoLote}`): veredicto de cada
 * DTE por codigo de generacion. Null mientras Hacienda no responde o aun no lo proceso.
 */
export async function consultLot(input: Target & { codigoLote: string }): Promise<Map<string, DteReceptionResult> | null> {
  const call = await mh(input, `/fesv/recepcion/consultadtelote/${encodeURIComponent(input.codigoLote)}`, {
    method: "GET",
    headers: { "Content-Type": "application/json", Authorization: input.token },
  });
  if (call.kind !== "answered" || call.status < 200 || call.status >= 300) return null;
  const body = asRecord(call.body);
  if (!body || !(Array.isArray(body.procesados) || Array.isArray(body.rechazados))) return null;

  const results = new Map<string, DteReceptionResult>();
  for (const item of [...(Array.isArray(body.procesados) ? body.procesados : []), ...(Array.isArray(body.rechazados) ? body.rechazados : [])]) {
    const codigoGeneracion = text(asRecord(item)?.codigoGeneracion);
    const verdict = verdictOf(item);
    if (codigoGeneracion && verdict) results.set(codigoGeneracion.toUpperCase(), toResult(verdict, 1));
  }
  return results;
}
