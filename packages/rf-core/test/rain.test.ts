import { describe, expect, it } from "vitest";
import {
  calculateRainSpecificAttenuation,
  evaluateRainPathAttenuation,
  ITU_R_P530_19,
  ITU_R_P838_3,
  RfValidationError,
} from "../src/index.js";

// ITU Study Group 3 validation workbook CG-3M3J-13-ValEx-Rev8.3.0,
// sheet "P.838-3 Sp.Att".
const officialVectors = [
  {
    frequencyGigahertz: 14.25,
    rainRateMillimetersPerHour: 26.48052,
    pathElevationAngleDegrees: 31.076991235657,
    polarizationTiltAngleDegrees: 0,
    expectedK: 0.0397548797329313,
    expectedAlpha: 1.12418042813791,
    expectedSpecific: 1.58130839366869,
  },
  {
    frequencyGigahertz: 29,
    rainRateMillimetersPerHour: 99.13558978,
    pathElevationAngleDegrees: 85.8045956575008,
    polarizationTiltAngleDegrees: 90,
    expectedK: 0.217371483767639,
    expectedAlpha: 0.939508247945464,
    expectedSpecific: 16.318368602161,
  },
] as const;

describe("calculateRainSpecificAttenuation", () => {
  it.each(
    officialVectors,
  )("matches the official P.838-3 validation vector at $frequencyGigahertz GHz", (vector) => {
    const result = calculateRainSpecificAttenuation(vector);

    expect(result.value.coefficientK).toBeCloseTo(vector.expectedK, 13);
    expect(result.value.exponentAlpha).toBeCloseTo(vector.expectedAlpha, 13);
    expect(result.value.specificAttenuationDbPerKilometer).toBeCloseTo(vector.expectedSpecific, 12);
  });

  it("matches the rounded P.838-3 Table 5 horizontal coefficients at 10 GHz", () => {
    const result = calculateRainSpecificAttenuation({
      frequencyGigahertz: 10,
      rainRateMillimetersPerHour: 25,
      pathElevationAngleDegrees: 0,
      polarizationTiltAngleDegrees: 0,
    });

    expect(result.value.coefficientK).toBeCloseTo(0.01217, 5);
    expect(result.value.exponentAlpha).toBeCloseTo(1.2571, 4);
    expect(result.value.recommendation).toEqual(ITU_R_P838_3);
    expect(result.calculation.version).toContain("P.838-3");
  });

  it("returns zero specific attenuation for a measured zero rain rate", () => {
    const result = calculateRainSpecificAttenuation({
      frequencyGigahertz: 18,
      rainRateMillimetersPerHour: 0,
      pathElevationAngleDegrees: 0,
      polarizationTiltAngleDegrees: 45,
    });
    expect(result.value.specificAttenuationDbPerKilometer).toBe(0);
  });

  it("reports the below-5-GHz applicability note without suppressing the result", () => {
    const result = calculateRainSpecificAttenuation({
      frequencyGigahertz: 4,
      rainRateMillimetersPerHour: 100,
      pathElevationAngleDegrees: 0,
      polarizationTiltAngleDegrees: 0,
    });
    expect(
      result.warnings.some(
        ({ code }) => code === "RAIN_ATTENUATION_NORMALLY_NEGLIGIBLE_BELOW_5_GHZ",
      ),
    ).toBe(true);
  });

  it.each([
    { frequencyGigahertz: 0, rainRateMillimetersPerHour: 1 },
    { frequencyGigahertz: 1_001, rainRateMillimetersPerHour: 1 },
    { frequencyGigahertz: 10, rainRateMillimetersPerHour: -1 },
  ])("rejects out-of-range input %#", ({ frequencyGigahertz, rainRateMillimetersPerHour }) => {
    expect(() =>
      calculateRainSpecificAttenuation({
        frequencyGigahertz,
        rainRateMillimetersPerHour,
        pathElevationAngleDegrees: 0,
        polarizationTiltAngleDegrees: 0,
      }),
    ).toThrow(RfValidationError);
  });
});

