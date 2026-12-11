import { createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DteFirmadorError } from "./firmador";
import { javaNumber, jacksonPretty, signDteLocally } from "./signer";
import { testCertificate } from "./test-helpers";

describe("jacksonPretty", () => {
  it("prints like Jackson's default pretty printer", () => {
    expect(jacksonPretty({
      identificacion: { version: 2, ambiente: "00", fecEmi: "2026-12-03" },
      documentoRelacionado: null, otrosDocumentos: [], extension: {},
      cuerpoDocumento: [{ numItem: 1, tributos: ["20"] }, { numItem: 2, tributos: null }],
      resumen: { totalPagar: 29.48, montoGlobal: 0.0001, enLetras: "VEINTINUEVE 48/100 USD", ok: true },
    })).toBe(`{
  "identificacion" : {
    "version" : 2,
    "ambiente" : "00",
    "fecEmi" : "2026-12-03"
  },
  "documentoRelacionado" : null,
  "otrosDocumentos" : [ ],
  "extension" : { },
  "cuerpoDocumento" : [ {
    "numItem" : 1,
    "tributos" : [ "20" ]
  }, {
    "numItem" : 2,
    "tributos" : null
  } ],
  "resumen" : {
    "totalPagar" : 29.48,
    "montoGlobal" : 1.0E-4,
    "enLetras" : "VEINTINUEVE 48/100 USD",
    "ok" : true
  }
}`);
  });

  it("escapes strings the way Jackson does", () => {
    expect(jacksonPretty('Comillas " y \\ barra\nsalto\u0001 ñ / €')).toBe('"Comillas \\" y \\\\ barra\\nsalto\\u0001 ñ / €"');
  });

  it.each([
    [26, "26"], [0, "0"], [-0, "0"], [3.5, "3.5"], [0.13, "0.13"], [0.001, "0.001"], [0.00013, "1.3E-4"],
    [0.0001, "1.0E-4"], [9999999.5, "9999999.5"], [12345678.5, "1.23456785E7"], [2_147_483_648, "2147483648"],
  ])("prints %s as Java would read it from JSON: %s", (value, expected) => {
    expect(javaNumber(value)).toBe(expected);
  });
});

describe("signDteLocally", () => {
  const cert = testCertificate();
  const dteJson = { identificacion: { version: 2, codigoGeneracion: "412A16EF-A3C9-445A-9B13-3999CE86FC66" }, resumen: { totalPagar: 29.48 } };

  it("produces a compact RS512 JWS over the pretty-printed document", () => {
    const jws = signDteLocally({ nit: "0614-010126-101-0", certPassword: cert.password, certificate: cert.xml, dteJson });
    const [header, payload, signature] = jws.split(".");
    expect(Buffer.from(header, "base64url").toString()).toBe('{"alg":"RS512"}');
    expect(Buffer.from(payload, "base64url").toString()).toBe(jacksonPretty(dteJson));
    const verify = createVerify("RSA-SHA512");
    verify.update(`${header}.${payload}`);
    expect(verify.verify(cert.publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    // Determinista: misma entrada, misma firma.
    expect(signDteLocally({ nit: cert.nit, certPassword: cert.password, certificate: cert.xml, dteJson })).toBe(jws);
  });

  it("answers like the official firmador on a wrong password, a foreign NIT or a broken file", () => {
    const attempt = (overrides: Partial<Parameters<typeof signDteLocally>[0]>) => {
      try { signDteLocally({ nit: cert.nit, certPassword: cert.password, certificate: cert.xml, dteJson, ...overrides }); } catch (error) { return error; }
      return null;
    };
    expect(attempt({ certPassword: "otra" })).toMatchObject({ codigo: "803", code: "PROVIDER_REJECTED" });
    expect(attempt({ nit: "06140101261029" })).toMatchObject({ codigo: "809" });
    expect(attempt({ certificate: "<CertificadoMH/>" })).toBeInstanceOf(DteFirmadorError);
  });
});
