import { describe, expect, it } from "vitest";
import {
  interpolatePattern,
  parseAntennaPatternCsv,
  parseAntennaPatternJson,
  prepareAntennaPattern,
} from "../src/index.js";

const units = {
  angleUnit: "degrees" as const,
  valueUnit: "dB" as const,
  valueConvention: "attenuation" as const,
};

describe("antenna pattern CSV", () => {
  it("detects common shared-angle columns and converts attenuation to relative gain", () => {
    const result = parseAntennaPatternCsv(
      "angle_deg,azimuth_db,elevation_db\n0,0,0\n90,10,20\n180,30,40\n",
      units,
    );
    expect(result.accepted).toBe(true);
    expect(result.points).toContainEqual({ cut: "azimuth", angleDegrees: 90, relativeGainDb: -10 });
    expect(result.points).toContainEqual({
      cut: "elevation",
      angleDegrees: 180,
      relativeGainDb: -40,
    });
  });

  it("supports separate azimuth/elevation angles and radians", () => {
    const result = parseAntennaPatternCsv(
      "azimuth_deg,azimuth_db,elevation_deg,elevation_db\n-90,-3,6.283185307179586,2\n",
      { ...units, angleUnit: "radians", valueConvention: "relative-gain" },
    );
    expect(result.points[0]?.angleDegrees).toBeCloseTo(243.38, 1);
    expect(result.points[1]?.angleDegrees).toBeCloseTo(0, 10);
    expect(result.diagnostics.some(({ code }) => code === "NEGATIVE_ATTENUATION")).toBe(false);
  });

  it("normalizes angles before detecting duplicates", () => {
    const result = parseAntennaPatternCsv("angle,azimuth_db\n0,0\n360,1\n-360,2\n", units);
    expect(result.accepted).toBe(false);
    expect(result.points).toHaveLength(1);
    expect(
      result.diagnostics.filter(({ code }) => code === "DUPLICATE_PATTERN_ANGLE"),
    ).toHaveLength(2);
  });

  it.each([
    ["unrecognized columns", "x,y\n1,2\n", "PATTERN_COLUMNS_UNRECOGNIZED"],
    ["missing value", "angle,azimuth_db\n1,\n", "PATTERN_VALUE_INVALID"],
    ["non-finite value", "angle,azimuth_db\n1,Infinity\n", "PATTERN_VALUE_INVALID"],
    ["malformed quoting", 'angle,azimuth_db\n"1"junk,2\n', "PATTERN_CSV_MALFORMED"],
    ["column mismatch", "angle,azimuth_db\n1,2,3\n", "PATTERN_COLUMN_COUNT"],
  ])("rejects %s", (_name, csv, code) => {
    const result = parseAntennaPatternCsv(csv, units);
    expect(result.accepted).toBe(false);
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === code)).toBe(true);
  });

  it("bounds source size and row count", () => {
    expect(
      parseAntennaPatternCsv("angle,azimuth_db\n0,0", { ...units, maxCharacters: 5 }).diagnostics[0]
        ?.code,
    ).toBe("PATTERN_TOO_LARGE");
    expect(
      parseAntennaPatternCsv("angle,azimuth_db\n0,0\n1,1\n", {
        ...units,
        maxRows: 1,
      }).diagnostics.some(({ code }) => code === "PATTERN_TOO_MANY_ROWS"),
    ).toBe(true);
  });
});

describe("antenna pattern JSON", () => {
  it("requires explicit units and parses both cuts", () => {
    const result = parseAntennaPatternJson(
      JSON.stringify({
        angleUnit: "degrees",
        valueUnit: "dB",
        valueConvention: "relative-gain",
        azimuth: [
          { angle: 0, value: 0 },
          { angle: 90, value: -10 },
        ],
        elevation: [{ angle: 0, value: 0 }],
      }),
    );
    expect(result.accepted).toBe(true);
    expect(result.points).toHaveLength(3);
  });

  it.each([
    ["{", "PATTERN_JSON_INVALID"],
    ["[]", "PATTERN_JSON_SHAPE"],
    [JSON.stringify({ azimuth: [] }), "PATTERN_UNITS_REQUIRED"],
    [
      JSON.stringify({
        angleUnit: "degrees",
        valueUnit: "dB",
        valueConvention: "attenuation",
        azimuth: [{ angle: "x", value: 0 }],
      }),
      "PATTERN_VALUE_INVALID",
    ],
  ])("rejects adversarial or malformed JSON", (json, code) => {
    expect(
      parseAntennaPatternJson(json).diagnostics.some((diagnostic) => diagnostic.code === code),
    ).toBe(true);
  });
});

describe("pattern interpolation", () => {
  it("returns unknown for an absent manufacturer pattern instead of assuming omnidirectional gain", () => {
    expect(prepareAntennaPattern(undefined)).toBeNull();
    expect(interpolatePattern(undefined, "azimuth", 90)).toBeNull();
  });
  const points = [
    { cut: "azimuth" as const, angleDegrees: 0, relativeGainDb: 0 },
    { cut: "azimuth" as const, angleDegrees: 90, relativeGainDb: -10 },
  ];
  it("interpolates within and across the circular 360-degree boundary", () => {
    expect(interpolatePattern(points, "azimuth", 45)).toBeCloseTo(-5, 10);
    expect(interpolatePattern(points, "azimuth", 315)).toBeCloseTo(-1.6666667, 5);
    expect(interpolatePattern(points, "elevation", 0)).toBeNull();
  });
  it("rejects duplicate utility input", () => {
    expect(() =>
      interpolatePattern([...points, points[0] as (typeof points)[number]], "azimuth", 1),
    ).toThrow();
  });
});
