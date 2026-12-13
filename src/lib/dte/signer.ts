import "server-only";
import { createSign } from "node:crypto";
import { assertCertificatePassword, parseDteCertificate } from "./certificate";
import { DteFirmadorError } from "./firmador";

/**
 * Firma dentro de la app, con el mismo resultado que el firmador oficial de Hacienda
 * (svfe-api-firmador v20260316), byte por byte. El firmador:
 *
 * 1. Valida la contrasena contra el certificado (SHA-512 en hex).
 * 2. Vuelve a serializar el `dteJson` con Jackson y su pretty printer por defecto.
 * 3. Firma ese texto con jose4j: JWS compacto, `{"alg":"RS512"}`, RSA PKCS#1 v1.5 + SHA-512.
 *
 * RS512 es determinista, asi que la misma entrada da el mismo JWS: la prueba de paridad
 * (`signer.parity.test.ts`) lo compara contra la imagen oficial.
 *
 * Los errores imitan los del firmador: 803 si la contrasena no corresponde, 809 si el NIT no
 * es el del certificado. Asi el resto del flujo no distingue quien firmo.
 */
export function signDteLocally(input: { nit: string; certPassword: string; certificate: string; dteJson: Record<string, unknown> }): string {
  let certificate;
  try {
    certificate = parseDteCertificate(input.certificate);
    assertCertificatePassword(certificate, input.certPassword);
  } catch {
    throw new DteFirmadorError("803", 200);
  }
  if (certificate.nit !== input.nit.replace(/\D/g, "")) throw new DteFirmadorError("809", 200);

  const header = base64url(JSON.stringify({ alg: "RS512" }));
  const payload = base64url(jacksonPretty(input.dteJson));
  const signer = createSign("RSA-SHA512");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(certificate.key).toString("base64url")}`;
}

const base64url = (text: string) => Buffer.from(text, "utf8").toString("base64url");

/**
 * `ObjectMapper().writer().withDefaultPrettyPrinter()` de Jackson 2.15: objetos con salto de
 * linea y dos espacios por nivel, `"clave" : valor`, arreglos en una linea (`[ a, b ]`) y
 * vacios como `{ }` y `[ ]`. Los arreglos no suman nivel de sangria.
 */
export function jacksonPretty(value: unknown, level = 0): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return javaNumber(value);
  if (typeof value === "string") return jacksonString(value);
  if (Array.isArray(value)) {
    if (!value.length) return "[ ]";
    return `[ ${value.map((item) => jacksonPretty(item, level)).join(", ")} ]`;
  }
  if (typeof value === "object") {
    // Igual que JSON.stringify: una propiedad undefined no existe.
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (!entries.length) return "{ }";
    const inner = "  ".repeat(level + 1);
    const body = entries.map(([key, item]) => `${inner}${jacksonString(key)} : ${jacksonPretty(item, level + 1)}`).join(",\n");
    return `{\n${body}\n${"  ".repeat(level)}}`;
  }
  throw new TypeError("value is not JSON");
}

/**
 * Como imprime Java el numero que Jackson leyo del JSON. Un entero queda `Integer` o `Long`
 * y sale tal cual. Uno con decimales queda `Double`: `Double.toString` (JDK 21, digitos mas
 * cortos, igual que JavaScript) usa notacion decimal entre 1e-3 y 1e7 y cientifica fuera,
 * con `E` y al menos un decimal en la mantisa (`1.0E-4`).
 */
export function javaNumber(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError("value is not JSON");
  if (Number.isInteger(value) && Math.abs(value) < 2 ** 63) return Object.is(value, -0) ? "0" : BigInt(value).toString();
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-3 && magnitude < 1e7) return String(value);
  const [mantissa, exponent] = value.toExponential().split("e");
  return `${mantissa.includes(".") ? mantissa : `${mantissa}.0`}E${Number(exponent)}`;
}

/** Jackson escapa comillas, barra invertida y controles; el resto (incluido no ASCII) va tal cual. */
function jacksonString(text: string): string {
  let out = '"';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (code < 0x20) {
      out += { 8: "\\b", 9: "\\t", 10: "\\n", 12: "\\f", 13: "\\r" }[code] ?? `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
    } else out += char;
  }
  return `${out}"`;
}
