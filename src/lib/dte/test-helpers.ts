import { createHash, generateKeyPairSync } from "node:crypto";
import { vi } from "vitest";

type Reply = { status?: number; body?: unknown } | "network";

/** Sustituye `fetch` por una cola de respuestas y registra cada llamada. */
export function stubFetch(...replies: Reply[]) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const queue = [...replies];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    let body: unknown = init.body;
    if (typeof init.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    if (init.body instanceof URLSearchParams) body = Object.fromEntries(init.body);
    calls.push({ url: String(url), init, body });
    const reply = queue.shift() ?? "network";
    if (reply === "network") throw new TypeError("fetch failed");
    const payload = reply.body === undefined ? "" : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
    return new Response(payload, { status: reply.status ?? 200 });
  }));
  return calls;
}

/** Un certificado con la forma del que entrega Hacienda, con una llave de prueba. */
export function testCertificate(nit = "06140101261010", password = "Clave-Cert-01") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = (key: typeof privateKey | typeof publicKey) =>
    key.export({ format: "der", type: key.type === "private" ? "pkcs8" : "spki" }).toString("base64");
  const xml = `<CertificadoMH><_id>${nit}</_id><nit>${nit}</nit>`
    + `<publicKey><keyType>PUBLIC</keyType><algorithm>RSA</algorithm><encodied>${der(publicKey)}</encodied><format>X.509</format>`
    + `<clave>${createHash("sha512").update(password).digest("hex")}</clave></publicKey>`
    + `<privateKey><keyType>PRIVATE</keyType><algorithm>RSA</algorithm><encodied>${der(privateKey)}</encodied><format>PKCS#8</format>`
    + `<clave>${createHash("sha512").update(password).digest("hex")}</clave></privateKey>`
    + `<activo>true</activo></CertificadoMH>`;
  return { xml, publicKey, nit, password };
}
