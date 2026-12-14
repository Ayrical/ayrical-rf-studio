import { describe, expect, it } from "vitest";
import {
  assertWgs84BoundingBox,
  assertWgs84Polygon,
  bboxContainsPosition,
  bboxCrossesAntimeridian,
  coverageContainsPosition,
  haversineDistanceMeters,
  interpolateWgs84,
  longitudeSpanDegrees,
  normalizeLongitude,
  sphericalDestination,
  sphericalGeodesic,
} from "../src/index.js";

describe("WGS84 geometry", () => {
  it("validates ordinary and antimeridian bounding boxes", () => {
    const crossing = { type: "bbox" as const, west: 170, south: -10, east: -170, north: 10 };
    expect(() => assertWgs84BoundingBox(crossing)).not.toThrow();
    expect(bboxCrossesAntimeridian(crossing)).toBe(true);
    expect(longitudeSpanDegrees(crossing)).toBe(20);
    expect(bboxContainsPosition(crossing, { longitude: 179, latitude: 0 })).toBe(true);
    expect(bboxContainsPosition(crossing, { longitude: -179, latitude: 0 })).toBe(true);
    expect(bboxContainsPosition(crossing, { longitude: 0, latitude: 0 })).toBe(false);
  });

  it("rejects ambiguous, inverted, non-finite, and out-of-domain boxes", () => {
    expect(() =>
      assertWgs84BoundingBox({ type: "bbox", west: 0, south: 0, east: 0, north: 1 }),
    ).toThrow(/west and east/);
    expect(() =>
      assertWgs84BoundingBox({ type: "bbox", west: 0, south: 2, east: 1, north: 1 }),
    ).toThrow(/south/);
    expect(() =>
      assertWgs84BoundingBox({ type: "bbox", west: -181, south: 0, east: 1, north: 1 }),
    ).toThrow(/longitude/);
    expect(() =>
      assertWgs84BoundingBox({ type: "bbox", west: 0, south: 0, east: 1, north: Number.NaN }),
    ).toThrow(/finite/);
  });

  it("rejects equivalent antimeridian endpoints before they become zero- or full-world spans", () => {
    const equivalentMeridianBoxes = [
      { type: "bbox" as const, west: 180, south: -1, east: -180, north: 1 },
      { type: "bbox" as const, west: -180, south: -1, east: 180, north: 1 },
    ];

    for (const box of equivalentMeridianBoxes) {
      expect(() => assertWgs84BoundingBox(box)).toThrow(/west and east/);
      expect(() => longitudeSpanDegrees(box)).toThrow(/west and east/);
    }
  });

  it("handles antimeridian polygons and holes", () => {
    const polygon = {
      type: "polygon" as const,
      rings: [
        [
          { longitude: 179, latitude: 10 },
          { longitude: -179, latitude: 10 },
          { longitude: -179, latitude: 20 },
          { longitude: 179, latitude: 20 },
          { longitude: 179, latitude: 10 },
        ],
        [
          { longitude: 179.4, latitude: 14 },
          { longitude: -179.4, latitude: 14 },
          { longitude: -179.4, latitude: 16 },
          { longitude: 179.4, latitude: 16 },
          { longitude: 179.4, latitude: 14 },
        ],
      ],
    };
    expect(() => assertWgs84Polygon(polygon)).not.toThrow();
    expect(coverageContainsPosition(polygon, { longitude: 179.2, latitude: 12 })).toBe(true);
    expect(coverageContainsPosition(polygon, { longitude: -179.8, latitude: 15 })).toBe(false);
    expect(coverageContainsPosition(polygon, { longitude: 0, latitude: 15 })).toBe(false);
  });

  it("keeps narrow antimeridian polygons from containing their opposite side of Earth", () => {
    const polygon = {
      type: "polygon" as const,
      rings: [
        [
          { longitude: 179, latitude: -1 },
          { longitude: -179, latitude: -1 },
          { longitude: -179, latitude: 1 },
          { longitude: 179, latitude: 1 },
          { longitude: 179, latitude: -1 },
        ],
      ],
    };

    expect(coverageContainsPosition(polygon, { longitude: 180, latitude: 0 })).toBe(true);
    expect(coverageContainsPosition(polygon, { longitude: 179.5, latitude: 0 })).toBe(true);
    expect(coverageContainsPosition(polygon, { longitude: 0, latitude: 0 })).toBe(false);
    expect(coverageContainsPosition(polygon, { longitude: 90, latitude: 0 })).toBe(false);
    expect(coverageContainsPosition(polygon, { longitude: 120, latitude: 0 })).toBe(false);
  });

  it("rejects open and degenerate polygon rings", () => {
    expect(() =>
      assertWgs84Polygon({
        type: "polygon",
        rings: [
          [
            { longitude: 0, latitude: 0 },
            { longitude: 1, latitude: 0 },
            { longitude: 1, latitude: 1 },
            { longitude: 0, latitude: 1 },
          ],
        ],
      }),
    ).toThrow(/closed/);
  });

  it("interpolates across the antimeridian using the short direction", () => {
    expect(
      interpolateWgs84({ longitude: 179, latitude: 0 }, { longitude: -179, latitude: 0 }, 0.5),
    ).toEqual({ longitude: 180, latitude: 0 });
    expect(
      haversineDistanceMeters({ longitude: 179, latitude: 0 }, { longitude: -179, latitude: 0 }),
    ).toBeCloseTo(222_390, -2);
    expect(normalizeLongitude(540)).toBe(180);
  });

  it("uses spherical interpolation rather than latitude/longitude chords", () => {
    const start = { longitude: -4, latitude: 60 };
    const end = { longitude: 4, latitude: 60 };
    const midpoint = interpolateWgs84(start, end, 0.5);
    expect(midpoint.latitude).toBeCloseTo(60.060472, 5);
    expect(midpoint.longitude).toBeCloseTo(0, 10);
    expect(sphericalGeodesic(start, midpoint).distanceMeters).toBeCloseTo(
      sphericalGeodesic(start, end).distanceMeters / 2,
      6,
    );
  });

  // Range rings on the map are drawn with sphericalDestination and are read as
  // engineering distances. If the forward solution disagreed with the inverse one
  // the RF path reports, a ring labelled "10 km" would not be 10 km.
  it("inverts sphericalGeodesic for every bearing", () => {
    const start = { longitude: -105.237, latitude: 39.732 };
    for (let bearing = 0; bearing < 360; bearing += 15) {
      const end = sphericalDestination(start, bearing, 25_000);
      const inverse = sphericalGeodesic(start, end);
      expect(inverse.distanceMeters).toBeCloseTo(25_000, 6);
      expect(inverse.initialBearingDegrees ?? -1).toBeCloseTo(bearing, 9);
    }
  });

  // A screen-space circle would give equal longitude and latitude deltas. On the
  // sphere the east/west delta grows as 1/cos(latitude): at 70°N a 100 km ring is
  // ~2.9x wider in longitude than it is tall in latitude.
  it("widens a constant-distance ring in longitude with latitude", () => {
    const pole = { longitude: 0, latitude: 70 };
    const north = sphericalDestination(pole, 0, 100_000);
    const east = sphericalDestination(pole, 90, 100_000);
    expect(north.latitude - pole.latitude).toBeCloseTo(0.8993, 3);
    expect(east.longitude - pole.longitude).toBeCloseTo(2.6278, 3);
    expect(east.longitude / (north.latitude - pole.latitude)).toBeGreaterThan(2.5);
  });

  it("rejects impossible forward-geodesic inputs and short-circuits zero distance", () => {
    const start = { longitude: 10, latitude: 10 };
    expect(sphericalDestination(start, 42, 0)).toEqual(start);
    expect(() => sphericalDestination(start, 42, -1)).toThrow(RangeError);
    expect(() => sphericalDestination(start, Number.NaN, 10)).toThrow(RangeError);
    // Crossing the antimeridian must stay a valid WGS84 longitude.
    const wrapped = sphericalDestination({ longitude: 179.9, latitude: 0 }, 90, 50_000);
    expect(wrapped.longitude).toBeLessThan(0);
    expect(wrapped.longitude).toBeGreaterThan(-180);
  });

  it("holds longitude-span and containment invariants over deterministic generated boxes", () => {
    let seed = 0x12345678;
    const random = () => {
      seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    for (let index = 0; index < 500; index++) {
      const west = random() * 360 - 180;
      let east = random() * 360 - 180;
      if (east === west) east = normalizeLongitude(east + 1);
      const south = random() * 160 - 80;
      const north = south + random() * (90 - south) + Number.EPSILON;
      const box = { type: "bbox" as const, west, south, east, north: Math.min(90, north) };
      assertWgs84BoundingBox(box);
      expect(longitudeSpanDegrees(box)).toBeGreaterThan(0);
      expect(longitudeSpanDegrees(box)).toBeLessThan(360);
      expect(bboxContainsPosition(box, { longitude: west, latitude: south })).toBe(true);
    }
  });
});
