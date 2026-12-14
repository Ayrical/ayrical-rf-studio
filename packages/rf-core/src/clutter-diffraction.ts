import {
  ITU_R_P526_16,
  ITU_R_P530_19,
  ITU_R_P2108_1,
  type ModelNotCalculated,
  type RecommendationReference,
} from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, CalculationWarning, DataProvenance } from "./types.js";
import { deduplicateProvenance, ValidationCollector, validateProvenance } from "./validation.js";

export type P530DiffractionTerrain = "average" | "single-knife-edge" | "smooth-earth" | "irregular";
export type ObstructionClutterTreatment =
  | "included-in-obstruction-clearance"
  | "not-included"
  | "unknown";

export interface AverageTerrainDiffractionInput {
  readonly frequencyGigahertz: number;
  readonly distanceFromTransmitterKilometers: number;
  readonly distanceToReceiverKilometers: number;
  /** P.530 h: positive below the ray path, negative above it. */
  readonly pathClearanceAboveObstructionMeters: number;
  readonly terrainModel?: P530DiffractionTerrain;
  readonly clutterTreatment?: ObstructionClutterTreatment;
  readonly provenance?: readonly DataProvenance[];
}

export interface AverageTerrainDiffractionInputs {
  readonly frequencyGigahertz: number;
  readonly distanceFromTransmitterKilometers: number;
  readonly distanceToReceiverKilometers: number;
  readonly pathClearanceAboveObstructionMeters: number;
  readonly terrainModel: P530DiffractionTerrain | null;
  readonly clutterTreatment: ObstructionClutterTreatment | null;
}

export interface AverageTerrainDiffractionValue {
  readonly recommendation: typeof ITU_R_P530_19;
  readonly inputs: AverageTerrainDiffractionInputs;
  readonly pathLengthKilometers: number;
  readonly firstFresnelRadiusMeters: number;
  readonly normalizedClearance: number;
  readonly estimatedDiffractionLossDb: number;
  readonly equationUse: "stated-range" | "design-extrapolation-6-to-15-db";
}

export type AverageTerrainDiffractionEvaluation =
  | {
      readonly status: "calculated";
      readonly result: CalculationResult<AverageTerrainDiffractionValue>;
    }
  | ModelNotCalculated<AverageTerrainDiffractionInputs>;

function diffractionInputs(input: AverageTerrainDiffractionInput): AverageTerrainDiffractionInputs {
  return {
    frequencyGigahertz: input.frequencyGigahertz,
    distanceFromTransmitterKilometers: input.distanceFromTransmitterKilometers,
    distanceToReceiverKilometers: input.distanceToReceiverKilometers,
    pathClearanceAboveObstructionMeters: input.pathClearanceAboveObstructionMeters,
    terrainModel: input.terrainModel ?? null,
    clutterTreatment: input.clutterTreatment ?? null,
  };
}

function notCalculated<TInputs>(
  status: "missing-input" | "unsupported",
  reasonCode: string,
  message: string,
  missingInputs: readonly string[],
  recommendations: readonly RecommendationReference[],
  inputs: TInputs,
  provenance: readonly DataProvenance[] | undefined,
  warnings: readonly CalculationWarning[],
): ModelNotCalculated<TInputs> {
  return {
    status,
    reasonCode,
    message,
    missingInputs,
    recommendations,
    inputs,
    provenance: deduplicateProvenance(provenance),
    warnings,
  };
}

