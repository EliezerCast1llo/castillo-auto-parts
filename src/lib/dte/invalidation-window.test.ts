import { describe, expect, it } from "vitest";
import { invalidationWindow, isSvBusinessDay } from "./invalidation-window";

const sv = (iso: string) => new Date(`${iso}-06:00`);

describe("invalidationWindow", () => {
  it("reproduces the examples in Hacienda's functional manual (section VII)", () => {
    // CCF sellado el 19 de marzo de 2026: hasta las 23:59:59 del 20 de abril de 2026.
    expect(invalidationWindow("03", sv("2026-03-19T07:30:00"), sv("2026-03-20T00:00:00"))?.deadline).toEqual(sv("2026-04-20T23:59:59"));
    // CCF sellado el 25 de abril de 2026: hasta el 15 de mayo de 2026.
    expect(invalidationWindow("03", sv("2026-04-25T00:30:00"), sv("2026-04-25T01:00:00"))?.deadline).toEqual(sv("2026-05-15T23:59:59"));
    // Factura sellada el 11-11-2025: hasta el 11-02-2026 a las 23:59:59.
    expect(invalidationWindow("01", sv("2025-11-11T07:30:00"), sv("2025-11-12T00:00:00"))?.deadline).toEqual(sv("2026-02-11T23:59:59"));
  });

  it("clamps three months to the end of a shorter month", () => {
    expect(invalidationWindow("01", sv("2026-11-30T10:00:00"), sv("2026-12-01T00:00:00"))?.deadline).toEqual(sv("2027-02-28T23:59:59"));
  });

  it("reports what is left and when it expired", () => {
    const sealed = sv("2025-11-11T07:30:00");
    expect(invalidationWindow("01", sealed, sv("2026-02-10T12:00:00"))).toMatchObject({ daysRemaining: 1, expired: false });
    expect(invalidationWindow("01", sealed, sv("2026-02-11T23:59:59"))).toMatchObject({ daysRemaining: 0, expired: false });
    expect(invalidationWindow("01", sealed, sv("2026-02-12T00:00:00"))).toMatchObject({ daysRemaining: 0, expired: true });
  });

  it("gives the same rule to credit notes and returns, and none to unknown types", () => {
    const sealed = sv("2026-04-25T00:30:00");
    const now = sv("2026-04-26T00:00:00");
    expect(invalidationWindow("05", sealed, now)?.deadline).toEqual(sv("2026-05-15T23:59:59"));
    expect(invalidationWindow("RETORNO", sealed, now)?.deadline).toEqual(sv("2026-05-15T23:59:59"));
    expect(invalidationWindow("99", sealed, now)).toBeNull();
    expect(invalidationWindow("01", null, now)).toBeNull();
  });

  it("knows the public administration calendar", () => {
    expect(isSvBusinessDay({ y: 2026, m: 4, d: 6 })).toBe(false); // Lunes de Pascua
    expect(isSvBusinessDay({ y: 2026, m: 4, d: 7 })).toBe(true);
    expect(isSvBusinessDay({ y: 2026, m: 8, d: 5 })).toBe(false);
    expect(isSvBusinessDay({ y: 2026, m: 12, d: 28 })).toBe(false);
    expect(isSvBusinessDay({ y: 2026, m: 12, d: 5 })).toBe(false); // sabado
    expect(isSvBusinessDay({ y: 2026, m: 12, d: 7 })).toBe(true);
  });
});
