import { describe, expect, it } from "vitest";
import { calculateGeodesic, MEAN_EARTH_RADIUS_METERS, RfValidationError } from "../src/index.js";

describe("calculateGeodesic", () => {
  it("matches the known New York to London great-circle solution", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 40.7128, longitudeDegrees: -74.006 },
      to: { latitudeDegrees: 51.5074, longitudeDegrees: -0.1278 },
      provenance: [{ sourceId: "fixture", sourceType: "measurement", name: "Test coordinates" }],
    });

    expect(result.value.distanceMeters / 1_000).toBeCloseTo(5_570.23, 1);
    expect(result.value.initialBearingDegrees).toBeCloseTo(51.21, 1);
    expect(result.value.finalBearingDegrees).toBeCloseTo(108.33, 1);
    expect(result.value.centralAngleRadians).toBeCloseTo(
      result.value.distanceMeters / MEAN_EARTH_RADIUS_METERS,
      12,
    );
    expect(result.warnings).toEqual([]);
  });

  it("returns zero distance and undefined bearings for coincident points", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 10, longitudeDegrees: 20 },
      to: { latitudeDegrees: 10, longitudeDegrees: 20 },
    });

    expect(result.value.distanceMeters).toBe(0);
    expect(result.value.initialBearingDegrees).toBeNull();
    expect(result.value.finalBearingDegrees).toBeNull();
    expect(result.warnings.map(({ code }) => code)).toEqual([
      "MISSING_PROVENANCE",
      "COINCIDENT_POINTS",
    ]);
  });

  it("recognizes antipodal points where bearing is not unique", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 0, longitudeDegrees: 0 },
      to: { latitudeDegrees: 0, longitudeDegrees: 180 },
    });

    expect(result.value.distanceMeters).toBeCloseTo(Math.PI * MEAN_EARTH_RADIUS_METERS, 6);
    expect(result.value.initialBearingDegrees).toBeNull();
    expect(result.warnings.some(({ code }) => code === "ANTIPODAL_POINTS")).toBe(true);
  });

  it("supports a caller-specified spherical radius", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 0, longitudeDegrees: 0 },
      to: { latitudeDegrees: 0, longitudeDegrees: 90 },
      earthRadiusMeters: 1,
    });

    expect(result.value.distanceMeters).toBeCloseTo(Math.PI / 2, 12);
    expect(result.value.initialBearingDegrees).toBeCloseTo(90, 12);
    expect(result.value.finalBearingDegrees).toBeCloseTo(90, 12);
  });

  it("takes the short great-circle route across the antimeridian", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 0, longitudeDegrees: 179 },
      to: { latitudeDegrees: 0, longitudeDegrees: -179 },
    });

    expect(result.value.centralAngleRadians).toBeCloseTo(Math.PI / 90, 12);
    expect(result.value.distanceMeters).toBeCloseTo((MEAN_EARTH_RADIUS_METERS * Math.PI) / 90, 6);
    expect(result.value.initialBearingDegrees).toBeCloseTo(90, 12);
    expect(result.value.finalBearingDegrees).toBeCloseTo(90, 12);
  });

  it("handles a great-circle route that crosses the north pole", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 80, longitudeDegrees: 0 },
      to: { latitudeDegrees: 80, longitudeDegrees: 180 },
    });

    expect(result.value.centralAngleRadians).toBeCloseTo(Math.PI / 9, 12);
    expect(result.value.distanceMeters).toBeCloseTo((MEAN_EARTH_RADIUS_METERS * Math.PI) / 9, 6);
    expect(result.value.initialBearingDegrees).toBeCloseTo(0, 12);
    expect(result.value.finalBearingDegrees).toBeCloseTo(180, 12);
  });

  it("records the spherical-versus-WGS84 distance error bound in its assumptions", () => {
    const result = calculateGeodesic({
      from: { latitudeDegrees: 0, longitudeDegrees: 0 },
      to: { latitudeDegrees: 0, longitudeDegrees: 1 },
    });

    expect(result.calculation.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("0.56%"),
        expect.stringContaining("0.3% typical"),
      ]),
    );
  });

  it("rejects all invalid coordinate fields in one typed error", () => {
    expect(() =>
      calculateGeodesic({
        from: { latitudeDegrees: 91, longitudeDegrees: -181 },
        to: { latitudeDegrees: Number.NaN, longitudeDegrees: Number.POSITIVE_INFINITY },
      }),
    ).toThrow(RfValidationError);

    try {
      calculateGeodesic({
        from: { latitudeDegrees: 91, longitudeDegrees: -181 },
        to: { latitudeDegrees: Number.NaN, longitudeDegrees: Number.POSITIVE_INFINITY },
      });
    } catch (error) {
      expect(error).toBeInstanceOf(RfValidationError);
      expect((error as RfValidationError).issues).toHaveLength(4);
    }
  });
});
