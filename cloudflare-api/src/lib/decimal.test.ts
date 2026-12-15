import { describe, expect, it } from "vitest";
import {
  addDecimals,
  compareDecimals,
  fromMinorUnits,
  toMinorUnits,
} from "./decimal";

describe("exact decimal arithmetic", () => {
  it("parses and formats scaled values without floating point", () => {
    expect(toMinorUnits("1234.56", 2)).toBe(123456n);
    expect(fromMinorUnits(123456n, 2)).toBe("1234.56");
  });

  it("adds values exactly", () => {
    expect(addDecimals("0.10", "0.20", 2)).toBe("0.30");
    expect(addDecimals("999999999999.99", "0.01", 2)).toBe("1000000000000.00");
  });

  it("handles negative values and comparisons", () => {
    expect(addDecimals("-1.25", "0.50", 2)).toBe("-0.75");
    expect(compareDecimals("-0.01", "0.00", 2)).toBe(-1);
    expect(compareDecimals("1.20", "1.2", 2)).toBe(0);
  });

  it("rejects excess precision rather than silently rounding", () => {
    expect(() => toMinorUnits("1.001", 2)).toThrow(RangeError);
  });

  it("rejects malformed and unsafe scales", () => {
    expect(() => toMinorUnits("01.00", 2)).toThrow(TypeError);
    expect(() => toMinorUnits("1.00", -1)).toThrow(RangeError);
  });
});
