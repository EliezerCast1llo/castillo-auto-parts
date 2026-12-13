import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFetch } from "./test-helpers";
import { consultLot, transmitContingencyEvent, transmitDte, transmitInvalidation, transmitLot } from "./transmit";

const CODE = "FF84E5DB-79C5-42CE-B415-EC510C53EFB5";
const base = {
  environment: "test" as const, token: "Bearer t", nitEmisor: "06140101901010",
  tipoDte: "01", version: 2, codigoGeneracion: CODE.toLowerCase(), documento: "jws",
};
const sealed = {
  version: 2, ambiente: "00", versionApp: 2, estado: "PROCESADO", codigoGeneracion: CODE,
  selloRecibido: "20219E9D4DC0292F4681AD759B0B0F5CA99DC23G", fhProcesamiento: "12/02/2026 13:29:04",
  clasificaMsg: "10", codigoMsg: "001", descripcionMsg: "RECIBIDO", observaciones: ["", ""],
};
const rejected = {
  estado: "RECHAZADO", codigoGeneracion: CODE, selloRecibido: null, fhProcesamiento: null,
  codigoMsg: "020", descripcionMsg: "[resumen.totalPagar] CALCULO INCORRECTO", observaciones: null,
};

afterEach(() => vi.unstubAllGlobals());

