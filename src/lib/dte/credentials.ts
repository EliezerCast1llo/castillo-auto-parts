import "server-only";
import { z } from "zod";
import { createSealedBox } from "../sealed-box";
import { dteError } from "./config";

/**
 * Credenciales del emisor ante Hacienda: la contrasena de la API (13 a 25 caracteres, se
 * cambia desde la consola de Hacienda) y la contrasena de la llave privada del certificado.
 * Se guardan selladas en `FiscalProfile.encryptedCredentials`; el certificado mismo nunca
 * pasa por la app.
 */
const KEY_ENV = "DTE_CREDENTIALS_KEY";
const PURPOSE = "dte:fiscal-credentials";
const schema = z.object({ apiPassword: z.string().min(1), certPassword: z.string().min(1) });
export type DteCredentials = z.infer<typeof schema>;

const box = createSealedBox(dteError);

export function sealDteCredentials(credentials: DteCredentials): string {
  return box.seal(schema.parse(credentials), KEY_ENV, PURPOSE);
}

export function unsealDteCredentials(sealed: string | null | undefined): DteCredentials {
  if (!sealed) throw dteError("CONFIG_MISSING");
  const parsed = schema.safeParse(box.unseal(sealed, KEY_ENV, PURPOSE));
  if (!parsed.success) throw dteError();
  return parsed.data;
}
