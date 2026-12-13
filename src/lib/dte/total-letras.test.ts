import { describe, expect, it } from "vitest";
import { totalEnLetras } from "./total-letras";

describe("totalEnLetras", () => {
  it.each([
    [0, "CERO 00/100 DÓLARES"],
    [5, "CERO 05/100 DÓLARES"],
    [100, "UNO 00/100 DÓLARES"],
    [12_550, "CIENTO VEINTICINCO 50/100 DÓLARES"],
    [10_000, "CIEN 00/100 DÓLARES"],
    [2_100, "VEINTIUNO 00/100 DÓLARES"],
    [3_199, "TREINTA Y UNO 99/100 DÓLARES"],
    [100_000, "MIL 00/100 DÓLARES"],
    [2_100_000, "VEINTIUN MIL 00/100 DÓLARES"],
    [10_100_000, "CIENTO UN MIL 00/100 DÓLARES"],
    [150_075, "MIL QUINIENTOS 75/100 DÓLARES"],
    [2_500_000, "VEINTICINCO MIL 00/100 DÓLARES"],
    [100_000_000, "UN MILLON DE 00/100 DÓLARES"],
    [100_000_100, "UN MILLON UNO 00/100 DÓLARES"],
    [234_567_891, "DOS MILLONES TRESCIENTOS CUARENTA Y CINCO MIL SEISCIENTOS SETENTA Y OCHO 91/100 DÓLARES"],
  ])("%i cents", (cents, words) => {
    expect(totalEnLetras(cents)).toBe(words);
  });

  it("rejects amounts that are not whole non-negative cents", () => {
    expect(() => totalEnLetras(-1)).toThrow(RangeError);
    expect(() => totalEnLetras(10.5)).toThrow(RangeError);
    expect(() => totalEnLetras(100_000_000_000)).toThrow(RangeError);
  });
});
