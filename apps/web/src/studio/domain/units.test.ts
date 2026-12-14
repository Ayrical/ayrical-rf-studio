import { describe, expect, it } from "vitest";
import {
  crossSystemEcho,
  feetToMeters,
  formatDistance,
  formatLength,
  isMagnitudeSuspicious,
  lengthEntryValue,
  metersToFeet,
  parseLengthToMeters,
} from "./units";

describe("units — canonical SI conversions", () => {
  it("round-trips metres through feet without drift", () => {
    for (const meters of [0, 24.384, 36.576, 100, 2_230.7]) {
      expect(feetToMeters(metersToFeet(meters))).toBeCloseTo(meters, 9);
    }
  });

  it("uses the exact foot factor (a 30 m tower is NOT 98 ft rounded back to 29.9 m)", () => {
    // The bug this module exists to kill: 30 m -> round(98.4 ft) = 98 ft -> 29.87 m.
    // Storing SI means the model never sees that corrupted value.
    expect(metersToFeet(30)).toBeCloseTo(98.425, 3);
    expect(feetToMeters(98)).toBeCloseTo(29.87, 2);
    expect(feetToMeters(98)).not.toBeCloseTo(30, 2);
  });
});

describe("units — display formatting", () => {
  it("formats length per system, reproducing prior imperial read surfaces", () => {
    expect(formatLength(24.384, "metric")).toBe("24.4 m");
    expect(formatLength(24.384, "imperial")).toBe("80 ft"); // was structureHeightFt
    expect(formatLength(2_230, "imperial")).toBe("7,316 ft"); // was elevationFt (rounded)
  });

  it("formats distance as km/mi and matches the retired distanceMi rounding", () => {
    expect(formatDistance(17_400, "metric")).toBe("17.4 km");
    expect(formatDistance(950, "metric")).toBe("950 m");
    // 17_400 m * 0.000621371 = 10.81 mi -> one decimal, as distanceMi did.
    expect(formatDistance(17_400, "imperial")).toBe("10.8 mi");
  });
});

describe("units — unit-aware entry", () => {
  it("interprets a bare number in the field's system", () => {
    expect(parseLengthToMeters("30", "metric")).toEqual({
      ok: true,
      meters: 30,
      explicitUnit: false,
    });
    const imperial = parseLengthToMeters("100", "imperial");
    expect(imperial.ok && imperial.meters).toBeCloseTo(30.48, 2);
  });

  it("honours an explicit unit even against the field's system — the mix-up self-corrects", () => {
    // Typing "40 ft" into a metric field must convert, not store 40 m.
    const parsed = parseLengthToMeters("40 ft", "metric");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.meters).toBeCloseTo(12.192, 3);
      expect(parsed.explicitUnit).toBe(true);
    }
  });

  it("rejects non-numeric input", () => {
    expect(parseLengthToMeters("", "metric").ok).toBe(false);
    expect(parseLengthToMeters("tall", "metric").ok).toBe(false);
  });

  it("echoes the entered value in the other system", () => {
    expect(crossSystemEcho(30, "metric")).toBe("98.4 ft");
    expect(crossSystemEcho(12.192, "imperial")).toBe("12.2 m");
  });

  it("can seed a derived display value at an explicit honest precision", () => {
    expect(lengthEntryValue(1_672.854_858_398, "metric", 1)).toBe("1672.9");
    expect(lengthEntryValue(1_672.854_858_398, "imperial", 1)).toBe("5488.4");
    expect(lengthEntryValue(24.384_123_456, "metric")).toBe("24.384123456");
  });

  it("flags a ~3x magnitude jump as a likely ft/m mix-up, but not ordinary edits", () => {
    // 30 m mistakenly entered as 98 (feet) into a metre field ~= 3.27x.
    expect(isMagnitudeSuspicious(30, 98)).toBe(true);
    expect(isMagnitudeSuspicious(98, 30)).toBe(true);
    expect(isMagnitudeSuspicious(30, 33)).toBe(false);
    expect(isMagnitudeSuspicious(0, 40)).toBe(false);
  });
});
