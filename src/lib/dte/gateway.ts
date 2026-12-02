import "server-only";
import { getDteToken, type DteAuthInput } from "./auth";
import { dteError, dteMode, type DteMode } from "./config";
import { signDte } from "./firmador";
import {
  consultDte, consultLot, transmitContingencyEvent, transmitDte, transmitInvalidation, transmitLot,
} from "./transmit";

/**
 * Todo lo que la emision necesita del exterior: el firmador y la API de Hacienda.
 * `mh` usa los servicios reales; `mock` los simula en proceso. La logica de emision
 * (correlativos, estados, reintentos entre ejecuciones) no sabe cual tiene delante.
 */
export interface DteGateway {
  token(input: DteAuthInput): Promise<string>;
  sign: typeof signDte;
  transmit: typeof transmitDte;
  consult: typeof consultDte;
  invalidate: typeof transmitInvalidation;
  contingencyEvent: typeof transmitContingencyEvent;
  lot: typeof transmitLot;
  consultLot: typeof consultLot;
}

const mhGateway: DteGateway = {
  token: getDteToken,
  sign: signDte,
  transmit: transmitDte,
  consult: consultDte,
  invalidate: transmitInvalidation,
  contingencyEvent: transmitContingencyEvent,
  lot: transmitLot,
  consultLot,
};

export async function dteGateway(mode: DteMode = dteMode()): Promise<DteGateway> {
  if (mode === "mh") return mhGateway;
  // Import diferido: el simulador no viaja en el camino de produccion.
  if (mode === "mock") return (await import("./mock")).mockDteGateway;
  throw dteError();
}
