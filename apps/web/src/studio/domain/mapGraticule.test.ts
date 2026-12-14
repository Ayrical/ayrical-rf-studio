import { describe, expect, it } from "vitest";
import {
  buildGraticule,
  formatLatitudeLabel,
  formatLongitudeLabel,
  graticuleSpacingDegrees,
} from "./mapGraticule";

describe("map graticule", () => {
  it("widens the grid at world view and tightens it when zoomed in", () => {
    const world = graticuleSpacingDegrees({ west: -180, south: -80, east: 180, north: 80 }, 1);
    const close = graticuleSpacingDegrees(
      { west: -105.1, south: 39.7, east: -104.9, north: 39.9 },
      12,
    );
    expect(world).toBe(10);
    expect(close).toBeLessThanOrEqual(0.5);
    expect(close).toBeGreaterThan(0);
  });

  it("labels coordinates with hemispheres and spacing-appropriate precision", () => {
    expect(formatLongitudeLabel(-105, 1)).toBe("105° W");
    expect(formatLatitudeLabel(39.5, 0.5)).toBe("39.5° N");
    expect(formatLatitudeLabel(-33.75, 0.25)).toBe("33.75° S");
    expect(formatLongitudeLabel(-105.025, 0.025)).toBe("105.025° W");
  });

  it("keeps selecting labeled grid tiers at street-level spans", () => {
    expect(
      graticuleSpacingDegrees({ west: -105.012, south: 39.731, east: -104.988, north: 39.749 }, 14),
    ).toBe(0.0025);
    const result = buildGraticule(
      { west: -105.012, south: 39.731, east: -104.988, north: 39.749 },
      14,
    );
    expect(result.labels.some(({ axis }) => axis === "meridian")).toBe(true);
    expect(result.labels.some(({ axis }) => axis === "parallel")).toBe(true);

    const street = buildGraticule(
      { west: -105.0003, south: 39.739, east: -104.9997, north: 39.7395 },
      18,
    );
    expect(street.spacingDegrees).toBe(0.00005);
    expect(street.labels.some(({ axis }) => axis === "meridian")).toBe(true);
  });

  it("builds a straight lat/lon grid with one label per line at grid multiples", () => {
    // A 40° span selects the 5° tier (span/6 ≈ 6.7 → first spacing ≤ that is 5).
    const result = buildGraticule({ west: -120, south: 10, east: -80, north: 50 }, 4);
    expect(result.spacingDegrees).toBe(5);
    expect(result.data.features.length).toBe(result.labels.length);
    for (const feature of result.data.features) {
      expect(feature.geometry.type).toBe("LineString");
      expect(feature.geometry.coordinates).toHaveLength(2);
    }
    // Meridians land on multiples of the spacing within the bounds.
    for (const label of result.labels.filter((entry) => entry.axis === "meridian")) {
      expect(label.longitude % 5).toBeCloseTo(0, 10);
      expect(label.longitude).toBeGreaterThanOrEqual(-120);
      expect(label.longitude).toBeLessThanOrEqual(-80);
    }
  });

  it("clamps parallels to the web-mercator limit so lines stay renderable", () => {
    const result = buildGraticule({ west: -10, south: -89, east: 10, north: 89 }, 10);
    for (const feature of result.data.features) {
      for (const [, latitude] of feature.geometry.coordinates) {
        expect(Math.abs(latitude as number)).toBeLessThanOrEqual(85);
      }
    }
  });
});
