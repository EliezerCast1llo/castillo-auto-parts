import "server-only";
import { createHash } from "node:crypto";
import { DteAuthError } from "./auth";
import { DteFirmadorError } from "./firmador";
import type { DteGateway } from "./gateway";
import { formatSvDateTime } from "./sv-time";
import type { DteReceptionResult } from "./transmit";

/**
 * Firmador y Hacienda simulados en proceso (`DTE_MODE=mock`): desarrollo local y E2E.
 * Nada de lo que produce es un documento fiscal.
 *
 * El "JWS" es `mock-jws.<base64url(json)>.mock-sig`, para que las pruebas puedan leer lo que
 * se firmo. Los modos de falla se piden con marcadores dentro del documento (por ejemplo en
 * la descripcion de un item o en el motivo de una invalidacion):
 *
 * - `MOCK-RECHAZO`: Hacienda rechaza (codigo 020, calculo incorrecto).
 * - `MOCK-OBSERVA`: sella con observaciones (codigo 002).
 * - `MOCK-CAIDA`: Hacienda no responde, ni a la recepcion ni a la consulta.
 *
 * `setMockDteOutage(true)` simula a Hacienda caida por completo, hasta apagarlo: sirve para
 * probar la contingencia de punta a punta.
 *
 * Una contrasena con `MOCK-BAD` es rechazada: por Hacienda al autenticar y por el firmador
 * con el codigo 803, igual que el real.
 */
const sealed = new Map<string, DteReceptionResult>();
let outage = false;

const sign = (dteJson: unknown) => `mock-jws.${Buffer.from(JSON.stringify(dteJson)).toString("base64url")}.mock-sig`;
const read = (documento: string) => {
  try { return Buffer.from(documento.split(".")[1] ?? "", "base64url").toString("utf8"); } catch { return ""; }
};
const seal = (codigo: string) => `MOCK${createHash("sha256").update(codigo).digest("hex").toUpperCase().slice(0, 36)}`;
const now = () => {
  const { fecEmi, horEmi } = formatSvDateTime(new Date());
  const [y, m, d] = fecEmi.split("-");
  return `${d}/${m}/${y} ${horEmi}`;
};

function receive(documento: string, codigoGeneracion: string): DteReceptionResult {
  const content = read(documento);
  if (outage || content.includes("MOCK-CAIDA")) return { outcome: "unreachable", attempts: 3 };
  if (content.includes("MOCK-RECHAZO")) {
    return {
      outcome: "rejected", estado: "RECHAZADO", selloRecibido: null, codigoMsg: "020",
      descripcionMsg: "CALCULO INCORRECTO (mock)", observaciones: ["[mock] documento marcado MOCK-RECHAZO"], attempts: 1,
    };
  }
  const key = codigoGeneracion.toUpperCase();
  const existing = sealed.get(key);
  if (existing) return existing;
  const observed = content.includes("MOCK-OBSERVA");
  const result: DteReceptionResult = {
    outcome: observed ? "processed_with_observations" : "processed",
    estado: "PROCESADO", selloRecibido: seal(key), codigoMsg: observed ? "002" : "001",
    descripcionMsg: observed ? "RECIBIDO CON OBSERVACIONES" : "RECIBIDO",
    observaciones: observed ? ["[mock] observacion de prueba"] : [], fhProcesamiento: now(), attempts: 1,
  };
  sealed.set(key, result);
  return result;
}

const codigoOf = (documento: string) => {
  try {
    const parsed = JSON.parse(read(documento)) as { identificacion?: { codigoGeneracion?: unknown } };
    return typeof parsed.identificacion?.codigoGeneracion === "string" ? parsed.identificacion.codigoGeneracion : "";
  } catch { return ""; }
};

export const mockDteGateway: DteGateway = {
  async token({ apiPassword }) {
    if (apiPassword.includes("MOCK-BAD")) throw new DteAuthError(401);
    return "Bearer mock-mh-token";
  },
  async sign({ certPassword, dteJson }) {
    if (certPassword.includes("MOCK-BAD")) throw new DteFirmadorError("803", 200);
    return sign(dteJson);
  },
  async transmit({ documento, codigoGeneracion }) {
    return receive(documento, codigoGeneracion);
  },
  async consult({ codigoGeneracion }) {
    return outage ? null : sealed.get(codigoGeneracion.toUpperCase()) ?? null;
  },
  async invalidate({ documento }) {
    return receive(documento, `INV-${codigoOf(documento)}`);
  },
  async contingencyEvent({ documento }) {
    if (outage || read(documento).includes("MOCK-CAIDA")) return { outcome: "unreachable" };
    if (read(documento).includes("MOCK-RECHAZO")) return { outcome: "rejected", estado: "RECHAZADO", selloRecibido: null, mensaje: "Evento rechazado (mock)", observaciones: [] };
    return { outcome: "received", estado: "RECIBIDO", selloRecibido: seal(`CONT-${codigoOf(documento)}`), mensaje: "Documento recibido (mock)", observaciones: [] };
  },
  async lot({ idEnvio, documentos }) {
    if (outage) return { outcome: "unreachable" };
    const codigoLote = crypto.randomUUID().toUpperCase();
    lots.set(codigoLote, documentos);
    return { outcome: "received", codigoLote, estado: "RECIBIDO", descripcionMsg: `LOTE RECIBIDO (mock ${idEnvio})` };
  },
  async consultLot({ codigoLote }) {
    const documentos = lots.get(codigoLote);
    if (!documentos || outage) return null;
    return new Map(documentos.map((documento) => {
      const codigo = codigoOf(documento).toUpperCase();
      return [codigo, receive(documento, codigo)];
    }));
  },
};
const lots = new Map<string, string[]>();

/** Solo para pruebas: Hacienda deja de responder (o vuelve). */
export function setMockDteOutage(down: boolean): void {
  outage = down;
}

/** Solo para pruebas: olvida lo sellado. */
export function resetMockDte(): void {
  outage = false;
  sealed.clear();
  lots.clear();
}
