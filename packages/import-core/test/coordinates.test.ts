import { describe, expect, it } from "vitest";
import {
  COORDINATE_REGIONS,
  CoordinateParseError,
  interpretCoordinates,
  parseCoordinate,
  parseCoordinatePair,
} from "../src/index.js";

describe("shared coordinate normalization", () => {
  it.each([
    ["39.7392", "latitude", 39.7392],
    ["104.9903 W", "longitude", -104.9903],
    ["39° 44.352′ N", "latitude", 39.7392],
    ["104° 59' 25.08\" W", "longitude", -104.9903],
    ["33° 51' 36\" S", "latitude", -33.86],
  ] as const)("normalizes %s", (value, axis, expected) => {
    expect(parseCoordinate(value, axis)).toBeCloseTo(expected, 6);
  });

  it("accepts explicitly ordered pasted and GeoJSON pairs", () => {
    const dms = parseCoordinatePair("39°44'21.12\"N, 104°59'25.08\"W");
    expect(dms.latitude).toBeCloseTo(39.7392, 8);
    expect(dms.longitude).toBeCloseTo(-104.9903, 8);
    expect(parseCoordinatePair("GeoJSON: -104.9903, 39.7392")).toEqual({
      latitude: 39.7392,
      longitude: -104.9903,
    });
    const reverseDms = parseCoordinatePair(`2°21'8"E 48°51'24"N`);
    expect(reverseDms.latitude).toBeCloseTo(48.856667, 6);
    expect(reverseDms.longitude).toBeCloseTo(2.352222, 6);
  });

  it.each([
    "39.7, -104.9",
    "-39 N",
    "+104 W",
    "12° 60' N",
  ])("rejects ambiguous or contradictory input %s", (value) => {
    // interpretCoordinates is the intentionally lenient direct-entry layer.
    expect(() =>
      value.includes(",")
        ? parseCoordinatePair(value)
        : parseCoordinate(value, value.includes("W") ? "longitude" : "latitude"),
    ).toThrow(CoordinateParseError);
  });

  const unitedStates = COORDINATE_REGIONS.find(({ id }) => id === "united-states");
  const europe = COORDINATE_REGIONS.find(({ id }) => id === "europe");
  const world = COORDINATE_REGIONS.find(({ id }) => id === "world");
  if (!unitedStates || !europe || !world)
    throw new Error("Coordinate region registry is incomplete");

  it.each([
    ["39.7392, -104.9903", 39.7392, -104.9903, []],
    ["-104.9903, 39.7392", 39.7392, -104.9903, ["order"]],
    ["39.7392, 104.9903", 39.7392, -104.9903, ["longitude-sign"]],
    ["104.9903 39.7392", 39.7392, -104.9903, ["order", "longitude-sign"]],
    ["40, 75", 40, -75, ["longitude-sign"]],
    ["+104.99, 39.74", 39.74, 104.99, ["order"]],
  ] as const)("interprets bare United States pair %s", (value, latitude, longitude, kinds) => {
    const result = interpretCoordinates(value, { region: unitedStates });
    expect(result.latitude).toBeCloseTo(latitude, 6);
    expect(result.longitude).toBeCloseTo(longitude, 6);
    expect(result.assumptions.map(({ kind }) => kind)).toEqual(kinds);
  });

  it("interprets unsigned symbol-bearing DMS pairs", () => {
    const result = interpretCoordinates(`39°44'21" 104°59'25"`, { region: unitedStates });
    expect(result.latitude).toBeCloseTo(39.7392, 4);
    expect(result.longitude).toBeCloseTo(-104.9903, 4);
    expect(result.assumptions.map(({ kind }) => kind)).toEqual(["longitude-sign"]);
  });

  it.each([
    `39°44'21.12"N, 104°59'25.08"W`,
    "GeoJSON: -104.9903, 39.7392",
    "lat: 40, lon: -75",
  ])("never infers explicit input %s", (value) => {
    expect(interpretCoordinates(value, { region: unitedStates }).assumptions).toEqual([]);
  });

  it("keeps alternates when both physical readings are valid", () => {
    expect(interpretCoordinates("40, 75", { region: unitedStates }).alternates).toEqual([
      { latitude: 40, longitude: 75 },
      { latitude: 75, longitude: 40 },
    ]);
    expect(interpretCoordinates("45, 8", { region: europe })).toMatchObject({
      latitude: 45,
      longitude: 8,
      alternates: [{ latitude: 8, longitude: 45 }],
    });
  });

  it("does not infer signs for the world region", () => {
    expect(interpretCoordinates("39.7, 104.9", { region: world })).toMatchObject({
      latitude: 39.7,
      longitude: 104.9,
    });
  });

  it("uses reference points to select order", () => {
    const result = interpretCoordinates("45, 40", {
      region: europe,
      referencePoints: [{ latitude: 40.1, longitude: 44.9 }],
    });
    expect(result).toMatchObject({ latitude: 40, longitude: 45 });
    expect(result.assumptions.map(({ kind }) => kind)).toContain("order");
  });

  it("ranks project references ahead of region sign inference", () => {
    expect(
      interpretCoordinates("20.5, 77.2", {
        region: unitedStates,
        referencePoints: [
          { latitude: 20, longitude: 77 },
          { latitude: 21, longitude: 78 },
        ],
      }),
    ).toMatchObject({ latitude: 20.5, longitude: 77.2, assumptions: [] });
  });

  it("does not flip a component with an explicit hemisphere", () => {
    expect(interpretCoordinates("8S, 100", { region: unitedStates })).toMatchObject({
      latitude: -8,
      longitude: 100,
      assumptions: [],
    });
  });

  it("caps compound inference while retaining it as an alternate", () => {
    const result = interpretCoordinates("70, 40", { region: unitedStates });
    expect(result).toMatchObject({ latitude: 70, longitude: 40, assumptions: [] });
    expect(result.alternates).toContainEqual({ latitude: 40, longitude: -70 });
  });

  it("does not reorder an explicit-sign latitude-first pair for region fit", () => {
    expect(interpretCoordinates("-8, 45", { region: europe })).toMatchObject({
      latitude: -8,
      longitude: 45,
      assumptions: [],
    });
  });

  it("treats reverse hemisphere order as explicit", () => {
    expect(interpretCoordinates(`2°21'8"E 48°51'24"N`, { region: unitedStates })).toMatchObject({
      assumptions: [],
      alternates: [],
    });
  });

  it.each([
    ["lat: 100, lon: 45", "latitude must be between"],
    ["95N, 100E", "latitude must be between"],
  ])("preserves the precise strict-parser error for %s", (value, message) => {
    expect(() => interpretCoordinates(value, { region: unitedStates })).toThrow(message);
  });

  it("rejects a typoed DMS precision symbol instead of mis-pairing it", () => {
    expect(() => interpretCoordinates("10° 20' 30°", { region: unitedStates })).toThrow(
      "Coordinate order is ambiguous",
    );
  });

  it("splits a space-separated mixed-precision DMS pair", () => {
    // The friction reported in #65: `40°30'` (degrees/minutes) and
    // `104°59'25"` (degrees/minutes/seconds) end on different symbols, so the
    // uniform-symbol split rejected them despite an unambiguous degree boundary.
    const result = interpretCoordinates(`40°30' 104°59'25"`, { region: unitedStates });
    expect(result.latitude).toBeCloseTo(40.5, 6);
    expect(result.longitude).toBeCloseTo(-104.990278, 6);
    expect(result.assumptions.map(({ kind }) => kind)).toEqual(["longitude-sign"]);
  });

  it.each([
    // Five numeric components cannot collapse into one coordinate, so the
    // degree-anchored boundary is safe regardless of which side is coarser.
    [`40°30' 104°59'25"`, 40.5, -104.990278],
    [`40°59'25" 104°30'`, 40.990278, -104.5],
  ] as const)("keeps mixed-precision order unambiguous for %s", (value, latitude, longitude) => {
    const result = interpretCoordinates(value, { region: unitedStates });
    expect(result.latitude).toBeCloseTo(latitude, 6);
    expect(result.longitude).toBeCloseTo(longitude, 6);
  });

  it("rejects a mixed-precision DMS pair that could read as one coordinate", () => {
    // `40°30' 50°` fits deg/min/sec (40°30'50") with in-range minutes and
    // seconds once the trailing ° is read as a typoed seconds symbol, so the
    // degree-anchored split must fail closed rather than pick a reading.
    expect(() => interpretCoordinates("40°30' 50°", { region: unitedStates })).toThrow(
      "Coordinate order is ambiguous",
    );
  });

  it("does not split a mixed-precision pair whose reading is out of range", () => {
    // `40°30' 104°59'25"` split leaves a longitude magnitude > 90 for the
    // reversed order, and never yields a latitude above 90; a genuinely
    // impossible pair still fails closed.
    expect(() => interpretCoordinates(`95°30' 104°59'25"`, { region: unitedStates })).toThrow(
      CoordinateParseError,
    );
  });

  it("rejects coordinate input past the length bound", () => {
    expect(() => interpretCoordinates(`${"1".repeat(200)}° 2°`, { region: unitedStates })).toThrow(
      "too long to parse",
    );
  });

  it("guards an unsigned integer decimal-comma value", () => {
    expect(() => interpretCoordinates("39,74", { region: unitedStates })).toThrow(
      "add a space after the comma",
    );
    expect(interpretCoordinates("39, 74", { region: unitedStates })).toMatchObject({
      latitude: 39,
      longitude: -74,
    });
  });

  it("rejects a pair when neither reading is physically valid", () => {
    expect(() => interpretCoordinates("95 100", { region: unitedStates })).toThrow(
      "Neither reading is a valid coordinate",
    );
  });
});