/** ITU-R P.530-19 §2.2.1 equations (2)-(3), for the average-terrain approximation only. */
export function evaluateAverageTerrainDiffractionLoss(
  input: AverageTerrainDiffractionInput,
): AverageTerrainDiffractionEvaluation {
  const inputs = diffractionInputs(input);
  const validation = new ValidationCollector();
  validation.greaterThan("frequencyGigahertz", input.frequencyGigahertz, 0);
  validation.greaterThan(
    "distanceFromTransmitterKilometers",
    input.distanceFromTransmitterKilometers,
    0,
  );
  validation.greaterThan("distanceToReceiverKilometers", input.distanceToReceiverKilometers, 0);
  validation.finite(
    "pathClearanceAboveObstructionMeters",
    input.pathClearanceAboveObstructionMeters,
  );
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const baseWarnings: CalculationWarning[] = [
    ...missingProvenanceWarning(input.provenance),
    {
      code: "P530_AVERAGE_TERRAIN_APPROXIMATION",
      severity: "warning",
      message:
        "This screening estimate does not replace P.526 geometry-specific diffraction for a surveyed path.",
    },
  ];
  const missingInputs = [];
  if (input.terrainModel === undefined) missingInputs.push("terrainModel");
  if (input.clutterTreatment === undefined) missingInputs.push("clutterTreatment");
  if (missingInputs.length > 0)
    return notCalculated(
      "missing-input",
      "P530_DIFFRACTION_APPLICABILITY_MISSING",
      "Diffraction loss was not calculated because terrain or clutter applicability is unstated.",
      missingInputs,
      [ITU_R_P530_19, ITU_R_P526_16],
      inputs,
      input.provenance,
      baseWarnings,
    );
  if (input.terrainModel !== "average")
    return notCalculated(
      "unsupported",
      "P530_AVERAGE_TERRAIN_MODEL_NOT_APPLICABLE",
      "P.530 equation (2) is an average-terrain approximation; use the applicable P.526 method for knife-edge, smooth-Earth, or irregular terrain.",
      [],
      [ITU_R_P530_19, ITU_R_P526_16],
      inputs,
      input.provenance,
      baseWarnings,
    );
  if (input.clutterTreatment !== "included-in-obstruction-clearance")
    return notCalculated(
      input.clutterTreatment === "unknown" ? "missing-input" : "unsupported",
      "P530_DIFFRACTION_CLUTTER_NOT_ACCOUNTED",
      "P.530 states that diffraction depends on terrain and vegetation; the significant obstruction clearance must account for known surface clutter.",
      input.clutterTreatment === "unknown" ? ["clutterTreatment"] : [],
      [ITU_R_P530_19, ITU_R_P526_16],
      inputs,
      input.provenance,
      baseWarnings,
    );
  const pathLengthKilometers =
    input.distanceFromTransmitterKilometers + input.distanceToReceiverKilometers;
  const firstFresnelRadiusMeters =
    17.3 *
    Math.sqrt(
      (input.distanceFromTransmitterKilometers * input.distanceToReceiverKilometers) /
        (input.frequencyGigahertz * pathLengthKilometers),
    );
  const normalizedClearance = input.pathClearanceAboveObstructionMeters / firstFresnelRadiusMeters;
  const estimatedDiffractionLossDb = 10 - 20 * normalizedClearance;
  if (estimatedDiffractionLossDb < 6)
    return notCalculated(
      "unsupported",
      "P530_DIFFRACTION_BELOW_EXTRAPOLATED_RANGE",
      "P.530 equation (2) is stated above about 15 dB and only extrapolated by the Recommendation down to 6 dB for link design.",
      [],
      [ITU_R_P530_19, ITU_R_P526_16],
      inputs,
      input.provenance,
      baseWarnings,
    );
  const equationUse =
    estimatedDiffractionLossDb >= 15 ? "stated-range" : "design-extrapolation-6-to-15-db";
  const resultWarnings = [...baseWarnings];
  if (equationUse === "design-extrapolation-6-to-15-db")
    resultWarnings.push({
      code: "P530_DIFFRACTION_DESIGN_EXTRAPOLATION",
      severity: "warning",
      message:
        "The estimate is in the 6 dB to 15 dB range where P.530 says equation (2) is extrapolated for link designers.",
    });
  return {
    status: "calculated",
    result: calculationResult(
      {
        recommendation: ITU_R_P530_19,
        inputs,
        pathLengthKilometers,
        firstFresnelRadiusMeters,
        normalizedClearance,
        estimatedDiffractionLossDb,
        equationUse,
      },
      {
        id: "itu-r-p530-19-average-terrain-diffraction",
        version: "P.530-19:2025-09/section-2.2.1/equations-2-3",
        assumptions: [
          "The significant obstruction represents average terrain",
          "Known vegetation/building clutter is already included in obstruction clearance",
          "The result is not a P.526 knife-edge, smooth-Earth, or irregular-terrain calculation",
        ],
      },
      input.provenance,
      resultWarnings,
    ),
  };
}

