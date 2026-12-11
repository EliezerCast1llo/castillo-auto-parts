import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DteFirmadorError, signDte } from "./firmador";
import { stubFetch } from "./test-helpers";

const input = { nit: "06140101901010", certPassword: "clave-del-certificado", dteJson: { identificacion: { version: 2 } } };

beforeEach(() => { vi.stubEnv("DTE_FIRMADOR_URL", "http://localhost:8113"); vi.stubEnv("NODE_ENV", "test"); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("signDte", () => {
  it("posts the documented body and returns the JWS", async () => {
    const calls = stubFetch({ body: { status: "OK", body: "eyJhbGciOiJSUzUxMiJ9.e30.firma" } });
    expect(await signDte(input)).toBe("eyJhbGciOiJSUzUxMiJ9.e30.firma");
    expect(calls[0].url).toBe("http://localhost:8113/firmardocumento/");
    expect(calls[0].body).toEqual({ nit: input.nit, activo: true, passwordPri: input.certPassword, dteJson: input.dteJson });
    expect(calls[0].init.redirect).toBe("error");
  });

  it("reads the signer's error code from an HTTP 200", async () => {
    stubFetch({ body: { status: "ERROR", body: { codigo: "803", mensaje: "No existe llave publica para este nit" } } });
    await expect(signDte(input)).rejects.toMatchObject({ name: "DteFirmadorError", codigo: "803", code: "PROVIDER_REJECTED" });
  });

  it("does not accept an OK body on a server error as a signature", async () => {
    stubFetch({ status: 500, body: { status: "OK", body: "not-a-signature" } });
    await expect(signDte(input)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", httpStatus: 500 });
  });

  it("treats silence as unavailable and keeps the certificate password out of the error", async () => {
    stubFetch("network");
    const failure = await signDte(input).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DteFirmadorError);
    expect(failure).toMatchObject({ code: "PROVIDER_UNAVAILABLE", httpStatus: undefined });
    expect(JSON.stringify({ message: (failure as Error).message, ...(failure as object) })).not.toContain(input.certPassword);
  });
});
