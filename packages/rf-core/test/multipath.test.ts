import { describe, expect, it } from "vitest";
import {
  evaluateMultipathNonSelectiveOutage,
  ITU_R_P530_19,
  type MultipathNonSelectiveInput,
  RfValidationError,
} from "../src/index.js";

const provenance = [
  {
    sourceId: "engineering-inputs",
    sourceType: "manual" as const,
    name: "Documented test inputs",
    version: "1",
  },
];

function referenceInput(
  overrides: Partial<MultipathNonSelectiveInput> = {},
): MultipathNonSelectiveInput {
  return {
    frequencyGigahertz: 11,
    pathLengthKilometers: 40,
    fadeDepthDb: 30,
    transmitterAntennaAltitudeMetersAmsl: 300,
    receiverAntennaAltitudeMetersAmsl: 500,
    meanTerrainElevationMetersAmsl: 200,
    meanTerrainExcludesTrees: true,
    geoclimaticFactorWorstMonthPercent: 0.0001,
    refractivityIncreaseDnd75NUnits: 20,
    pathClearanceCondition: "grazing-or-better-at-k-1.33",
    provenance,
    ...overrides,
  };
}

describe("P.530-19 multipath non-selective outage", () => {
  it("matches the published deep-fading equation chain", () => {
    const evaluation = evaluateMultipathNonSelectiveOutage(referenceInput());
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    expect(evaluation.result.value.recommendation).toEqual(ITU_R_P530_19);
    expect(evaluation.result.calculation.version).toContain("P.530-19:2025-09");
    expect(evaluation.result.value).toMatchObject({
      method: "deep-fading-distribution",
      lowerAntennaAltitudeMetersAmsl: 300,
    });
    expect(evaluation.result.value.pathInclinationMilliradians).toBeCloseTo(5, 12);
    expect(evaluation.result.value.meanPathTerrainClearanceMeters).toBeCloseTo(
      184.31372549019608,
      12,
    );
    expect(evaluation.result.value.subrefractiveParameter).toBeCloseTo(0.000001663899109065627, 15);
    expect(evaluation.result.value.multipathOccurrenceFactorWorstMonthPercent).toBeCloseTo(
      57.33058458515214,
      12,
    );
    expect(evaluation.result.value.transitionFadeDepthDb).toBeCloseTo(27.110063644222993, 12);
    expect(evaluation.result.value.fadeExceedanceWorstMonthPercent).toBeCloseTo(
      0.05733058458515214,
      14,
    );
    expect(evaluation.result.value.nonSelectiveOutageProbabilityWorstMonth).toBeCloseTo(
      0.0005733058458515214,
      15,
    );
    expect(evaluation.result.value.equivalentTimeAvailabilityWorstMonthPercent).toBeCloseTo(
      99.94266941541485,
      12,
    );
    expect(evaluation.result.value.equivalentOutageSecondsPer30DayWorstMonth).toBeCloseTo(
      1486.0087524471433,
      10,
    );
    expect(evaluation.result.warnings.map(({ code }) => code)).toContain(
      "P530_WORST_MONTH_NOT_ANNUAL_SERVICE_AVAILABILITY",
    );
    expect(evaluation.result.warnings.map(({ code }) => code)).toContain(
      "P530_MULTIPATH_EMPIRICAL_PREDICTION_UNCERTAINTY",
    );
  });

  it("applies the recommendation's explicit zero rule at five kilometres or less", () => {
    const {
      geoclimaticFactorWorstMonthPercent: _geoclimatic,
      refractivityIncreaseDnd75NUnits: _dnd75,
      pathClearanceCondition: _clearance,
      meanTerrainExcludesTrees: _terrainDefinition,
      ...shortPathInput
    } = referenceInput({ pathLengthKilometers: 5 });
    const evaluation = evaluateMultipathNonSelectiveOutage(shortPathInput);
    expect(evaluation).toMatchObject({
      status: "calculated",
      result: {
        value: {
          method: "short-path-zero",
          fadeExceedanceWorstMonthPercent: 0,
          equivalentTimeAvailabilityWorstMonthPercent: 100,
        },
      },
    });
    if (evaluation.status !== "calculated") return;
    expect(evaluation.result.value.pathInclinationMilliradians).toBeCloseTo(40, 12);
    expect(evaluation.result.value.meanPathTerrainClearanceMeters).toBeCloseTo(
      199.7549019607843,
      12,
    );
  });

  it("warns when equation (7) inputs extend beyond its fitting data", () => {
    const evaluation = evaluateMultipathNonSelectiveOutage(
      referenceInput({
        frequencyGigahertz: 40,
        pathLengthKilometers: 301,
        transmitterAntennaAltitudeMetersAmsl: 0,
        receiverAntennaAltitudeMetersAmsl: 12_000,
        meanTerrainElevationMetersAmsl: -1_000,
        refractivityIncreaseDnd75NUnits: 60,
        fadeDepthDb: 80,
      }),
    );
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    expect(evaluation.result.warnings.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        "P530_MULTIPATH_PATH_ABOVE_EMPIRICAL_DATA_RANGE",
        "P530_MULTIPATH_FREQUENCY_ABOVE_EMPIRICAL_DATA_RANGE",
        "P530_MULTIPATH_ALTITUDE_OUTSIDE_EMPIRICAL_DATA_RANGE",
        "P530_MULTIPATH_INCLINATION_OUTSIDE_EMPIRICAL_DATA_RANGE",
        "P530_MULTIPATH_TERRAIN_CLEARANCE_OUTSIDE_EMPIRICAL_DATA_RANGE",
        "P530_DN75_OUTSIDE_EMPIRICAL_DATA_RANGE",
      ]),
    );
  });

  it("returns missing-input rather than inventing geoclimatic grid values", () => {
    const {
      geoclimaticFactorWorstMonthPercent: _geoclimatic,
      refractivityIncreaseDnd75NUnits: _dnd75,
      pathClearanceCondition: _clearance,
      meanTerrainExcludesTrees: _terrainDefinition,
      ...missingInput
    } = referenceInput();
    const evaluation = evaluateMultipathNonSelectiveOutage(missingInput);
    expect(evaluation).toMatchObject({
      status: "missing-input",
      reasonCode: "P530_MULTIPATH_INPUT_MISSING",
      missingInputs: [
        "geoclimaticFactorWorstMonthPercent",
        "refractivityIncreaseDnd75NUnits",
        "pathClearanceCondition",
        "meanTerrainExcludesTrees",
      ],
    });
  });

  it.each([
    [{ frequencyGigahertz: 50 }, "P530_MULTIPATH_FREQUENCY_NOT_APPLICABLE"],
    [
      { pathClearanceCondition: "below-grazing-at-k-1.33" as const },
      "P530_MULTIPATH_CLEARANCE_NOT_APPLICABLE",
    ],
    [{ meanTerrainExcludesTrees: false }, "P530_MULTIPATH_TERRAIN_DEFINITION_NOT_APPLICABLE"],
  ])("reports unsupported applicability case %#", (overrides, reasonCode) => {
    expect(evaluateMultipathNonSelectiveOutage(referenceInput(overrides))).toMatchObject({
      status: "unsupported",
      reasonCode,
    });
  });

  it("treats an explicitly unknown clearance condition as missing input", () => {
    expect(
      evaluateMultipathNonSelectiveOutage(referenceInput({ pathClearanceCondition: "unknown" })),
    ).toMatchObject({
      status: "missing-input",
      reasonCode: "P530_MULTIPATH_CLEARANCE_UNKNOWN",
      missingInputs: ["pathClearanceCondition"],
    });
  });

  it("aggregates invalid numeric fields", () => {
    expect(() =>
      evaluateMultipathNonSelectiveOutage(
        referenceInput({ frequencyGigahertz: 0, pathLengthKilometers: -1, fadeDepthDb: -2 }),
      ),
    ).toThrow(RfValidationError);
  });
});
