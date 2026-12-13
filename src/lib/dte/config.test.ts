import { describe, expect, it } from "vitest";
import { ambienteOf, dteMode, firmadorUrl, mhBaseUrl } from "./config";

const code = (run: () => unknown) => {
  try { run(); } catch (error) { return (error as { code?: string }).code; }
  return "no error";
};

describe("dteMode", () => {
  it("defaults to manual and rejects unknown modes", () => {
    expect(dteMode({})).toBe("manual");
    expect(dteMode({ DTE_MODE: " MH " })).toBe("mh");
    expect(code(() => dteMode({ DTE_MODE: "provider" }))).toBe("CONFIG_INVALID");
  });

  it("never lets the simulator run in real production", () => {
    expect(dteMode({ DTE_MODE: "mock", NODE_ENV: "development" })).toBe("mock");
    expect(code(() => dteMode({ DTE_MODE: "mock", NODE_ENV: "production" }))).toBe("CONFIG_INVALID");
  });
});

describe("mhBaseUrl", () => {
  it("uses the official hosts", () => {
    expect(mhBaseUrl("test", {})).toBe("https://apitest.dtes.mh.gob.sv");
    expect(mhBaseUrl("production", { NODE_ENV: "production", DTE_PRODUCTION_ENABLED: "true" })).toBe("https://api.dtes.mh.gob.sv");
    expect(ambienteOf("test")).toBe("00");
    expect(ambienteOf("production")).toBe("01");
  });

  it("needs both keys to reach production", () => {
    expect(code(() => mhBaseUrl("production", { NODE_ENV: "production" }))).toBe("CONFIG_INVALID");
    expect(code(() => mhBaseUrl("production", { NODE_ENV: "development", DTE_PRODUCTION_ENABLED: "true" }))).toBe("CONFIG_INVALID");
  });
});

describe("firmadorUrl", () => {
  it("accepts https, the Railway private network and local development", () => {
    expect(firmadorUrl({ DTE_FIRMADOR_URL: "https://firmador.example.com/" })).toBe("https://firmador.example.com");
    expect(firmadorUrl({ NODE_ENV: "production", DTE_FIRMADOR_URL: "http://firmador.railway.internal:8113" })).toBe("http://firmador.railway.internal:8113");
    expect(firmadorUrl({ NODE_ENV: "development", DTE_FIRMADOR_URL: "http://localhost:8113" })).toBe("http://localhost:8113");
  });

  it("refuses plain http elsewhere, credentials in the URL and a missing value", () => {
    expect(code(() => firmadorUrl({}))).toBe("CONFIG_MISSING");
    expect(code(() => firmadorUrl({ NODE_ENV: "production", DTE_FIRMADOR_URL: "http://localhost:8113" }))).toBe("CONFIG_INVALID");
    expect(code(() => firmadorUrl({ DTE_FIRMADOR_URL: "http://firmador.example.com" }))).toBe("CONFIG_INVALID");
    expect(code(() => firmadorUrl({ DTE_FIRMADOR_URL: "https://user:pass@firmador.example.com" }))).toBe("CONFIG_INVALID");
    expect(code(() => firmadorUrl({ DTE_FIRMADOR_URL: "not a url" }))).toBe("CONFIG_INVALID");
  });
});
