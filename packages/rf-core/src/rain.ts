import { rainAttenuationAtPercentage } from "./rain-distribution.js";
import {
  ITU_R_P530_19,
  ITU_R_P838_3,
  type ModelNotCalculated,
  type RecommendationReference,
} from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, CalculationWarning, DataProvenance } from "./types.js";
import { deduplicateProvenance, ValidationCollector, validateProvenance } from "./validation.js";

interface CurveFit {
  readonly a: readonly number[];
  readonly b: readonly number[];
  readonly c: readonly number[];
  readonly m: number;
  readonly offset: number;
}

const KH: CurveFit = {
  a: [-5.3398, -0.35351, -0.23789, -0.94158],
  b: [-0.10008, 1.2697, 0.86036, 0.64552],
  c: [1.13098, 0.454, 0.15354, 0.16817],
  m: -0.18961,
  offset: 0.71147,
};

const KV: CurveFit = {
  a: [-3.80595, -3.44965, -0.39902, 0.50167],
  b: [0.56934, -0.22911, 0.73042, 1.07319],
  c: [0.81061, 0.51059, 0.11899, 0.27195],
  m: -0.16398,
  offset: 0.63297,
};

const ALPHA_H: CurveFit = {
  a: [-0.14318, 0.29591, 0.32177, -5.3761, 16.1721],
  b: [1.82442, 0.77564, 0.63773, -0.9623, -3.2998],
  c: [-0.55187, 0.19822, 0.13164, 1.47828, 3.4399],
  m: 0.67849,
  offset: -1.95537,
};

const ALPHA_V: CurveFit = {
  a: [-0.07771, 0.56727, -0.20238, -48.2991, 48.5833],
  b: [2.3384, 0.95545, 1.1452, 0.791669, 0.791459],
  c: [-0.76284, 0.54039, 0.26809, 0.116226, 0.116479],
  m: -0.053739,
  offset: 0.83433,
};

export interface RainSpecificAttenuationInput {
  readonly frequencyGigahertz: number;
  readonly rainRateMillimetersPerHour: number;
  readonly pathElevationAngleDegrees: number;
  /** 0° horizontal, 90° vertical, and 45° circular polarization. */
  readonly polarizationTiltAngleDegrees: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface RainSpecificAttenuationInputs {
  readonly frequencyGigahertz: number;
  readonly rainRateMillimetersPerHour: number;
  readonly pathElevationAngleDegrees: number;
  readonly polarizationTiltAngleDegrees: number;
}

export interface RainSpecificAttenuationValue {
  readonly recommendation: RecommendationReference;
  readonly inputs: RainSpecificAttenuationInputs;
  readonly horizontalCoefficientK: number;
  readonly verticalCoefficientK: number;
  readonly horizontalExponentAlpha: number;
  readonly verticalExponentAlpha: number;
  readonly coefficientK: number;
  readonly exponentAlpha: number;
  readonly specificAttenuationDbPerKilometer: number;
}

export type RainPathPrecipitationPhase = "liquid-rain-only" | "mixed-or-wet-snow" | "unknown";

export interface RainPathAttenuationInput {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly pathElevationAngleDegrees: number;
  readonly polarizationTiltAngleDegrees: number;
  /** Measured locally or obtained separately from ITU-R P.837; never inferred here. */
  readonly rainRateExceeded001MillimetersPerHour?: number;
  /** Defaults to 0.01%; P.530-19 equation (34) supports 0.001% through 1%. */
  readonly exceedancePercentage?: number;
  /** Required because the implemented method applies only to paths through liquid rain. */
  readonly precipitationPhase?: RainPathPrecipitationPhase;
  readonly provenance?: readonly DataProvenance[];
}

export interface RainPathAttenuationInputs {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly pathElevationAngleDegrees: number;
  readonly polarizationTiltAngleDegrees: number;
  readonly rainRateExceeded001MillimetersPerHour: number | null;
  readonly exceedancePercentage: number;
  readonly precipitationPhase: RainPathPrecipitationPhase | null;
}

export interface P530ReductionInputs {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly rainRateMillimetersPerHour: number;
}

export interface RainPathAttenuationValue {
  readonly recommendations: readonly RecommendationReference[];
  readonly inputs: RainPathAttenuationInputs;
  readonly coefficientK: number;
  readonly exponentAlpha: number;
  readonly specificAttenuationDbPerKilometer: number;
  readonly reductionEquationInputs: P530ReductionInputs;
  readonly reductionLimitsApplied: readonly (
    | "frequency-minimum-6-ghz"
    | "path-length-maximum-30-km"
    | "rain-rate-minimum-3-mm-per-hour"
  )[];
  readonly distanceReductionFactor: number;
  readonly effectivePathLengthKilometers: number;
  readonly attenuationExceeded001Db: number;
  readonly attenuationExceededDb: number;
  readonly exceedancePercentage: number;
}

export type RainPathAttenuationEvaluation =
  | { readonly status: "calculated"; readonly result: CalculationResult<RainPathAttenuationValue> }
  | ModelNotCalculated<RainPathAttenuationInputs>;

function curveFit(frequencyGigahertz: number, fit: CurveFit, logarithmicOutput: boolean): number {
  const logFrequency = Math.log10(frequencyGigahertz);
  let sum = 0;
  for (let index = 0; index < fit.a.length; index += 1) {
    const a = fit.a[index] as number;
    const b = fit.b[index] as number;
    const c = fit.c[index] as number;
    sum += a * Math.exp(-(((logFrequency - b) / c) ** 2));
  }
  const value = sum + fit.m * logFrequency + fit.offset;
  return logarithmicOutput ? 10 ** value : value;
}

function validateSpecificInput(input: RainSpecificAttenuationInput): void {
  const validation = new ValidationCollector();
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 1, 1_000);
  validation.atLeast("rainRateMillimetersPerHour", input.rainRateMillimetersPerHour, 0);
  validation.range("pathElevationAngleDegrees", input.pathElevationAngleDegrees, -90, 90);
  validation.range("polarizationTiltAngleDegrees", input.polarizationTiltAngleDegrees, 0, 90);
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
}

