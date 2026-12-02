import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Cifrado autenticado (AES-256-GCM) para secretos de integraciones guardados en la base.
 * La llave sale de una variable de entorno de 32+ caracteres y de un `purpose`, que tambien
 * viaja como AAD: un valor sellado para un proposito no abre con otro.
 *
 * `fail` construye el error de cada integracion, para que ninguna filtre el de otra.
 */
export function createSealedBox(fail: (code: "CONFIG_MISSING" | "CONFIG_INVALID") => Error) {
  function key(name: string, purpose: string) {
    const secret = process.env[name];
    if (!secret || secret.length < 32) throw fail("CONFIG_MISSING");
    return createHash("sha256").update(`${purpose}\0${secret}`).digest();
  }
  function seal(value: unknown, name: string, purpose: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(name, purpose), iv);
    cipher.setAAD(Buffer.from(purpose));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }
  function unseal(value: string, name: string, purpose: string): unknown {
    try {
      if (value.length > 100_000) throw fail("CONFIG_INVALID");
      const bytes = Buffer.from(value, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key(name, purpose), bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(purpose));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    } catch { throw fail("CONFIG_INVALID"); }
  }
  return { seal, unseal };
}