export type TerrestrialClutterEnvironment = "urban-or-suburban" | "other" | "unknown";
export type TerminalHeightCondition = "well-below-clutter" | "not-well-below-clutter" | "unknown";
export type UnderlyingClutterAccounting = "not-accounted" | "already-accounted" | "unknown";

export interface TerrestrialClutterLossInput {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly percentageLocations: number;
  readonly clutteredTerminalCount: 1 | 2;
  readonly environment?: TerrestrialClutterEnvironment;
  readonly terminalHeightCondition?: TerminalHeightCondition;
  readonly underlyingModelClutterAccounting?: UnderlyingClutterAccounting;
  readonly provenance?: readonly DataProvenance[];
}

export interface TerrestrialClutterLossInputs {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly percentageLocations: number;
  readonly clutteredTerminalCount: 1 | 2;
  readonly environment: TerrestrialClutterEnvironment | null;
  readonly terminalHeightCondition: TerminalHeightCondition | null;
  readonly underlyingModelClutterAccounting: UnderlyingClutterAccounting | null;
}

export interface TerrestrialClutterLossValue {
  readonly recommendation: typeof ITU_R_P2108_1;
  readonly inverseComplementaryNormalMethod: typeof NTIA_ITM_INVERSE_COMPLEMENTARY_NORMAL_METHOD;
  readonly inputs: TerrestrialClutterLossInputs;
  readonly longRangeMedianComponentDb: number;
  readonly shortRangeMedianComponentDb: number;
  readonly combinedStandardDeviationDb: number;
  readonly inverseComplementaryNormalQuantile: number;
  readonly uncappedClutterLossDb: number;
  readonly maximumClutterLossDb: number;
  readonly clutterLossDb: number;
  readonly maximumLimitApplied: boolean;
}

export const NTIA_ITM_INVERSE_COMPLEMENTARY_NORMAL_METHOD = Object.freeze({
  organization: "NTIA Institute for Telecommunication Sciences",
  implementation: "Irregular Terrain Model v1.3",
  upstreamRevision: "183ad95bd813a8be11009df396e1c631356864b2",
  formula: "Abramowitz and Stegun 26.2.23",
  sourceUri:
    "https://github.com/NTIA/itm/blob/183ad95bd813a8be11009df396e1c631356864b2/src/InverseComplementaryCumulativeDistributionFunction.cpp",
  documentedMaximumAbsoluteError: 4.5e-4,
} as const);

export type TerrestrialClutterLossEvaluation =
  | {
      readonly status: "calculated";
      readonly result: CalculationResult<TerrestrialClutterLossValue>;
    }
  | ModelNotCalculated<TerrestrialClutterLossInputs>;

/** NTIA ITM's Formula 26.2.23 implementation; absolute approximation error is documented below 4.5e-4. */
export function inverseComplementaryNormalDistribution(probability: number): number {
  const validation = new ValidationCollector();
  validation.greaterThan("probability", probability, 0);
  if (probability >= 1)
    validation.add({
      field: "probability",
      code: "OUT_OF_RANGE",
      message: "must be less than 1",
      value: probability,
    });
  validation.throwIfAny();
  const c0 = 2.515516;
  const c1 = 0.802853;
  const c2 = 0.010328;
  const d1 = 1.432788;
  const d2 = 0.189269;
  const d3 = 0.001308;
  const x = probability > 0.5 ? 1 - probability : probability;
  const t = Math.sqrt(-2 * Math.log(x));
  const zeta = ((c2 * t + c1) * t + c0) / (((d3 * t + d2) * t + d1) * t + 1);
  const quantile = t - zeta;
  return probability > 0.5 ? -quantile : quantile;
}