function calculateSpecificValue(input: RainSpecificAttenuationInput): RainSpecificAttenuationValue {
  validateSpecificInput(input);
  const horizontalCoefficientK = curveFit(input.frequencyGigahertz, KH, true);
  const verticalCoefficientK = curveFit(input.frequencyGigahertz, KV, true);
  const horizontalExponentAlpha = curveFit(input.frequencyGigahertz, ALPHA_H, false);
  const verticalExponentAlpha = curveFit(input.frequencyGigahertz, ALPHA_V, false);
  const elevationRadians = (input.pathElevationAngleDegrees * Math.PI) / 180;
  const tiltRadians = (input.polarizationTiltAngleDegrees * Math.PI) / 180;
  const geometryFactor = Math.cos(elevationRadians) ** 2 * Math.cos(2 * tiltRadians);
  const coefficientK =
    (horizontalCoefficientK +
      verticalCoefficientK +
      (horizontalCoefficientK - verticalCoefficientK) * geometryFactor) /
    2;
  const exponentAlpha =
    (horizontalCoefficientK * horizontalExponentAlpha +
      verticalCoefficientK * verticalExponentAlpha +
      (horizontalCoefficientK * horizontalExponentAlpha -
        verticalCoefficientK * verticalExponentAlpha) *
        geometryFactor) /
    (2 * coefficientK);

  const specificAttenuationDbPerKilometer =
    coefficientK * input.rainRateMillimetersPerHour ** exponentAlpha;
  const outputValidation = new ValidationCollector();
  outputValidation.finite("calculated.coefficientK", coefficientK);
  outputValidation.finite("calculated.exponentAlpha", exponentAlpha);
  outputValidation.finite(
    "calculated.specificAttenuationDbPerKilometer",
    specificAttenuationDbPerKilometer,
  );
  outputValidation.throwIfAny();

  return {
    recommendation: ITU_R_P838_3,
    inputs: {
      frequencyGigahertz: input.frequencyGigahertz,
      rainRateMillimetersPerHour: input.rainRateMillimetersPerHour,
      pathElevationAngleDegrees: input.pathElevationAngleDegrees,
      polarizationTiltAngleDegrees: input.polarizationTiltAngleDegrees,
    },
    horizontalCoefficientK,
    verticalCoefficientK,
    horizontalExponentAlpha,
    verticalExponentAlpha,
    coefficientK,
    exponentAlpha,
    specificAttenuationDbPerKilometer,
  };
}

function rainWarnings(
  frequencyGigahertz: number,
  provenance: readonly DataProvenance[] | undefined,
): CalculationWarning[] {
  const warnings = [...missingProvenanceWarning(provenance)];
  if (frequencyGigahertz < 5) {
    warnings.push({
      code: "RAIN_ATTENUATION_NORMALLY_NEGLIGIBLE_BELOW_5_GHZ",
      severity: "info",
      field: "frequencyGigahertz",
      message:
        "ITU-R P.530-19 states that rain attenuation can normally be ignored below about 5 GHz.",
    });
  }
  return warnings;
}

