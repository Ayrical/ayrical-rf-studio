import { describe, expect, it } from "vitest";
import {
  evaluateAverageTerrainDiffractionLoss,
  evaluateTerrestrialStatisticalClutterLoss,
  ITU_R_P530_19,
  ITU_R_P2108_1,
  inverseComplementaryNormalDistribution,
  NTIA_ITM_INVERSE_COMPLEMENTARY_NORMAL_METHOD,
  RfValidationError,
} from "../src/index.js";

const provenance = [
  {
    sourceId: "survey:test",
    sourceType: "measurement" as const,
    name: "Surveyed path fixture",
  },
];

describe("P.530-19 average-terrain diffraction", () => {
  it("matches equations (2)-(3) in their stated loss range", () => {
    const evaluation = evaluateAverageTerrainDiffractionLoss({
      frequencyGigahertz: 11,
      distanceFromTransmitterKilometers: 10,
      distanceToReceiverKilometers: 20,
      pathClearanceAboveObstructionMeters: -5,
      terrainModel: "average",
      clutterTreatment: "included-in-obstruction-clearance",
      provenance,
    });
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    expect(evaluation.result.value.recommendation).toEqual(ITU_R_P530_19);
    expect(evaluation.result.value.firstFresnelRadiusMeters).toBeCloseTo(13.468031733994348, 12);
    expect(evaluation.result.value.normalizedClearance).toBeCloseTo(-0.3712494964932118, 12);
    expect(evaluation.result.value.estimatedDiffractionLossDb).toBeCloseTo(17.424989929864235, 12);
    expect(evaluation.result.value.equationUse).toBe("stated-range");
    expect(evaluation.result.warnings.map(({ code }) => code)).toContain(
      "P530_AVERAGE_TERRAIN_APPROXIMATION",
    );
  });

  it("labels the Recommendation's 6-to-15 dB design extrapolation", () => {
    const evaluation = evaluateAverageTerrainDiffractionLoss({
      frequencyGigahertz: 11,
      distanceFromTransmitterKilometers: 10,
      distanceToReceiverKilometers: 20,
      pathClearanceAboveObstructionMeters: 1,
      terrainModel: "average",
      clutterTreatment: "included-in-obstruction-clearance",
      provenance,
    });
    expect(evaluation).toMatchObject({
      status: "calculated",
      result: {
        value: { equationUse: "design-extrapolation-6-to-15-db" },
        warnings: expect.arrayContaining([
          expect.objectContaining({ code: "P530_DIFFRACTION_DESIGN_EXTRAPOLATION" }),
        ]),
      },
    });
  });

  it.each([
    [
      {
        terrainModel: "single-knife-edge" as const,
        clutterTreatment: "included-in-obstruction-clearance" as const,
      },
      "P530_AVERAGE_TERRAIN_MODEL_NOT_APPLICABLE",
    ],
    [
      { terrainModel: "average" as const, clutterTreatment: "not-included" as const },
      "P530_DIFFRACTION_CLUTTER_NOT_ACCOUNTED",
    ],
    [
      {
        terrainModel: "average" as const,
        clutterTreatment: "included-in-obstruction-clearance" as const,
        pathClearanceAboveObstructionMeters: 4,
      },
      "P530_DIFFRACTION_BELOW_EXTRAPOLATED_RANGE",
    ],
  ])("refuses unsupported diffraction case %#", (overrides, reasonCode) => {
    expect(
      evaluateAverageTerrainDiffractionLoss({
        frequencyGigahertz: 11,
        distanceFromTransmitterKilometers: 10,
        distanceToReceiverKilometers: 20,
        pathClearanceAboveObstructionMeters: -5,
        provenance,
        ...overrides,
      }),
    ).toMatchObject({ status: "unsupported", reasonCode });
  });

  it("requires explicit terrain and clutter treatment", () => {
    expect(
      evaluateAverageTerrainDiffractionLoss({
        frequencyGigahertz: 11,
        distanceFromTransmitterKilometers: 10,
        distanceToReceiverKilometers: 20,
        pathClearanceAboveObstructionMeters: -5,
      }),
    ).toMatchObject({
      status: "missing-input",
      missingInputs: ["terrainModel", "clutterTreatment"],
    });
  });
});

