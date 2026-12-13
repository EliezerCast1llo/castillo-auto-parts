import { describe, expect, it } from "vitest";
import { formatSvDateTime, parseMhDateTime } from "./sv-time";

describe("El Salvador time", () => {
  it("dates an evening sale on its local day, not the UTC one", () => {
    expect(formatSvDateTime(new Date("2026-12-03T03:15:09Z"))).toEqual({ fecEmi: "2026-12-02", horEmi: "21:15:09" });
    expect(formatSvDateTime(new Date("2027-01-01T05:59:59Z"))).toEqual({ fecEmi: "2026-12-31", horEmi: "23:59:59" });
  });

  it("reads Hacienda's processing timestamp as local time", () => {
    expect(parseMhDateTime("12/02/2026 13:29:04")?.toISOString()).toBe("2026-02-12T19:29:04.000Z");
    expect(parseMhDateTime("2026-02-12 13:29:04")).toBeNull();
    expect(parseMhDateTime(null)).toBeNull();
  });
});
