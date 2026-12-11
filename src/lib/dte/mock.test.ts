import { afterEach, describe, expect, it, vi } from "vitest";
import { dteGateway } from "./gateway";
import { mockDteGateway, resetMockDte } from "./mock";

const CODE = "FF84E5DB-79C5-42CE-B415-EC510C53EFB5";
const doc = (descripcion = "Filtro de aceite") => ({ identificacion: { codigoGeneracion: CODE }, cuerpoDocumento: [{ descripcion }] });
const target = { environment: "test" as const, token: "Bearer mock-mh-token", nitEmisor: "06140101901010", tipoDte: "01", version: 2, codigoGeneracion: CODE };

afterEach(() => { resetMockDte(); vi.unstubAllEnvs(); });

describe("mock gateway", () => {
  it("is selected by DTE_MODE and refused in manual mode", async () => {
    await expect(dteGateway("manual")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    vi.stubEnv("DTE_MODE", "mock");
    // El simulador, con la guarda de login por delante.
    expect((await dteGateway()).transmit).toBe(mockDteGateway.transmit);
  });

  it("signs readably and seals the same document with the same seal", async () => {
    const gateway = await dteGateway("mock");
    const documento = await gateway.sign({ nit: target.nitEmisor, certPassword: "ok", dteJson: doc() });
    expect(JSON.parse(Buffer.from(documento.split(".")[1], "base64url").toString())).toEqual(doc());
    expect(await gateway.consult(target)).toBeNull();
    const first = await gateway.transmit({ ...target, documento });
    expect(first).toMatchObject({ outcome: "processed", estado: "PROCESADO" });
    expect((await gateway.transmit({ ...target, documento })).selloRecibido).toBe(first.selloRecibido);
    expect((await gateway.consult(target))?.selloRecibido).toBe(first.selloRecibido);
  });

  it("drives rejection, observations and outage through markers", async () => {
    const gateway = await dteGateway("mock");
    const send = async (descripcion: string) =>
      gateway.transmit({ ...target, documento: await gateway.sign({ nit: target.nitEmisor, certPassword: "ok", dteJson: doc(descripcion) }) });
    expect(await send("MOCK-RECHAZO")).toMatchObject({ outcome: "rejected", selloRecibido: null });
    expect(await send("MOCK-CAIDA")).toMatchObject({ outcome: "unreachable" });
    expect(await gateway.consult(target)).toBeNull();
    expect(await send("MOCK-OBSERVA")).toMatchObject({ outcome: "processed_with_observations" });
  });

  it("refuses bad credentials like the real services", async () => {
    const gateway = mockDteGateway;
    await expect(gateway.token({ environment: "test", nit: "x", apiPassword: "MOCK-BAD", revision: 0 })).rejects.toMatchObject({ code: "PROVIDER_REJECTED" });
    await expect(gateway.sign({ nit: "x", certPassword: "MOCK-BAD", dteJson: {} })).rejects.toMatchObject({ codigo: "803" });
  });
});