function clutterInputs(input: TerrestrialClutterLossInput): TerrestrialClutterLossInputs {
  return {
    frequencyGigahertz: input.frequencyGigahertz,
    pathLengthKilometers: input.pathLengthKilometers,
    percentageLocations: input.percentageLocations,
    clutteredTerminalCount: input.clutteredTerminalCount,
    environment: input.environment ?? null,
    terminalHeightCondition: input.terminalHeightCondition ?? null,
    underlyingModelClutterAccounting: input.underlyingModelClutterAccounting ?? null,
  };
}

function clutterComponents(frequency: number, distance: number, percentage: number) {
  const longRangeMedianComponentDb =
    -2 * Math.log10(10 ** (-5 * Math.log10(frequency) - 12.5) + 10 ** -16.5);
  const shortRangeMedianComponentDb =
    32.98 + 23.9 * Math.log10(distance) + 3 * Math.log10(frequency);
  const longWeight = 10 ** (-0.2 * longRangeMedianComponentDb);
  const shortWeight = 10 ** (-0.2 * shortRangeMedianComponentDb);
  const combinedPower = longWeight + shortWeight;
  const combinedStandardDeviationDb = Math.sqrt(
    (4 ** 2 * longWeight + 6 ** 2 * shortWeight) / combinedPower,
  );
  const inverseComplementaryNormalQuantile = inverseComplementaryNormalDistribution(
    percentage / 100,
  );
  return {
    longRangeMedianComponentDb,
    shortRangeMedianComponentDb,
    combinedStandardDeviationDb,
    inverseComplementaryNormalQuantile,
    clutterLossDb:
      -5 * Math.log10(combinedPower) -
      combinedStandardDeviationDb * inverseComplementaryNormalQuantile,
  };
}