/** ITU-R P.838-3 equations (1)-(5), including arbitrary linear/circular geometry. */
export function calculateRainSpecificAttenuation(
  input: RainSpecificAttenuationInput,
): CalculationResult<RainSpecificAttenuationValue> {
  return calculationResult(
    calculateSpecificValue(input),
    {
      id: "itu-r-p838-3-rain-specific-attenuation",
      version: "P.838-3:2005-03/equations-1-5",
      assumptions: [
        "Rain rate has a one-minute integration time when used as R0.01 by P.530",
        "Polarization tilt is relative to horizontal: 0° horizontal, 90° vertical, 45° circular",
        "Only liquid-rain specific attenuation is represented",
      ],
    },
    input.provenance,
    rainWarnings(input.frequencyGigahertz, input.provenance),
  );
}

function pathInputs(input: RainPathAttenuationInput): RainPathAttenuationInputs {
  return {
    frequencyGigahertz: input.frequencyGigahertz,
    pathLengthKilometers: input.pathLengthKilometers,
    pathElevationAngleDegrees: input.pathElevationAngleDegrees,
    polarizationTiltAngleDegrees: input.polarizationTiltAngleDegrees,
    rainRateExceeded001MillimetersPerHour: input.rainRateExceeded001MillimetersPerHour ?? null,
    exceedancePercentage: input.exceedancePercentage ?? 0.01,
    precipitationPhase: input.precipitationPhase ?? null,
  };
}

function notCalculated(
  status: "missing-input" | "unsupported",
  reasonCode: string,
  message: string,
  missingInputs: readonly string[],
  inputs: RainPathAttenuationInputs,
  provenance: readonly DataProvenance[] | undefined,
): ModelNotCalculated<RainPathAttenuationInputs> {
  return {
    status,
    reasonCode,
    message,
    missingInputs,
    recommendations: [ITU_R_P838_3, ITU_R_P530_19],
    inputs,
    provenance: deduplicateProvenance(provenance),
    warnings: rainWarnings(inputs.frequencyGigahertz, provenance),
  };
}

/**
 * ITU-R P.530-19 §2.4.1 liquid-rain path attenuation, equations (32)-(36).
 *
 * The caller must supply R0.01 and affirm that the path is exposed only to liquid rain. This function
 * does not fetch P.837 climate data, infer a rain rate, or approximate the P.530 wet-snow method.
 */
