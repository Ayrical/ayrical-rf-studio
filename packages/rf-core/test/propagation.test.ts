import { describe, expect, it } from "vitest";
import {
  calculateFreeSpacePathLoss,
  calculateFresnelClearance,
  RfValidationError,
  SPEED_OF_LIGHT_METERS_PER_SECOND,
} from "../src/index.js";

describe("calculateFreeSpacePathLoss", () => {
  it("matches the 1 km at 1 GHz reference value", () => {
    const result = calculateFreeSpacePathLoss({
      distanceMeters: 1_000,
      frequencyHz: 1_000_000_000,
    });

    expect(result.value.pathLossDb).toBeCloseTo(92.4478, 4);
    expect(result.value.wavelengthMeters).toBeCloseTo(0.299_792_458, 12);
    expect(result.calculation.id).toBe("free-space-path-loss");
  });

  it("warns at the non-positive-loss boundary without calling it a far-field boundary", () => {
    const frequencyHz = 1_000_000_000;
    const wavelengthMeters = SPEED_OF_LIGHT_METERS_PER_SECOND / frequencyHz;
    const zeroLossDistanceMeters = wavelengthMeters / (4 * Math.PI);
    const atBoundary = calculateFreeSpacePathLoss({
      distanceMeters: zeroLossDistanceMeters,
      frequencyHz,
    });
    const aboveBoundary = calculateFreeSpacePathLoss({
      distanceMeters: zeroLossDistanceMeters * (1 + 1e-9),
      frequencyHz,
    });

    expect(atBoundary.value.pathLossDb).toBeCloseTo(0, 12);
    expect(atBoundary.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "FSPL_NON_POSITIVE_LOSS",
          field: "distanceMeters",
        }),
      ]),
    );
    expect(
      atBoundary.warnings.find(({ code }) => code === "FSPL_NON_POSITIVE_LOSS")?.message,
    ).toContain("not a far-field boundary");
    expect(aboveBoundary.warnings.some(({ code }) => code === "FSPL_NON_POSITIVE_LOSS")).toBe(
      false,
    );
  });

  it.each([
    { distanceMeters: 0, frequencyHz: 1_000_000_000 },
    { distanceMeters: 1_000, frequencyHz: -1 },
    { distanceMeters: Number.NaN, frequencyHz: 1_000_000_000 },
  ])("rejects nonphysical input %#", (input) => {
    expect(() => calculateFreeSpacePathLoss(input)).toThrow(RfValidationError);
  });
});

describe("calculateFresnelClearance", () => {
  it("matches the first Fresnel radius at the midpoint of a 1 km, 1 GHz path", () => {
    const result = calculateFresnelClearance({
      frequencyHz: 1_000_000_000,
      distanceFromTransmitterMeters: 500,
      distanceToReceiverMeters: 500,
      availableClearanceMeters: 6,
    });
    const expectedRadius = Math.sqrt((SPEED_OF_LIGHT_METERS_PER_SECOND / 1e9) * 250);

    expect(result.value.radiusMeters).toBeCloseTo(expectedRadius, 12);
    expect(result.value.requiredClearanceMeters).toBeCloseTo(expectedRadius * 0.6, 12);
    expect(result.value.clearanceRatio).toBeCloseTo(6 / expectedRadius, 12);
    expect(result.value.meetsRequiredClearance).toBe(true);
    expect(result.value.clearanceDeficitMeters).toBe(0);
  });

  it("reports intrusion and supports higher Fresnel zones", () => {
    const firstZone = calculateFresnelClearance({
      frequencyHz: 6e9,
      distanceFromTransmitterMeters: 1_000,
      distanceToReceiverMeters: 1_000,
      availableClearanceMeters: 2,
      requiredClearanceRatio: 1,
    });
    const fourthZone = calculateFresnelClearance({
      frequencyHz: 6e9,
      distanceFromTransmitterMeters: 1_000,
      distanceToReceiverMeters: 1_000,
      availableClearanceMeters: 2,
      zoneNumber: 4,
      requiredClearanceRatio: 1,
    });

    expect(fourthZone.value.radiusMeters).toBeCloseTo(firstZone.value.radiusMeters * 2, 12);
    expect(fourthZone.value.meetsRequiredClearance).toBe(false);
    expect(fourthZone.value.clearanceDeficitMeters).toBeGreaterThan(0);
  });

  it("permits negative available clearance to represent a blocked line of sight", () => {
    const result = calculateFresnelClearance({
      frequencyHz: 6e9,
      distanceFromTransmitterMeters: 1_000,
      distanceToReceiverMeters: 1_000,
      availableClearanceMeters: -3,
    });

    expect(result.value.clearanceRatio).toBeLessThan(0);
    expect(result.value.meetsRequiredClearance).toBe(false);
  });

  it("requires Fresnel zone numbers to be positive integers", () => {
    for (const zoneNumber of [0, -1, 1.5]) {
      expect(() =>
        calculateFresnelClearance({
          frequencyHz: 6e9,
          distanceFromTransmitterMeters: 1_000,
          distanceToReceiverMeters: 1_000,
          availableClearanceMeters: 5,
          zoneNumber,
        }),
      ).toThrow(RfValidationError);
    }

    expect(
      calculateFresnelClearance({
        frequencyHz: 6e9,
        distanceFromTransmitterMeters: 1_000,
        distanceToReceiverMeters: 1_000,
        availableClearanceMeters: 5,
        zoneNumber: 2,
      }).value.radiusMeters,
    ).toBeGreaterThan(0);
  });

  it("accepts required clearance ratios from 0 through 3, inclusive", () => {
    for (const requiredClearanceRatio of [0, 1.2, 3]) {
      expect(() =>
        calculateFresnelClearance({
          frequencyHz: 6e9,
          distanceFromTransmitterMeters: 1_000,
          distanceToReceiverMeters: 1_000,
          availableClearanceMeters: 5,
          requiredClearanceRatio,
        }),
      ).not.toThrow();
    }

    for (const requiredClearanceRatio of [-Number.EPSILON, 3.000_000_001]) {
      expect(() =>
        calculateFresnelClearance({
          frequencyHz: 6e9,
          distanceFromTransmitterMeters: 1_000,
          distanceToReceiverMeters: 1_000,
          availableClearanceMeters: 5,
          requiredClearanceRatio,
        }),
      ).toThrow(RfValidationError);
    }
  });

  it("rejects endpoint distances", () => {
    expect(() =>
      calculateFresnelClearance({
        frequencyHz: 6e9,
        distanceFromTransmitterMeters: 0,
        distanceToReceiverMeters: 1_000,
        availableClearanceMeters: 5,
      }),
    ).toThrow(RfValidationError);
  });
});