/** ITU-R P.2108-1 §3.2 equations (3)-(6), terrestrial urban/suburban statistical clutter. */
export function evaluateTerrestrialStatisticalClutterLoss(
  input: TerrestrialClutterLossInput,
): TerrestrialClutterLossEvaluation {
  const inputs = clutterInputs(input);
  const validation = new ValidationCollector();
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 0.5, 67);
  validation.greaterThan("pathLengthKilometers", input.pathLengthKilometers, 0);
  validation.greaterThan("percentageLocations", input.percentageLocations, 0);
  if (input.percentageLocations >= 100)
    validation.add({
      field: "percentageLocations",
      code: "OUT_OF_RANGE",
      message: "must be less than 100",
      value: input.percentageLocations,
    });
  if (input.clutteredTerminalCount !== 1 && input.clutteredTerminalCount !== 2)
    validation.add({
      field: "clutteredTerminalCount",
      code: "UNSUPPORTED_VALUE",
      message: "must be one or two cluttered path terminals",
      value: input.clutteredTerminalCount,
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const baseWarnings: CalculationWarning[] = [
    ...missingProvenanceWarning(input.provenance),
    {
      code: "P2108_STATISTICAL_CLUTTER_NOT_SITE_SPECIFIC",
      severity: "warning",
      message:
        "P.2108 §3.2 predicts a location distribution and does not replace surveyed building or vegetation geometry.",
    },
  ];
  const missingInputs: string[] = [];
  if (input.environment === undefined) missingInputs.push("environment");
  if (input.terminalHeightCondition === undefined) missingInputs.push("terminalHeightCondition");
  if (input.underlyingModelClutterAccounting === undefined)
    missingInputs.push("underlyingModelClutterAccounting");
  if (missingInputs.length > 0)
    return notCalculated(
      "missing-input",
      "P2108_TERRESTRIAL_CLUTTER_APPLICABILITY_MISSING",
      "Statistical clutter loss was not calculated because required environment or model-accounting facts are missing.",
      missingInputs,
      [ITU_R_P2108_1],
      inputs,
      input.provenance,
      baseWarnings,
    );
  if (input.environment !== "urban-or-suburban")
    return notCalculated(
      "unsupported",
      "P2108_TERRESTRIAL_CLUTTER_ENVIRONMENT_NOT_APPLICABLE",
      "P.2108-1 §3.2 is specified for urban and suburban clutter.",
      [],
      [ITU_R_P2108_1],
      inputs,
      input.provenance,
      baseWarnings,
    );
  if (input.terminalHeightCondition !== "well-below-clutter")
    return notCalculated(
      input.terminalHeightCondition === "unknown" ? "missing-input" : "unsupported",
      "P2108_TERRESTRIAL_CLUTTER_HEIGHT_NOT_APPLICABLE",
      "P.2108-1 §3.2 requires terrestrial terminal heights well below clutter height; its measurements used heights up to 6 m AGL.",
      input.terminalHeightCondition === "unknown" ? ["terminalHeightCondition"] : [],
      [ITU_R_P2108_1],
      inputs,
      input.provenance,
      baseWarnings,
    );
  if (input.underlyingModelClutterAccounting !== "not-accounted")
    return notCalculated(
      input.underlyingModelClutterAccounting === "unknown" ? "missing-input" : "unsupported",
      "P2108_TERRESTRIAL_CLUTTER_DOUBLE_COUNTING",
      "The P.2108 correction must not be added when the underlying path-loss model already accounts for clutter.",
      input.underlyingModelClutterAccounting === "unknown"
        ? ["underlyingModelClutterAccounting"]
        : [],
      [ITU_R_P2108_1],
      inputs,
      input.provenance,
      baseWarnings,
    );
  const minimumDistance = input.clutteredTerminalCount === 1 ? 0.25 : 1;
  if (input.pathLengthKilometers < minimumDistance)
    return notCalculated(
      "unsupported",
      "P2108_TERRESTRIAL_CLUTTER_PATH_TOO_SHORT",
      `P.2108-1 §3.2 requires at least ${minimumDistance} km when the correction is applied at ${input.clutteredTerminalCount === 1 ? "one terminal" : "both terminals"}.`,
      [],
      [ITU_R_P2108_1],
      inputs,
      input.provenance,
      baseWarnings,
    );
  const uncapped = clutterComponents(
    input.frequencyGigahertz,
    input.pathLengthKilometers,
    input.percentageLocations,
  );
  const maximumClutterLossDb = clutterComponents(
    input.frequencyGigahertz,
    2,
    input.percentageLocations,
  ).clutterLossDb;
  const clutterLossDb = Math.min(uncapped.clutterLossDb, maximumClutterLossDb);
  return {
    status: "calculated",
    result: calculationResult(
      {
        recommendation: ITU_R_P2108_1,
        inverseComplementaryNormalMethod: NTIA_ITM_INVERSE_COMPLEMENTARY_NORMAL_METHOD,
        inputs,
        longRangeMedianComponentDb: uncapped.longRangeMedianComponentDb,
        shortRangeMedianComponentDb: uncapped.shortRangeMedianComponentDb,
        combinedStandardDeviationDb: uncapped.combinedStandardDeviationDb,
        inverseComplementaryNormalQuantile: uncapped.inverseComplementaryNormalQuantile,
        uncappedClutterLossDb: uncapped.clutterLossDb,
        maximumClutterLossDb,
        clutterLossDb,
        maximumLimitApplied: clutterLossDb < uncapped.clutterLossDb,
      },
      {
        id: "itu-r-p2108-1-terrestrial-statistical-clutter",
        version: "P.2108-1:2021-09/section-3.2/equations-3-6",
        assumptions: [
          "Urban or suburban terminal clutter with terminal height well below representative clutter height",
          "The underlying propagation model does not already include clutter",
          "The result is a statistical loss not exceeded for the supplied percentage of locations",
          "The inverse complementary normal approximation matches the NTIA ITM Formula 26.2.23 implementation",
        ],
      },
      input.provenance,
      baseWarnings,
    ),
  };
}