export function evaluateRainPathAttenuation(
  input: RainPathAttenuationInput,
): RainPathAttenuationEvaluation {
  const inputs = pathInputs(input);
  const validation = new ValidationCollector();
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 1, 1_000);
  validation.greaterThan("pathLengthKilometers", input.pathLengthKilometers, 0);
  validation.range("pathElevationAngleDegrees", input.pathElevationAngleDegrees, -90, 90);
  validation.range("polarizationTiltAngleDegrees", input.polarizationTiltAngleDegrees, 0, 90);
  validation.range("exceedancePercentage", inputs.exceedancePercentage, 0.001, 1);
  if (input.rainRateExceeded001MillimetersPerHour !== undefined) {
    validation.greaterThan(
      "rainRateExceeded001MillimetersPerHour",
      input.rainRateExceeded001MillimetersPerHour,
      0,
    );
  }
  if (
    input.precipitationPhase !== undefined &&
    input.precipitationPhase !== "liquid-rain-only" &&
    input.precipitationPhase !== "mixed-or-wet-snow" &&
    input.precipitationPhase !== "unknown"
  ) {
    validation.add({
      field: "precipitationPhase",
      code: "UNSUPPORTED_VALUE",
      message: "must identify liquid rain, mixed/wet snow, or an unknown precipitation phase",
      value: input.precipitationPhase,
    });
  }
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  const missingInputs: string[] = [];
  if (input.rainRateExceeded001MillimetersPerHour === undefined) {
    missingInputs.push("rainRateExceeded001MillimetersPerHour");
  }
  if (input.precipitationPhase === undefined) missingInputs.push("precipitationPhase");
  if (missingInputs.length > 0) {
    return notCalculated(
      "missing-input",
      "P530_RAIN_PATH_INPUT_MISSING",
      "Rain path attenuation was not calculated because required climate or phase input is missing.",
      missingInputs,
      inputs,
      input.provenance,
    );
  }

  if (input.precipitationPhase !== "liquid-rain-only") {
    return notCalculated(
      "unsupported",
      "P530_WET_SNOW_NOT_IMPLEMENTED",
      "P.530-19 §2.4.1 is a liquid-rain method; mixed, wet-snow, or unknown paths require the separate melting-layer method.",
      [],
      inputs,
      input.provenance,
    );
  }
  if (input.frequencyGigahertz > 175 || input.pathLengthKilometers > 60) {
    return notCalculated(
      "unsupported",
      "P530_RAIN_PATH_OUTSIDE_VALIDATED_RANGE",
      "The implemented P.530-19 rain-only procedure is limited to at most 175 GHz and 60 km.",
      [],
      inputs,
      input.provenance,
    );
  }

  const rainRate = input.rainRateExceeded001MillimetersPerHour as number;
  const specific = calculateSpecificValue({
    frequencyGigahertz: input.frequencyGigahertz,
    rainRateMillimetersPerHour: rainRate,
    pathElevationAngleDegrees: input.pathElevationAngleDegrees,
    polarizationTiltAngleDegrees: input.polarizationTiltAngleDegrees,
    ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
  });
  const reductionEquationInputs: P530ReductionInputs = {
    frequencyGigahertz: Math.max(input.frequencyGigahertz, 6),
    pathLengthKilometers: Math.min(input.pathLengthKilometers, 30),
    rainRateMillimetersPerHour: Math.max(rainRate, 3),
  };
  const reductionLimitsApplied: RainPathAttenuationValue["reductionLimitsApplied"][number][] = [];
  if (input.frequencyGigahertz < 6) reductionLimitsApplied.push("frequency-minimum-6-ghz");
  if (input.pathLengthKilometers > 30) {
    reductionLimitsApplied.push("path-length-maximum-30-km");
  }
  if (rainRate < 3) reductionLimitsApplied.push("rain-rate-minimum-3-mm-per-hour");

  const bounded = reductionEquationInputs;
  const denominator =
    0.477 *
      bounded.pathLengthKilometers ** 0.633 *
      bounded.rainRateMillimetersPerHour ** (0.073 * specific.exponentAlpha) *
      bounded.frequencyGigahertz ** 0.123 -
    10.579 * (1 - Math.exp(-0.024 * bounded.pathLengthKilometers));
  if (!Number.isFinite(denominator) || denominator <= 0) {
    return notCalculated(
      "unsupported",
      "P530_RAIN_PATH_NUMERICALLY_UNRESOLVABLE",
      "The P.530-19 distance-reduction equation did not produce a finite positive denominator for these inputs.",
      [],
      inputs,
      input.provenance,
    );
  }
  const distanceReductionFactor = 1 / denominator;
  const effectivePathLengthKilometers = input.pathLengthKilometers * distanceReductionFactor;
  const attenuationExceeded001Db =
    specific.specificAttenuationDbPerKilometer * effectivePathLengthKilometers;

  const p = inputs.exceedancePercentage;
  const attenuationExceededDb = rainAttenuationAtPercentage(
    attenuationExceeded001Db,
    input.frequencyGigahertz,
    p,
  );
  if (
    !Number.isFinite(distanceReductionFactor) ||
    !Number.isFinite(effectivePathLengthKilometers) ||
    !Number.isFinite(attenuationExceeded001Db) ||
    !Number.isFinite(attenuationExceededDb)
  ) {
    return notCalculated(
      "unsupported",
      "P530_RAIN_PATH_NUMERICALLY_UNRESOLVABLE",
      "The P.530-19 rain path equations did not produce finite outputs for these inputs.",
      [],
      inputs,
      input.provenance,
    );
  }

  return {
    status: "calculated",
    result: calculationResult(
      {
        recommendations: [ITU_R_P838_3, ITU_R_P530_19],
        inputs,
        coefficientK: specific.coefficientK,
        exponentAlpha: specific.exponentAlpha,
        specificAttenuationDbPerKilometer: specific.specificAttenuationDbPerKilometer,
        reductionEquationInputs,
        reductionLimitsApplied,
        distanceReductionFactor,
        effectivePathLengthKilometers,
        attenuationExceeded001Db,
        attenuationExceededDb,
        exceedancePercentage: p,
      },
      {
        id: "itu-r-p530-19-liquid-rain-path-attenuation",
        version: "P.530-19:2025-09/section-2.4.1/equations-32-36+P.838-3",
        assumptions: [
          "The supplied R0.01 rain rate uses a one-minute integration time",
          "The full propagation path is exposed to liquid rain only",
          "No P.837 climate lookup, P.839 rain-height lookup, or wet-snow calculation is performed",
          "The P.530 equation (32) frequency, distance, and rain-rate guards are applied exactly",
        ],
      },
      input.provenance,
      rainWarnings(input.frequencyGigahertz, input.provenance),
    ),
  };
}
