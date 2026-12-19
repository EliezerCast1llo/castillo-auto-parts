import { describe, expect, it } from "vitest";
import { isDemoMode, isLandingMode, sitePageExtensions } from "./site-mode";

describe("temporary landing route selection", () => {
  it.each([undefined, "", "store", "LANDING", "landing "])("preserves Next defaults for %s", (mode) => {
    expect(isLandingMode({ SITE_MODE: mode })).toBe(false);
    expect(sitePageExtensions({ SITE_MODE: mode })).toBeUndefined();
  });
  it("selects only landing routes and hooks with the exact opt-in", () => {
    expect(isLandingMode({ SITE_MODE: "landing" })).toBe(true);
    expect(sitePageExtensions({ SITE_MODE: "landing" })).toEqual(["landing.tsx", "landing.ts"]);
  });
});

describe("demo mode", () => {
  it("opts in only with the exact value and compiles the full store", () => {
    expect(isDemoMode({ SITE_MODE: "demo" })).toBe(true);
    expect(sitePageExtensions({ SITE_MODE: "demo" })).toBeUndefined();
  });
  it.each([undefined, "", "DEMO", "demo ", "catalog", "landing"])("does not enable demo for %s", (mode) => {
    expect(isDemoMode({ SITE_MODE: mode })).toBe(false);
  });
});
