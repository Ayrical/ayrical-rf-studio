import { haversineDistanceMeters } from "@ayrical-rf/map-core";
import { describe, expect, it } from "vitest";
import {
  BUNDLED_BASEMAP_DETAIL_MAX_ZOOM,
  buildRangeRings,
  bundledBasemapOutOfDetail,
  formatPathFurniture,
  planRangeRings,
  RANGE_RING_COUNT,
  rangeRingLabelAnchor,
} from "./mapReferenceFrame";

describe("range ring planning", () => {
  // The rings are a scale bar, so their radii must be numbers an engineer can
  // multiply by eye. A ring at 6.3 km is worse than no ring.
  it("picks round radii in the project's own unit system", () => {
    const metric = planRangeRings(48_000, "metric");
    expect(metric.map((ring) => ring.radiusMeters)).toEqual([10_000, 20_000, 30_000, 40_000]);
    expect(metric.map((ring) => ring.label)).toEqual(["10 km", "20 km", "30 km", "40 km"]);

    const imperial = planRangeRings(48_000, "imperial");
    expect(imperial.map((ring) => ring.label)).toEqual(["5 mi", "10 mi", "15 mi", "20 mi"]);
  });

  it("keeps the whole set inside the visible radius at every scale", () => {
    for (const radius of [400, 3_000, 25_000, 180_000, 2_400_000]) {
      const rings = planRangeRings(radius, "metric");
      expect(rings).toHaveLength(RANGE_RING_COUNT);
      expect(rings.at(-1)?.radiusMeters).toBeLessThanOrEqual(radius);
      // Evenly spaced: the ladder step repeats, so the rings read as a scale.
      const step = rings[0]?.radiusMeters ?? 0;
      expect(rings.map((ring) => ring.radiusMeters)).toEqual([1, 2, 3, 4].map((n) => n * step));
    }
  });

  it("saturates at the finest ladder step instead of inventing a radius", () => {
    const rings = planRangeRings(10, "metric");
    expect(rings[0]?.radiusMeters).toBe(25);
  });

  it("draws nothing for a degenerate camera", () => {
    expect(planRangeRings(0, "metric")).toEqual([]);
    expect(planRangeRings(Number.NaN, "metric")).toEqual([]);
  });
});

describe("range ring geometry", () => {
  // The whole point of geodesic rings: at 65°N a screen-space circle understates
  // the north–south extent by ~2.4x. Every vertex must be the labelled distance.
  it("puts every vertex at the labelled distance, at any latitude", () => {
    for (const latitude of [0, 39.73, 65, -48]) {
      const center = { longitude: -105.24, latitude };
      const collection = buildRangeRings(center, planRangeRings(48_000, "metric"));
      expect(collection.features).toHaveLength(RANGE_RING_COUNT);
      for (const feature of collection.features) {
        const radius = feature.properties.radiusMeters;
        for (const [longitude, latitudeDegrees] of feature.geometry.coordinates) {
          expect(
            haversineDistanceMeters(center, {
              longitude: longitude as number,
              latitude: latitudeDegrees as number,
            }),
          ).toBeCloseTo(radius, 3);
        }
      }
    }
  });

  it("closes each ring so the line has no seam", () => {
    const collection = buildRangeRings({ longitude: 10, latitude: 10 }, planRangeRings(4_000));
    for (const feature of collection.features) {
      const { coordinates } = feature.geometry;
      expect(coordinates[0]).toEqual(coordinates.at(-1));
    }
  });

  // A ring straddling ±180 that normalizes its longitudes draws as a horizontal
  // smear across the entire world instead of as a ring.
  it("keeps longitudes continuous across the antimeridian", () => {
    const collection = buildRangeRings({ longitude: 179.9, latitude: 0 }, [
      { radiusMeters: 50_000, label: "50 km" },
    ]);
    const longitudes = collection.features[0]?.geometry.coordinates.map(([lng]) => lng as number);
    expect(longitudes?.some((longitude) => longitude > 180)).toBe(true);
    expect(Math.max(...(longitudes ?? [])) - Math.min(...(longitudes ?? []))).toBeLessThan(2);
  });

  it("anchors each ring's label due north of the centre", () => {
    const center = { longitude: -105.24, latitude: 39.73 };
    const anchor = rangeRingLabelAnchor(center, 20_000);
    expect(anchor.longitude).toBeCloseTo(center.longitude, 9);
    expect(anchor.latitude).toBeGreaterThan(center.latitude);
    expect(haversineDistanceMeters(center, anchor)).toBeCloseTo(20_000, 3);
  });
});

describe("path furniture and basemap honesty", () => {
  it("states the same distance and bearing the inspector reports", () => {
    expect(formatPathFurniture(25_340, 53.7, "metric")).toBe("25.34 km · 53.7° true");
    expect(formatPathFurniture(25_340, 53.7, "imperial")).toBe("15.7 mi · 53.7° true");
  });

  // Antipodal / coincident endpoints have no defined bearing; the chip must drop
  // the field rather than print a fabricated 0°.
  it("omits an undefined bearing rather than inventing one", () => {
    expect(formatPathFurniture(1_200, null, "metric")).toBe("1.2 km");
  });

  it("flags only the bundled basemap, and only past its last detailed zoom", () => {
    expect(bundledBasemapOutOfDetail("offline", BUNDLED_BASEMAP_DETAIL_MAX_ZOOM)).toBe(false);
    expect(bundledBasemapOutOfDetail("offline", BUNDLED_BASEMAP_DETAIL_MAX_ZOOM + 0.1)).toBe(true);
    // Online basemaps carry detail at these zooms; the note would be a lie.
    expect(bundledBasemapOutOfDetail("topographic", 14)).toBe(false);
    expect(bundledBasemapOutOfDetail("offline", Number.NaN)).toBe(false);
  });
});
