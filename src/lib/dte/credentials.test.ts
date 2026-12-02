import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealDteCredentials, unsealDteCredentials } from "./credentials";

const credentials = { apiPassword: "Contrasena-Api-01!", certPassword: "clave-del-certificado" };

beforeEach(() => vi.stubEnv("DTE_CREDENTIALS_KEY", "k".repeat(32)));
afterEach(() => vi.unstubAllEnvs());

describe("fiscal credentials", () => {
  it("round-trips through an opaque value", () => {
    const sealed = sealDteCredentials(credentials);
    expect(sealed).not.toContain(credentials.apiPassword);
    expect(sealDteCredentials(credentials)).not.toBe(sealed);
    expect(unsealDteCredentials(sealed)).toEqual(credentials);
  });

  it("fails closed on a missing value, a wrong key or tampering", () => {
    const sealed = sealDteCredentials(credentials);
    expect(() => unsealDteCredentials(null)).toThrow(expect.objectContaining({ code: "CONFIG_MISSING" }));
    expect(() => unsealDteCredentials(`${sealed.slice(0, -2)}AA`)).toThrow(expect.objectContaining({ code: "CONFIG_INVALID" }));
    vi.stubEnv("DTE_CREDENTIALS_KEY", "z".repeat(32));
    expect(() => unsealDteCredentials(sealed)).toThrow(expect.objectContaining({ code: "CONFIG_INVALID" }));
    vi.stubEnv("DTE_CREDENTIALS_KEY", "short");
    expect(() => sealDteCredentials(credentials)).toThrow(expect.objectContaining({ code: "CONFIG_MISSING" }));
  });
});
