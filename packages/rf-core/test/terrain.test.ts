import { describe, expect, it } from "vitest";
import {
  analyzeTerrainProfile,
  MEAN_EARTH_RADIUS_METERS,
  RfValidationError,
  STANDARD_EFFECTIVE_EARTH_RADIUS_FACTOR,
} from "../src/index.js";

const flatTenKilometerProfile = [
  { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
  { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 100 },
  { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
] as const;

describe("analyzeTerrainProfile", () => {
  it("applies effective-Earth curvature and Fresnel clearance to flat terrain", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      profile: flatTenKilometerProfile,
    });
    const midpoint = result.value.points[1];
    const expectedBulge =
      (5_000 * 5_000) / (2 * MEAN_EARTH_RADIUS_METERS * STANDARD_EFFECTIVE_EARTH_RADIUS_FACTOR);

    expect(midpoint?.earthCurvatureBulgeMeters).toBeCloseTo(expectedBulge, 12);
    expect(midpoint?.lineOfSightElevationMetersAmsl).toBe(120);
    expect(midpoint?.lineOfSightClearanceMeters).toBeCloseTo(20 - expectedBulge, 12);
    expect(result.value.lineOfSightClear).toBe(true);
    expect(result.value.meetsRequiredFresnelClearance).toBe(true);
    expect(result.value.criticalPointIndex).toBe(1);
  });

  it("distinguishes line-of-sight clearance from Fresnel clearance", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      profile: [
        flatTenKilometerProfile[0],
        { ...flatTenKilometerProfile[1], obstructionHeightMetersAgl: 15 },
        flatTenKilometerProfile[2],
      ],
    });

    expect(result.value.minimumLineOfSightClearanceMeters).toBeGreaterThan(0);
    expect(result.value.lineOfSightClear).toBe(true);
    expect(result.value.minimumFresnelClearanceRatio).toBeLessThan(0.6);
    expect(result.value.meetsRequiredFresnelClearance).toBe(false);
    expect(result.value.maximumClearanceDeficitMeters).toBeGreaterThan(0);
  });

  it("selects the interior point with the lowest normalized Fresnel clearance", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 30,
      receiverAntennaHeightMetersAgl: 30,
      profile: [
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 1_000, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 105 },
        { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
      ],
    });

    expect(result.value.points[1]?.clearanceDeficitMeters).toBe(0);
    expect(result.value.points[2]?.clearanceDeficitMeters).toBe(0);
    expect(result.value.criticalPointIndex).toBe(2);
  });

  it("detects terrain or an obstruction above the radio line of sight", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      profile: [
        flatTenKilometerProfile[0],
        { ...flatTenKilometerProfile[1], obstructionHeightMetersAgl: 25 },
        flatTenKilometerProfile[2],
      ],
    });

    expect(result.value.minimumLineOfSightClearanceMeters).toBeLessThan(0);
    expect(result.value.lineOfSightClear).toBe(false);
    expect(result.value.meetsRequiredFresnelClearance).toBe(false);
  });

  it("handles a profile with only its endpoints", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 10,
      receiverAntennaHeightMetersAgl: 10,
      profile: [flatTenKilometerProfile[0], flatTenKilometerProfile[2]],
    });

    expect(result.value.minimumLineOfSightClearanceMeters).toBeNull();
    expect(result.value.minimumFresnelClearanceRatio).toBeNull();
    expect(result.value.criticalPointIndex).toBeNull();
    expect(result.value.lineOfSightClear).toBe(true);
    expect(result.value.meetsRequiredFresnelClearance).toBe(true);
  });

  it("includes endpoint obstructions in verdicts while excluding endpoint ground", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 10,
      receiverAntennaHeightMetersAgl: 10,
      profile: [
        {
          distanceFromTransmitterMeters: 0,
          groundElevationMetersAmsl: 100,
          obstructionHeightMetersAgl: 50,
        },
        { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
      ],
    });

    expect(result.value.points[0]?.clearanceDeficitMeters).toBe(40);
    expect(result.value.minimumLineOfSightClearanceMeters).toBe(-40);
    expect(result.value.maximumClearanceDeficitMeters).toBe(40);
    expect(result.value.lineOfSightClear).toBe(false);
    expect(result.value.meetsRequiredFresnelClearance).toBe(false);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "ENDPOINT_OBSTRUCTION_INFLUENCES_VERDICT",
          field: "profile[0].obstructionHeightMetersAgl",
        }),
      ]),
    );
  });

  it("accepts required Fresnel clearance ratios from 0 through 3, inclusive", () => {
    for (const requiredFresnelClearanceRatio of [0, 1.2, 3]) {
      expect(() =>
        analyzeTerrainProfile({
          frequencyHz: 6e9,
          transmitterAntennaHeightMetersAgl: 20,
          receiverAntennaHeightMetersAgl: 20,
          requiredFresnelClearanceRatio,
          profile: flatTenKilometerProfile,
        }),
      ).not.toThrow();
    }

    for (const requiredFresnelClearanceRatio of [-Number.EPSILON, 3.000_000_001]) {
      expect(() =>
        analyzeTerrainProfile({
          frequencyHz: 6e9,
          transmitterAntennaHeightMetersAgl: 20,
          receiverAntennaHeightMetersAgl: 20,
          requiredFresnelClearanceRatio,
          profile: flatTenKilometerProfile,
        }),
      ).toThrow(RfValidationError);
    }
  });

  it("records the spherical-geodesy distance error bound in its assumptions", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      profile: flatTenKilometerProfile,
    });

    expect(result.calculation.assumptions.some((assumption) => assumption.includes("0.56%"))).toBe(
      true,
    );
  });

  it("aggregates point-level provenance and reports sparse sampling", () => {
    const elevationSource = {
      sourceId: "3dep",
      sourceType: "remote-dataset" as const,
      name: "USGS 3DEP",
      version: "2026",
    };
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      maximumRecommendedSampleSpacingMeters: 1_000,
      profile: flatTenKilometerProfile.map((point) => ({
        ...point,
        provenance: [elevationSource],
      })),
    });

    expect(result.provenance).toEqual([elevationSource]);
    expect(result.warnings.map(({ code }) => code)).toEqual(["SPARSE_TERRAIN_PROFILE"]);
  });

  it("warns about unusual but valid refractivity factors", () => {
    const result = analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      effectiveEarthRadiusFactor: 3,
      profile: flatTenKilometerProfile,
    });

    expect(result.warnings.some(({ code }) => code === "UNUSUAL_EARTH_RADIUS_FACTOR")).toBe(true);
  });

  it.each([
    {
      name: "too few points",
      profile: [{ distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 }],
    },
    {
      name: "nonzero origin",
      profile: [
        { distanceFromTransmitterMeters: 1, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 100, groundElevationMetersAmsl: 100 },
      ],
    },
    {
      name: "unordered distance",
      profile: [
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 100, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 50, groundElevationMetersAmsl: 100 },
      ],
    },
    {
      name: "zero-length path",
      profile: [
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
      ],
    },
    {
      name: "negative obstruction",
      profile: [
        { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
        {
          distanceFromTransmitterMeters: 100,
          groundElevationMetersAmsl: 100,
          obstructionHeightMetersAgl: -1,
        },
      ],
    },
  ])("rejects malformed terrain: $name", ({ profile }) => {
    expect(() =>
      analyzeTerrainProfile({
        frequencyHz: 6e9,
        transmitterAntennaHeightMetersAgl: 10,
        receiverAntennaHeightMetersAgl: 10,
        profile,
      }),
    ).toThrow(RfValidationError);
  });

  it("does not mutate caller-owned profile data", () => {
    const profile = flatTenKilometerProfile.map((point) => ({ ...point }));
    const before = JSON.stringify(profile);
    analyzeTerrainProfile({
      frequencyHz: 6e9,
      transmitterAntennaHeightMetersAgl: 20,
      receiverAntennaHeightMetersAgl: 20,
      profile,
    });

    expect(JSON.stringify(profile)).toBe(before);
  });
});