describe("transmitDte", () => {
  it("sends the documented body, without a trailing slash, and reads a seal", async () => {
    const calls = stubFetch({ body: sealed });
    const result = await transmitDte(base);
    expect(result).toMatchObject({ outcome: "processed", selloRecibido: sealed.selloRecibido, attempts: 1, observaciones: [] });
    expect(calls[0].url).toBe("https://apitest.dtes.mh.gob.sv/fesv/recepciondte");
    expect(calls[0].body).toEqual({ ambiente: "00", idEnvio: 1, version: 2, tipoDte: "01", documento: "jws", codigoGeneracion: CODE });
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer t");
  });

  it("reports observations without losing the seal", async () => {
    stubFetch({ body: { ...sealed, codigoMsg: "002", observaciones: ["identificacion.fecEmi Difiere de la fecha de envio."] } });
    expect(await transmitDte(base)).toMatchObject({ outcome: "processed_with_observations", selloRecibido: sealed.selloRecibido });
  });

  it("never resends a rejection", async () => {
    const calls = stubFetch({ status: 400, body: rejected });
    expect(await transmitDte(base)).toMatchObject({ outcome: "rejected", codigoMsg: "020", attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  it("does not take PROCESADO without a seal as issued", async () => {
    stubFetch({ body: { ...sealed, selloRecibido: "  " } });
    expect(await transmitDte(base)).toMatchObject({ outcome: "rejected", selloRecibido: null });
  });

  it("consults before resending and stops when the document had landed", async () => {
    const calls = stubFetch("network", { body: sealed });
    expect(await transmitDte(base)).toMatchObject({ outcome: "processed", attempts: 1 });
    expect(calls.map((call) => call.url.split("/fesv/")[1])).toEqual(["recepciondte", "recepcion/consultadte"]);
    expect(calls[1].body).toEqual({ nitEmisor: base.nitEmisor, tdte: "01", codigoGeneracion: CODE });
  });

  it("resends at most twice, then reports unreachable", async () => {
    const calls = stubFetch();
    expect(await transmitDte(base)).toEqual({ outcome: "unreachable", attempts: 3 });
    expect(calls.filter((call) => call.url.endsWith("/recepciondte"))).toHaveLength(3);
    expect(calls.filter((call) => call.url.endsWith("/consultadte"))).toHaveLength(3);
  });

  it("treats a 5xx without a verdict as transport", async () => {
    const calls = stubFetch({ status: 502, body: "bad gateway" }, { status: 404, body: null }, { body: sealed });
    expect(await transmitDte(base)).toMatchObject({ outcome: "processed", attempts: 2 });
    expect(calls).toHaveLength(3);
  });

  it("refreshes a dead token once without spending a resend", async () => {
    const refreshToken = vi.fn(async () => "Bearer fresh");
    const calls = stubFetch({ status: 401, body: null }, { body: sealed });
    expect(await transmitDte({ ...base, refreshToken })).toMatchObject({ outcome: "processed", attempts: 1 });
    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(new Headers(calls[1].init.headers).get("authorization")).toBe("Bearer fresh");
  });

  it("gives up when a fresh token is refused too", async () => {
    const calls = stubFetch({ status: 401 }, { status: 401 });
    expect(await transmitDte({ ...base, refreshToken: async () => "Bearer fresh" })).toMatchObject({ outcome: "unreachable" });
    expect(calls).toHaveLength(2);
  });
});

describe("events", () => {
  it("transmits an invalidation with its schema version", async () => {
    const calls = stubFetch({ body: { ...sealed, descripcionMsg: "Invalidacion Recibida y Procesada", observaciones: null } });
    expect(await transmitInvalidation({ environment: "test", token: "Bearer t", version: 3, documento: "jws" }))
      .toMatchObject({ outcome: "processed" });
    expect(calls[0].url).toBe("https://apitest.dtes.mh.gob.sv/fesv/anulardte");
    expect(calls[0].body).toEqual({ ambiente: "00", idEnvio: 1, version: 3, documento: "jws" });
  });

  it("leaves an unanswered invalidation as unreachable", async () => {
    stubFetch("network");
    expect(await transmitInvalidation({ environment: "test", token: "Bearer t", version: 3, documento: "jws" }))
      .toEqual({ outcome: "unreachable", attempts: 1 });
  });

  it("reads the contingency event seal", async () => {
    const calls = stubFetch({ body: { estado: "RECIBIDO", fechaHora: "23/03/2021 10:09:18", mensaje: "Documento recibido", selloRecibido: "2021ABC", observaciones: [] } });
    expect(await transmitContingencyEvent({ environment: "test", token: "Bearer t", nit: "06140101901010", documento: "jws" }))
      .toMatchObject({ outcome: "received", selloRecibido: "2021ABC" });
    expect(calls[0].body).toEqual({ nit: "06140101901010", documento: "jws" });
    stubFetch({ body: { estado: "RECHAZADO", mensaje: "Validaciones no superadas", selloRecibido: null, observaciones: ["OBSERVACION 1"] } });
    expect(await transmitContingencyEvent({ environment: "test", token: "Bearer t", nit: "06140101901010", documento: "jws" }))
      .toMatchObject({ outcome: "rejected", observaciones: ["OBSERVACION 1"] });
  });

  it("sends a lot and reads each document's verdict", async () => {
    const calls = stubFetch(
      { body: { estado: "RECIBIDO", idEnvio: "X", codigoLote: "C86DD410-8BD7-48D3-8908-61B8C46AFE33", descripcionMsg: "LOTE RECIBIDO" } },
      { body: { procesados: [sealed], rechazados: [{ ...rejected, codigoGeneracion: "3eb5a0fc-4562-4c1d-a61b-b1fc17f30a30" }] } },
    );
    const lot = await transmitLot({ environment: "test", token: "Bearer t", nitEmisor: "06140101901010", idEnvio: "ec1c165d-de8e-4bdd-b815-a057a92a795f", version: 1, documentos: ["a", "b"] });
    expect(lot).toMatchObject({ outcome: "received", codigoLote: "C86DD410-8BD7-48D3-8908-61B8C46AFE33" });
    expect(calls[0].url).toBe("https://apitest.dtes.mh.gob.sv/fesv/recepcionlote");
    expect((calls[0].body as { idEnvio: string }).idEnvio).toBe("EC1C165D-DE8E-4BDD-B815-A057A92A795F");
    const results = await consultLot({ environment: "test", token: "Bearer t", codigoLote: lot.codigoLote! });
    expect(calls[1].init.method).toBe("GET");
    expect(results?.get(CODE)).toMatchObject({ outcome: "processed" });
    expect(results?.get("3EB5A0FC-4562-4C1D-A61B-B1FC17F30A30")).toMatchObject({ outcome: "rejected" });
  });

  it("refuses an empty or oversized lot before calling Hacienda", async () => {
    const calls = stubFetch();
    const lot = { environment: "test" as const, token: "Bearer t", nitEmisor: "x", idEnvio: "x", version: 1 };
    await expect(transmitLot({ ...lot, documentos: [] })).rejects.toThrow(RangeError);
    await expect(transmitLot({ ...lot, documentos: Array(101).fill("a") })).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });
});