describe("evaluateRainPathAttenuation", () => {
  const completeInput = {
    frequencyGigahertz: 29,
    pathLengthKilometers: 10,
    pathElevationAngleDegrees: 0,
    polarizationTiltAngleDegrees: 0,
    rainRateExceeded001MillimetersPerHour: 50,
    precipitationPhase: "liquid-rain-only" as const,
  };

  it("calculates the bounded P.530-19 liquid-rain method with exact standards identity", () => {
    const evaluation = evaluateRainPathAttenuation(completeInput);
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;

    // Cross-checked against the ITU supplemental P.530-18 M-script implementation. Equation (34)
    // is a fitted scaling law and is not forced to equal the equation (33) anchor exactly at 0.01%.
    expect(evaluation.result.value.attenuationExceeded001Db).toBeCloseTo(51.888740602257094, 11);
    expect(evaluation.result.value.attenuationExceededDb).toBeCloseTo(51.78767747098398, 11);
    expect(evaluation.result.value.recommendations).toEqual([ITU_R_P838_3, ITU_R_P530_19]);
    expect(evaluation.result.value.reductionLimitsApplied).toEqual([]);
    expect(evaluation.result.value.distanceReductionFactor).toBeGreaterThan(0);
    expect(evaluation.result.value.effectivePathLengthKilometers).toBeLessThan(
      completeInput.pathLengthKilometers,
    );
    expect(evaluation.result.calculation.version).toContain("P.530-19");
  });

  it("returns a missing-input outcome instead of inventing climate or phase data", () => {
    const source = {
      sourceId: "site-geometry",
      sourceType: "manual" as const,
      name: "Planner inputs",
    };
    const evaluation = evaluateRainPathAttenuation({
      frequencyGigahertz: 18,
      pathLengthKilometers: 12,
      pathElevationAngleDegrees: 0,
      polarizationTiltAngleDegrees: 0,
      provenance: [source],
    });

    expect(evaluation.status).toBe("missing-input");
    if (evaluation.status === "calculated") return;
    expect(evaluation.missingInputs).toEqual([
      "rainRateExceeded001MillimetersPerHour",
      "precipitationPhase",
    ]);
    expect(evaluation.inputs.rainRateExceeded001MillimetersPerHour).toBeNull();
    expect(evaluation.provenance).toEqual([source]);
    expect(evaluation.recommendations).toEqual([ITU_R_P838_3, ITU_R_P530_19]);
  });

  it.each([
    "unknown",
    "mixed-or-wet-snow",
  ] as const)("returns unsupported for %s precipitation rather than applying a rain-only model", (precipitationPhase) => {
    const evaluation = evaluateRainPathAttenuation({
      ...completeInput,
      precipitationPhase,
    });
    expect(evaluation.status).toBe("unsupported");
    if (evaluation.status === "calculated") return;
    expect(evaluation.reasonCode).toBe("P530_WET_SNOW_NOT_IMPLEMENTED");
  });

  it.each([
    { frequencyGigahertz: 176, pathLengthKilometers: 10 },
    { frequencyGigahertz: 29, pathLengthKilometers: 61 },
  ])("returns unsupported outside the stated P.530 rain-method range %#", (limits) => {
    const evaluation = evaluateRainPathAttenuation({ ...completeInput, ...limits });
    expect(evaluation.status).toBe("unsupported");
    if (evaluation.status === "calculated") return;
    expect(evaluation.reasonCode).toBe("P530_RAIN_PATH_OUTSIDE_VALIDATED_RANGE");
  });

  it("records every equation (32) guard instead of silently changing the inputs", () => {
    const evaluation = evaluateRainPathAttenuation({
      ...completeInput,
      frequencyGigahertz: 4,
      pathLengthKilometers: 45,
      rainRateExceeded001MillimetersPerHour: 2,
    });
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    expect(evaluation.result.value.reductionEquationInputs).toEqual({
      frequencyGigahertz: 6,
      pathLengthKilometers: 30,
      rainRateMillimetersPerHour: 3,
    });
    expect(evaluation.result.value.reductionLimitsApplied).toEqual([
      "frequency-minimum-6-ghz",
      "path-length-maximum-30-km",
      "rain-rate-minimum-3-mm-per-hour",
    ]);
  });

  it("rejects time percentages outside equation (34) and nonpositive R0.01", () => {
    expect(() =>
      evaluateRainPathAttenuation({ ...completeInput, exceedancePercentage: 1.001 }),
    ).toThrow(RfValidationError);
    expect(() =>
      evaluateRainPathAttenuation({
        ...completeInput,
        rainRateExceeded001MillimetersPerHour: 0,
      }),
    ).toThrow(RfValidationError);
  });

  it("keeps the smallest representable positive path numerically finite", () => {
    const evaluation = evaluateRainPathAttenuation({
      ...completeInput,
      pathLengthKilometers: Number.MIN_VALUE,
    });
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    expect(Number.isFinite(evaluation.result.value.distanceReductionFactor)).toBe(true);
    expect(Number.isFinite(evaluation.result.value.effectivePathLengthKilometers)).toBe(true);
    expect(Number.isFinite(evaluation.result.value.attenuationExceededDb)).toBe(true);
  });
});
