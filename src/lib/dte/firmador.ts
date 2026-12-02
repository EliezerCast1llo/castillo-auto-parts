import "server-only";
import { OperationalError } from "../operational-error";
import { DTE_TIMEOUT_MS, firmadorUrl } from "./config";
import { asRecord, dteFetch } from "./http";

/**
 * Cliente del firmador oficial de Hacienda (svfe-api-firmador), que corre en nuestra
 * infraestructura. Convierte el JSON del DTE en el JWS que pide la recepcion.
 *
 * El firmador elige el certificado por `nit` (archivo `<NIT>.crt` montado en `/uploads`):
 * el NIT sale siempre del perfil fiscal, nunca de una peticion.
 *
 * Los errores viajan con HTTP 200 y `status: "ERROR"`. El codigo 803 ("No existe llave publica
 * para este nit") cubre dos casos indistinguibles desde aqui: contrasena del certificado
 * incorrecta o certificado ausente. El 809 es una solicitud incompleta o un NIT mal formado.
 */
export class DteFirmadorError extends OperationalError {
  constructor(readonly codigo: string | undefined, readonly httpStatus: number | undefined) {
    super(httpStatus === undefined || httpStatus >= 500 ? "PROVIDER_UNAVAILABLE" : "PROVIDER_REJECTED", "DTE signing failed.");
    this.name = "DteFirmadorError";
  }
}

export async function signDte(input: {
  nit: string;
  certPassword: string;
  dteJson: Record<string, unknown>;
}): Promise<string> {
  const call = await dteFetch(`${firmadorUrl()}/firmardocumento/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nit: input.nit, activo: true, passwordPri: input.certPassword, dteJson: input.dteJson }),
  }, DTE_TIMEOUT_MS.signing);
  // Sin respuesta: el firmador no dijo nada de este documento. Nunca es un rechazo.
  if (call.kind === "transport") throw new DteFirmadorError(undefined, undefined);

  const payload = asRecord(call.body);
  const ok = call.status >= 200 && call.status < 300;
  // Una firma exige 2xx Y cuerpo OK: un "OK" sobre un 5xx es una falla, no una firma.
  if (ok && payload?.status === "OK" && typeof payload.body === "string" && payload.body !== "") {
    return payload.body;
  }
  const codigo = asRecord(payload?.body)?.codigo;
  throw new DteFirmadorError(typeof codigo === "string" ? codigo : undefined, call.status);
}
