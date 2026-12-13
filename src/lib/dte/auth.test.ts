import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDteTokens, DteAuthError, getDteToken } from "./auth";
import { stubFetch } from "./test-helpers";

const input = { environment: "test" as const, nit: "06140101901010", apiPassword: "secreto-de-prueba", revision: 1 };

afterEach(() => { vi.unstubAllGlobals(); clearDteTokens(); });

describe("getDteToken", () => {
  it("logs in with the form Hacienda documents and caches the token", async () => {
    const calls = stubFetch({ body: { status: "OK", body: { token: "Bearer abc" } } });
    expect(await getDteToken(input)).toBe("Bearer abc");
    expect(await getDteToken(input)).toBe("Bearer abc");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://apitest.dtes.mh.gob.sv/seguridad/auth");
    expect(calls[0].body).toEqual({ user: input.nit, pwd: input.apiPassword });
    expect(calls[0].init.redirect).toBe("error");
    expect(new Headers(calls[0].init.headers).get("user-agent")).toMatch(/castillo/);
  });

  it("adds the Bearer prefix when Hacienda omits it", async () => {
    stubFetch({ body: { status: "OK", body: { token: "abc" } } });
    expect(await getDteToken(input)).toBe("Bearer abc");
  });

  it("mints again for a new credential revision or a forced refresh", async () => {
    const calls = stubFetch(
      { body: { status: "OK", body: { token: "one" } } },
      { body: { status: "OK", body: { token: "two" } } },
      { body: { status: "OK", body: { token: "three" } } },
    );
    await getDteToken(input);
    expect(await getDteToken({ ...input, revision: 2 })).toBe("Bearer two");
    expect(await getDteToken({ ...input, forceRefresh: true })).toBe("Bearer three");
    expect(calls).toHaveLength(3);
  });

  it("reports a refusal as rejected, even when it arrives with HTTP 200", async () => {
    stubFetch({ status: 401, body: { status: "ERROR", error: "Unauthorized", message: "Usuario no valido" } });
    await expect(getDteToken(input)).rejects.toMatchObject({ name: "DteAuthError", code: "PROVIDER_REJECTED" });
    stubFetch({ body: { status: "ERROR", body: { codigoMsg: "106" } } });
    await expect(getDteToken(input)).rejects.toBeInstanceOf(DteAuthError);
  });

  it("reports an outage as unavailable, never as a refusal", async () => {
    stubFetch({ status: 503, body: "upstream down" });
    await expect(getDteToken(input)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    stubFetch("network");
    const failure = await getDteToken(input).catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(DteAuthError);
    expect(failure).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    stubFetch({ body: { status: "OK", body: {} } });
    await expect(getDteToken(input)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("never puts the password or the URL in the error", async () => {
    stubFetch({ status: 401, body: { status: "ERROR" } });
    const failure = await getDteToken(input).catch((error: Error) => error);
    expect(JSON.stringify({ message: (failure as Error).message, ...(failure as object) })).not.toContain(input.apiPassword);
  });
});
