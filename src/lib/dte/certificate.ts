import "server-only";
import { createHash, createPrivateKey, timingSafeEqual, type KeyObject } from "node:crypto";
import { OperationalError } from "../operational-error";
import { createSealedBox } from "../sealed-box";
import { dteError } from "./config";

/**
 * Certificado de firma que entrega Hacienda (`<NIT>.crt`). No es un X.509: es el XML que el
 * firmador oficial lee con Jackson (`CertificadoMH`):
 *
 *   <CertificadoMH>
 *     <nit>06140101261010</nit>
 *     <privateKey>
 *       <encodied>MIIEv...</encodied>   llave privada PKCS#8 (DER) en base64
 *       <clave>9f86d0...</clave>        SHA-512 en hex de la contrasena de la llave
 *     </privateKey>
 *     ...
 *   </CertificadoMH>
 *
 * La llave viaja sin cifrar dentro del archivo: la contrasena solo se compara contra `clave`.
 * Por eso el archivo entero es el secreto. Se guarda sellado con `DTE_CREDENTIALS_KEY` en
 * `FiscalProfile.encryptedCertificate` y nunca vuelve al navegador.
 */
const KEY_ENV = "DTE_CREDENTIALS_KEY";
const PURPOSE = "dte:signing-certificate";
const MAX_BYTES = 64 * 1024;

const box = createSealedBox(dteError);

/** Archivo que no es un certificado de Hacienda, o contrasena que no le corresponde. */
export class DteCertificateError extends OperationalError {
  constructor(readonly reason: "malformed" | "password" | "nit") {
    super("PROVIDER_REJECTED", "DTE signing certificate rejected.");
    this.name = "DteCertificateError";
  }
}

export type DteCertificate = { nit: string; key: KeyObject; passwordHash: string };

function tag(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? match[1].trim() : null;
}

export function parseDteCertificate(xml: string): DteCertificate {
  if (xml.length > MAX_BYTES) throw new DteCertificateError("malformed");
  const nit = tag(xml, "nit")?.replace(/\D/g, "");
  const privateBlock = tag(xml, "privateKey");
  const encoded = privateBlock ? tag(privateBlock, "encodied") : null;
  const passwordHash = privateBlock ? tag(privateBlock, "clave")?.toLowerCase() : null;
  if (!nit || !encoded || !passwordHash || !/^[0-9a-f]{128}$/.test(passwordHash)) throw new DteCertificateError("malformed");
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: Buffer.from(encoded.replace(/\s/g, ""), "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new DteCertificateError("malformed");
  }
  if (key.asymmetricKeyType !== "rsa") throw new DteCertificateError("malformed");
  return { nit, key, passwordHash };
}

/** Igual que el firmador: SHA-512 de la contrasena, en hex, contra `clave`. */
export function assertCertificatePassword(certificate: DteCertificate, password: string): void {
  const given = Buffer.from(createHash("sha512").update(password, "utf8").digest("hex"));
  const expected = Buffer.from(certificate.passwordHash);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new DteCertificateError("password");
}

/**
 * Valida el archivo antes de guardarlo: que sea un certificado de Hacienda, del NIT del
 * emisor y que abra con la contrasena dada. Devuelve el XML sellado.
 */
export function sealDteCertificate(xml: string, expected: { nit: string; password: string }): string {
  const certificate = parseDteCertificate(xml);
  if (certificate.nit !== expected.nit.replace(/\D/g, "")) throw new DteCertificateError("nit");
  assertCertificatePassword(certificate, expected.password);
  return box.seal({ xml }, KEY_ENV, PURPOSE);
}

export function unsealDteCertificate(sealed: string): string {
  const opened = box.unseal(sealed, KEY_ENV, PURPOSE) as { xml?: unknown } | null;
  if (typeof opened?.xml !== "string") throw dteError();
  return opened.xml;
}