describe("P.2108-1 terrestrial statistical clutter", () => {
  const input = {
    frequencyGigahertz: 6,
    pathLengthKilometers: 5,
    percentageLocations: 50,
    clutteredTerminalCount: 2 as const,
    environment: "urban-or-suburban" as const,
    terminalHeightCondition: "well-below-clutter" as const,
    underlyingModelClutterAccounting: "not-accounted" as const,
    provenance,
  };

  it("matches equations (3)-(6), including the two-kilometre maximum", () => {
    const evaluation = evaluateTerrestrialStatisticalClutterLoss(input);
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    expect(evaluation.result.value.recommendation).toEqual(ITU_R_P2108_1);
    expect(evaluation.result.value.inverseComplementaryNormalMethod).toEqual(
      NTIA_ITM_INVERSE_COMPLEMENTARY_NORMAL_METHOD,
    );
    expect(evaluation.result.value.inverseComplementaryNormalMethod.sourceUri).toContain(
      "github.com/NTIA/itm",
    );
    expect(evaluation.result.calculation.version).toContain("P.2108-1:2021-09");
    expect(evaluation.result.value.longRangeMedianComponentDb).toBeCloseTo(32.281844420642855, 12);
    expect(evaluation.result.value.shortRangeMedianComponentDb).toBeCloseTo(52.01983685478178, 12);
    expect(evaluation.result.value.combinedStandardDeviationDb).toBeCloseTo(4.000282018251829, 12);
    expect(evaluation.result.value.maximumClutterLossDb).toBeCloseTo(32.26237370228373, 12);
    expect(evaluation.result.value.clutterLossDb).toBeCloseTo(32.26237370228373, 12);
    expect(evaluation.result.value.maximumLimitApplied).toBe(true);
    expect(evaluation.result.warnings.map(({ code }) => code)).toContain(
      "P2108_STATISTICAL_CLUTTER_NOT_SITE_SPECIFIC",
    );
  });

  it("uses the NTIA ITM complementary-normal approximation with correct sign", () => {
    expect(inverseComplementaryNormalDistribution(0.5)).toBeCloseTo(0, 6);
    expect(inverseComplementaryNormalDistribution(0.1)).toBeCloseTo(1.2817289581458307, 12);
    expect(inverseComplementaryNormalDistribution(0.9)).toBeCloseTo(-1.2817289581458307, 12);
  });

  it.each([
    [{ environment: "other" as const }, "P2108_TERRESTRIAL_CLUTTER_ENVIRONMENT_NOT_APPLICABLE"],
    [
      { terminalHeightCondition: "not-well-below-clutter" as const },
      "P2108_TERRESTRIAL_CLUTTER_HEIGHT_NOT_APPLICABLE",
    ],
    [
      { underlyingModelClutterAccounting: "already-accounted" as const },
      "P2108_TERRESTRIAL_CLUTTER_DOUBLE_COUNTING",
    ],
    [{ pathLengthKilometers: 0.5 }, "P2108_TERRESTRIAL_CLUTTER_PATH_TOO_SHORT"],
  ])("reports clutter applicability case %#", (overrides, reasonCode) => {
    expect(evaluateTerrestrialStatisticalClutterLoss({ ...input, ...overrides })).toMatchObject({
      status: "unsupported",
      reasonCode,
    });
  });

  it("does not guess missing clutter applicability", () => {
    expect(
      evaluateTerrestrialStatisticalClutterLoss({
        frequencyGigahertz: 6,
        pathLengthKilometers: 5,
        percentageLocations: 50,
        clutteredTerminalCount: 2,
      }),
    ).toMatchObject({
      status: "missing-input",
      missingInputs: ["environment", "terminalHeightCondition", "underlyingModelClutterAccounting"],
    });
  });

  it("validates the P.2108 frequency and percentage domains", () => {
    expect(() =>
      evaluateTerrestrialStatisticalClutterLoss({
        ...input,
        frequencyGigahertz: 100,
        percentageLocations: 100,
      }),
    ).toThrow(RfValidationError);
  });
});
