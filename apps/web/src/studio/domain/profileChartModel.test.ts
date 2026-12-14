import { analyzeTerrainProfile } from "@ayrical-rf/rf-core";
import { describe, expect, it } from "vitest";
import {
  buildProfileChartModel,
  type ChartViewport,
  formatSampleReadout,
  nearestSampleByPixel,
} from "./profileChartModel";

const VIEWPORT: ChartViewport = {
  width: 1000,
  height: 300,
  padTop: 10,
  padRight: 20,
  padBottom: 30,
  padLeft: 60,
};

/**
 * A flat 10 km path at 6 GHz with generous antenna clearance. The first-Fresnel radius
 * at the exact midpoint is hand-computed and asserted against the domain output so the
 * chart is provably driven by real propagation physics, not eyeballed constants.
 *
 *   λ = c / f = 299_792_458 / 6e9                     = 0.049965409666… m
 *   r₁(mid) = √(λ · d1 · d2 / D) = √(λ · 5000² / 10000) = 11.176472… m
 */
function flatPathAnalysis() {
  return analyzeTerrainProfile({
    frequencyHz: 6e9,
    transmitterAntennaHeightMetersAgl: 30,
    receiverAntennaHeightMetersAgl: 30,
    profile: [
      { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
      { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 100 },
      { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
    ],
  }).value;
}

describe("buildProfileChartModel physics provenance", () => {
  it("carries the domain's hand-verified first-Fresnel radius at the midpoint", () => {
    const analysis = flatPathAnalysis();
    const wavelength = 299_792_458 / 6e9;
    const expectedRadius = Math.sqrt((wavelength * 5_000 * 5_000) / 10_000);
    // Anchor: the value the chart plots is exactly what the domain computed.
    expect(analysis.points[1]?.firstFresnelRadiusMeters).toBeCloseTo(expectedRadius, 6);
    expect(expectedRadius).toBeCloseTo(11.176472, 5);

    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    expect(model.samples[1]?.firstFresnelRadiusMeters).toBeCloseTo(expectedRadius, 9);
  });

  it("marks the interior critical point with the domain's clearance and a clear verdict", () => {
    const analysis = flatPathAnalysis();
    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    expect(analysis.criticalPointIndex).toBe(1);
    expect(model.criticalPoint?.index).toBe(1);
    // Flat ground + 30 m antennas minus the ~1.47 m Earth bulge → ~28.5 m LOS clearance.
    expect(model.criticalPoint?.clearanceMeters).toBeCloseTo(
      analysis.points[1]?.lineOfSightClearanceMeters ?? Number.NaN,
      9,
    );
    expect(model.criticalPoint?.clearanceMeters).toBeGreaterThan(28);
    expect(model.criticalPoint?.verdict).toBe("clear");
  });

  it("positions the Fresnel envelope below the LOS chord and terrain below both when clear", () => {
    const analysis = flatPathAnalysis();
    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    const mid = model.samples[1];
    if (!mid) throw new Error("expected a midpoint sample");
    // SVG y grows downward: the straight LOS sits above (smaller y) the terrain it clears.
    expect(mid.lineOfSightYPixels).toBeLessThan(mid.terrainYPixels);
    // The drawn 60% envelope must remain inside the vertical domain (never clipped).
    const envelopeHalf = mid.firstFresnelRadiusMeters * model.requiredClearanceRatio;
    expect(mid.lineOfSightElevationMeters - envelopeHalf).toBeGreaterThanOrEqual(
      model.minElevationMeters,
    );
    expect(mid.lineOfSightElevationMeters + envelopeHalf).toBeLessThanOrEqual(
      model.maxElevationMeters,
    );
    expect(model.fresnelEnvelopePath).toMatch(/^M/);
    expect(model.fresnelEnvelopePath).toMatch(/Z$/);
  });

  it("reports an obstructed verdict and negative clearance when terrain pierces the LOS", () => {
    const analysis = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 10,
      receiverAntennaHeightMetersAgl: 10,
      profile: [
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 240 },
        { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
      ],
    }).value;
    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    expect(model.criticalPoint?.verdict).toBe("obstructed");
    expect(model.criticalPoint?.clearanceMeters).toBeLessThan(0);
  });
});

describe("chart readouts", () => {
  it("formats the hover readout in the active unit system", () => {
    const analysis = flatPathAnalysis();
    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    const mid = model.samples[1];
    if (!mid) throw new Error("expected a midpoint sample");

    const metric = formatSampleReadout(mid, "metric");
    expect(metric.distance).toBe("5 km");
    expect(metric.elevation).toMatch(/ m$/);
    expect(metric.clearance).toMatch(/^\+/);
    expect(metric.fresnel).toMatch(/%$/);
    expect(metric.announcement).toContain("line-of-sight clearance");

    const imperial = formatSampleReadout(mid, "imperial");
    expect(imperial.distance).toMatch(/ mi$/);
    expect(imperial.elevation).toMatch(/ ft$/);
  });

  it("renders a negative clearance with a true minus sign", () => {
    const analysis = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 10,
      receiverAntennaHeightMetersAgl: 10,
      profile: [
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 240 },
        { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
      ],
    }).value;
    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    const mid = model.samples[1];
    if (!mid) throw new Error("expected a midpoint sample");
    expect(formatSampleReadout(mid, "metric").clearance).toMatch(/^−/);
  });

  it("finds the nearest sample to a pointer position", () => {
    const analysis = flatPathAnalysis();
    const model = buildProfileChartModel(analysis, VIEWPORT, "metric");
    const nearFar = nearestSampleByPixel(model, model.viewport.width);
    expect(nearFar?.index).toBe(2);
    const nearStart = nearestSampleByPixel(model, 0);
    expect(nearStart?.index).toBe(0);
  });
});
