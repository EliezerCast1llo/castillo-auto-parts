import "server-only";
import { db } from "../db";
import { queueDteAlert } from "./alerts";
import { DteAuthError, getDteToken, type DteAuthInput } from "./auth";
import { dteError, dteMode, type DteMode } from "./config";
import { signDte } from "./firmador";
import { signDteLocally } from "./signer";
import {
  consultDte, consultLot, transmitContingencyEvent, transmitDte, transmitInvalidation, transmitLot,
} from "./transmit";

/**
 * Todo lo que la emision necesita del exterior: el firmador y la API de Hacienda.
 * `mh` usa los servicios reales; `mock` los simula en proceso. La logica de emision
 * (correlativos, estados, reintentos entre ejecuciones) no sabe cual tiene delante.
 */
export type DteSignInput = {
  nit: string;
  certPassword: string;
  /** XML del certificado de Hacienda. Con el, se firma en proceso; sin el, en el firmador. */
  certificate?: string | null;
  dteJson: Record<string, unknown>;
};

export interface DteGateway {
  token(input: DteAuthInput): Promise<string>;
  sign(input: DteSignInput): Promise<string>;
  transmit: typeof transmitDte;
  consult: typeof consultDte;
  invalidate: typeof transmitInvalidation;
  contingencyEvent: typeof transmitContingencyEvent;
  lot: typeof transmitLot;
  consultLot: typeof consultLot;
}

const mhGateway: DteGateway = {
  token: getDteToken,
  async sign({ certificate, ...input }) {
    return certificate ? signDteLocally({ ...input, certificate }) : signDte(input);
  },
  transmit: transmitDte,
  consult: consultDte,
  invalidate: transmitInvalidation,
  contingencyEvent: transmitContingencyEvent,
  lot: transmitLot,
  consultLot,
};

export async function dteGateway(mode: DteMode = dteMode()): Promise<DteGateway> {
  if (mode === "mh") return guardLogin(mhGateway);
  // Import diferido: el simulador no viaja en el camino de produccion.
  if (mode === "mock") return guardLogin((await import("./mock")).mockDteGateway);
  throw dteError();
}

/** Las credenciales de esta revision ya fueron rechazadas: no se vuelve a intentar. */
export class DteAuthPausedError extends DteAuthError {
  constructor() {
    super(401);
    this.name = "DteAuthPausedError";
  }
}

/**
 * Hacienda bloquea al usuario tras tres contrasenas incorrectas seguidas (Manual Tecnologico
 * v2.0, seccion 1.1). Un rechazo queda anotado contra la revision de las credenciales
 * (`FiscalProfile.authRejectedRevision`) y, hasta que se guarden credenciales nuevas, nadie
 * vuelve a intentar: ni el cron ni los pagos. Asi se gasta un intento fallido por revision.
 *
 * Una falla de red o un 5xx no es un rechazo y no pausa nada.
 */
function guardLogin(gateway: DteGateway): DteGateway {
  return {
    ...gateway,
    async token(input) {
      const profile = await db.fiscalProfile.findUnique({ where: { id: "default" }, select: { authRejectedRevision: true } });
      if (profile?.authRejectedRevision === input.revision) throw new DteAuthPausedError();
      try {
        return await gateway.token(input);
      } catch (error) {
        if (error instanceof DteAuthError && error.code === "PROVIDER_REJECTED") {
          await db.$transaction(async (tx) => {
            const paused = await tx.fiscalProfile.updateMany({
              where: { id: "default", credentialRevision: input.revision },
              data: { authRejectedRevision: input.revision, authRejectedAt: new Date() },
            });
            if (paused.count) {
              await queueDteAlert(tx, {
                id: `auth-rejected:${input.environment}:${input.revision}`, code: "AUTH_REJECTED",
                detail: "Los documentos quedan firmados y esperando. Guarde la contraseña correcta en el perfil fiscal.",
              });
            }
          });
        }
        throw error;
      }
    },
  };
}
