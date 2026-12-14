import { calculateMultipathFadeExceedance } from "./multipath-fading.js";
import { ITU_R_P530_19, type ModelNotCalculated } from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, CalculationWarning, DataProvenance } from "./types.js";
import { deduplicateProvenance, ValidationCollector, validateProvenance } from "./validation.js";

export type P530PathClearanceCondition =
  | "grazing-or-better-at-k-1.33"
  | "below-grazing-at-k-1.33"
  | "unknown";

export interface MultipathNonSelectiveInput {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly fadeDepthDb: number;
  readonly transmitterAntennaAltitudeMetersAmsl: number;
  readonly receiverAntennaAltitudeMetersAmsl: number;
  /** Mean terrain AMSL along the path. P.530 explicitly excludes trees. */
  readonly meanTerrainElevationMetersAmsl: number;
  readonly meanTerrainExcludesTrees?: boolean;
  /** Worst-month K in percent, supplied from measured fading or the integral LogK grid. */
  readonly geoclimaticFactorWorstMonthPercent?: number;
  /** Supplied from the integral dN75 grid or another documented source. */
  readonly refractivityIncreaseDnd75NUnits?: number;
  readonly pathClearanceCondition?: P530PathClearanceCondition;
  readonly provenance?: readonly DataProvenance[];
}

export interface MultipathNonSelectiveInputs {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly fadeDepthDb: number;
  readonly transmitterAntennaAltitudeMetersAmsl: number;
  readonly receiverAntennaAltitudeMetersAmsl: number;
  readonly meanTerrainElevationMetersAmsl: number;
  readonly meanTerrainExcludesTrees: boolean | null;
  readonly geoclimaticFactorWorstMonthPercent: number | null;
  readonly refractivityIncreaseDnd75NUnits: number | null;
  readonly pathClearanceCondition: P530PathClearanceCondition | null;
}

export interface MultipathNonSelectiveValue {
  readonly recommendation: typeof ITU_R_P530_19;
  readonly inputs: MultipathNonSelectiveInputs;
  readonly method: "short-path-zero" | "deep-fading-distribution" | "shallow-fading-distribution";
  readonly pathInclinationMilliradians: number;
  readonly meanPathTerrainClearanceMeters: number;
  readonly lowerAntennaAltitudeMetersAmsl: number;
  readonly subrefractiveParameter: number;
  readonly subrefractiveParameterLimit: number;
  readonly multipathOccurrenceFactorWorstMonthPercent: number;
  readonly transitionFadeDepthDb: number | null;
  readonly fadeExceedanceWorstMonthPercent: number;
  readonly nonSelectiveOutageProbabilityWorstMonth: number;
  readonly equivalentTimeAvailabilityWorstMonthPercent: number;
  readonly equivalentOutageSecondsPer30DayWorstMonth: number;
}

export type MultipathNonSelectiveEvaluation =
  | {
      readonly status: "calculated";
      readonly result: CalculationResult<MultipathNonSelectiveValue>;
    }
  | ModelNotCalculated<MultipathNonSelectiveInputs>;

function normalizedInputs(input: MultipathNonSelectiveInput): MultipathNonSelectiveInputs {
  return {
    frequencyGigahertz: input.frequencyGigahertz,
    pathLengthKilometers: input.pathLengthKilometers,
    fadeDepthDb: input.fadeDepthDb,
    transmitterAntennaAltitudeMetersAmsl: input.transmitterAntennaAltitudeMetersAmsl,
    receiverAntennaAltitudeMetersAmsl: input.receiverAntennaAltitudeMetersAmsl,
    meanTerrainElevationMetersAmsl: input.meanTerrainElevationMetersAmsl,
    meanTerrainExcludesTrees: input.meanTerrainExcludesTrees ?? null,
    geoclimaticFactorWorstMonthPercent: input.geoclimaticFactorWorstMonthPercent ?? null,
    refractivityIncreaseDnd75NUnits: input.refractivityIncreaseDnd75NUnits ?? null,
    pathClearanceCondition: input.pathClearanceCondition ?? null,
  };
}

function warnings(
  inputs: MultipathNonSelectiveInputs,
  provenance: readonly DataProvenance[] | undefined,
): CalculationWarning[] {
  const result = [...missingProvenanceWarning(provenance)];
  if (inputs.pathLengthKilometers <= 5) {
    result.push({
      code: "P530_WORST_MONTH_NOT_ANNUAL_SERVICE_AVAILABILITY",
      severity: "warning",
      message:
        "This is a non-selective clear-air average-worst-month time fraction, not annual contractual availability or total outage.",
    });
    return result;
  }
  if (inputs.pathLengthKilometers < 7.5)
    result.push({
      code: "P530_MULTIPATH_PATH_BELOW_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      field: "pathLengthKilometers",
      message:
        "P.530 applies the model above 5 km, but equation (7) was fitted using paths starting at 7.5 km.",
    });
  if (inputs.pathLengthKilometers > 300)
    result.push({
      code: "P530_MULTIPATH_PATH_ABOVE_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      field: "pathLengthKilometers",
      message: "The path length exceeds the 300 km upper end of the equation (7) fitting data.",
    });
  if (inputs.frequencyGigahertz > 37)
    result.push({
      code: "P530_MULTIPATH_FREQUENCY_ABOVE_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      field: "frequencyGigahertz",
      message:
        "P.530 permits use through at least 45 GHz, but equation (7) was fitted with data only through 37 GHz.",
    });
  const lowerAltitude = Math.min(
    inputs.transmitterAntennaAltitudeMetersAmsl,
    inputs.receiverAntennaAltitudeMetersAmsl,
  );
  if (lowerAltitude < 17 || lowerAltitude > 2_300)
    result.push({
      code: "P530_MULTIPATH_ALTITUDE_OUTSIDE_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      field: "transmitterAntennaAltitudeMetersAmsl",
      message: "The lower antenna altitude is outside the 17 m to 2 300 m fitting-data range.",
    });
  const pathInclinationMilliradians =
    Math.abs(
      inputs.receiverAntennaAltitudeMetersAmsl - inputs.transmitterAntennaAltitudeMetersAmsl,
    ) / inputs.pathLengthKilometers;
  if (pathInclinationMilliradians > 37)
    result.push({
      code: "P530_MULTIPATH_INCLINATION_OUTSIDE_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      message: "Path inclination exceeds the 37 mrad upper end of the equation (7) fitting data.",
    });
  const meanPathTerrainClearanceMeters =
    (inputs.receiverAntennaAltitudeMetersAmsl + inputs.transmitterAntennaAltitudeMetersAmsl) / 2 -
    inputs.pathLengthKilometers ** 2 / 102 -
    inputs.meanTerrainElevationMetersAmsl;
  if (meanPathTerrainClearanceMeters < 26 || meanPathTerrainClearanceMeters > 1_180)
    result.push({
      code: "P530_MULTIPATH_TERRAIN_CLEARANCE_OUTSIDE_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      field: "meanTerrainElevationMetersAmsl",
      message:
        "Mean path-terrain clearance is outside the 26 m to 1 180 m equation (7) fitting-data range.",
    });
  if (
    inputs.refractivityIncreaseDnd75NUnits !== null &&
    inputs.refractivityIncreaseDnd75NUnits > 54
  )
    result.push({
      code: "P530_DN75_OUTSIDE_EMPIRICAL_DATA_RANGE",
      severity: "warning",
      field: "refractivityIncreaseDnd75NUnits",
      message: "dN75 exceeds the 0 to 54 N-unit fitting-data range reported for equation (7).",
    });
  result.push({
    code: "P530_MULTIPATH_EMPIRICAL_PREDICTION_UNCERTAINTY",
    severity: "warning",
    message:
      "P.530 reports a 5.2 dB overall standard deviation of equation (7) prediction error, including year-to-year variability.",
  });
  result.push({
    code: "P530_WORST_MONTH_NOT_ANNUAL_SERVICE_AVAILABILITY",
    severity: "warning",
    message:
      "This is a non-selective clear-air average-worst-month time fraction, not annual contractual availability or total outage.",
  });
  return result;
}

function notCalculated(
  status: "missing-input" | "unsupported",
  reasonCode: string,
  message: string,
  missingInputs: readonly string[],
  inputs: MultipathNonSelectiveInputs,
  provenance: readonly DataProvenance[] | undefined,
): ModelNotCalculated<MultipathNonSelectiveInputs> {
  return {
    status,
    reasonCode,
    message,
    missingInputs,
    recommendations: [ITU_R_P530_19],
    inputs,
    provenance: deduplicateProvenance(provenance),
    warnings: warnings(inputs, provenance),
  };
}

/**
 * ITU-R P.530-19 §2.3.1 equations (5)-(13) and §2.3.6 equation (28), limited to
 * deep and shallow fading. Annual conversion is a separate, explicit time-statistics operation.
 */
export function evaluateMultipathNonSelectiveOutage(
  input: MultipathNonSelectiveInput,
): MultipathNonSelectiveEvaluation {
  const inputs = normalizedInputs(input);
  const validation = new ValidationCollector();
  validation.greaterThan("frequencyGigahertz", input.frequencyGigahertz, 0);
  validation.greaterThan("pathLengthKilometers", input.pathLengthKilometers, 0);
  validation.atLeast("fadeDepthDb", input.fadeDepthDb, 0);
  validation.finite(
    "transmitterAntennaAltitudeMetersAmsl",
    input.transmitterAntennaAltitudeMetersAmsl,
  );
  validation.finite("receiverAntennaAltitudeMetersAmsl", input.receiverAntennaAltitudeMetersAmsl);
  validation.finite("meanTerrainElevationMetersAmsl", input.meanTerrainElevationMetersAmsl);
  if (input.geoclimaticFactorWorstMonthPercent !== undefined)
    validation.greaterThan(
      "geoclimaticFactorWorstMonthPercent",
      input.geoclimaticFactorWorstMonthPercent,
      0,
    );
  if (input.refractivityIncreaseDnd75NUnits !== undefined)
    validation.atLeast("refractivityIncreaseDnd75NUnits", input.refractivityIncreaseDnd75NUnits, 0);
  if (
    input.pathClearanceCondition !== undefined &&
    !["grazing-or-better-at-k-1.33", "below-grazing-at-k-1.33", "unknown"].includes(
      input.pathClearanceCondition,
    )
  )
    validation.add({
      field: "pathClearanceCondition",
      code: "UNSUPPORTED_VALUE",
      message: "must state the k=1.33 grazing-clearance applicability condition",
      value: input.pathClearanceCondition,
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  if (input.pathLengthKilometers <= 5) {
    const pathInclinationMilliradians =
      Math.abs(
        input.receiverAntennaAltitudeMetersAmsl - input.transmitterAntennaAltitudeMetersAmsl,
      ) / input.pathLengthKilometers;
    const meanPathTerrainClearanceMeters =
      (input.receiverAntennaAltitudeMetersAmsl + input.transmitterAntennaAltitudeMetersAmsl) / 2 -
      input.pathLengthKilometers ** 2 / 102 -
      input.meanTerrainElevationMetersAmsl;
    return {
      status: "calculated",
      result: calculationResult(
        {
          recommendation: ITU_R_P530_19,
          inputs,
          method: "short-path-zero",
          pathInclinationMilliradians,
          meanPathTerrainClearanceMeters,
          lowerAntennaAltitudeMetersAmsl: Math.min(
            input.transmitterAntennaAltitudeMetersAmsl,
            input.receiverAntennaAltitudeMetersAmsl,
          ),
          subrefractiveParameter: 0,
          subrefractiveParameterLimit: 0,
          multipathOccurrenceFactorWorstMonthPercent: 0,
          transitionFadeDepthDb: null,
          fadeExceedanceWorstMonthPercent: 0,
          nonSelectiveOutageProbabilityWorstMonth: 0,
          equivalentTimeAvailabilityWorstMonthPercent: 100,
          equivalentOutageSecondsPer30DayWorstMonth: 0,
        },
        {
          id: "itu-r-p530-19-short-path-multipath-zero",
          version: "P.530-19:2025-09/section-2.3.1/short-path-rule+equation-28",
          assumptions: [
            "P.530 states that multipath fading and enhancement may be set to zero for paths no longer than 5 km",
            "The result covers non-selective clear-air outage only",
          ],
        },
        input.provenance,
        warnings(inputs, input.provenance),
      ),
    };
  }

  const missingInputs: string[] = [];
  if (input.geoclimaticFactorWorstMonthPercent === undefined)
    missingInputs.push("geoclimaticFactorWorstMonthPercent");
  if (input.refractivityIncreaseDnd75NUnits === undefined)
    missingInputs.push("refractivityIncreaseDnd75NUnits");
  if (input.pathClearanceCondition === undefined) missingInputs.push("pathClearanceCondition");
  if (input.meanTerrainExcludesTrees === undefined) missingInputs.push("meanTerrainExcludesTrees");
  if (missingInputs.length > 0)
    return notCalculated(
      "missing-input",
      "P530_MULTIPATH_INPUT_MISSING",
      "Multipath outage was not calculated because required geoclimatic or path-profile facts are missing.",
      missingInputs,
      inputs,
      input.provenance,
    );
  if (input.pathClearanceCondition !== "grazing-or-better-at-k-1.33")
    return notCalculated(
      input.pathClearanceCondition === "unknown" ? "missing-input" : "unsupported",
      input.pathClearanceCondition === "unknown"
        ? "P530_MULTIPATH_CLEARANCE_UNKNOWN"
        : "P530_MULTIPATH_CLEARANCE_NOT_APPLICABLE",
      "Equation (7) was derived for links with at least grazing line-of-sight clearance at k = 1.33.",
      input.pathClearanceCondition === "unknown" ? ["pathClearanceCondition"] : [],
      inputs,
      input.provenance,
    );
  if (!input.meanTerrainExcludesTrees)
    return notCalculated(
      "unsupported",
      "P530_MULTIPATH_TERRAIN_DEFINITION_NOT_APPLICABLE",
      "P.530 equation (6) requires mean terrain elevation excluding trees.",
      [],
      inputs,
      input.provenance,
    );
  const minimumFrequencyGigahertz = 15 / input.pathLengthKilometers;
  if (input.frequencyGigahertz < minimumFrequencyGigahertz || input.frequencyGigahertz > 45)
    return notCalculated(
      "unsupported",
      "P530_MULTIPATH_FREQUENCY_NOT_APPLICABLE",
      `The implemented equation (7) branch requires ${minimumFrequencyGigahertz} GHz or higher for this path and is bounded at 45 GHz.`,
      [],
      inputs,
      input.provenance,
    );

  const distance = input.pathLengthKilometers;
  const frequency = input.frequencyGigahertz;
  const transmitter = input.transmitterAntennaAltitudeMetersAmsl;
  const receiver = input.receiverAntennaAltitudeMetersAmsl;
  const pathInclinationMilliradians = Math.abs(receiver - transmitter) / distance;
  const meanPathTerrainClearanceMeters =
    (receiver + transmitter) / 2 - distance ** 2 / 102 - input.meanTerrainElevationMetersAmsl;
  const lowerAntennaAltitudeMetersAmsl = Math.min(transmitter, receiver);
  const dnd75 = input.refractivityIncreaseDnd75NUnits as number;
  const subrefractiveUnbounded =
    (dnd75 / 50) ** 1.8 * Math.exp(-meanPathTerrainClearanceMeters / (2.5 * Math.sqrt(distance)));
  const subrefractiveParameterLimit = (dnd75 * distance ** 1.5 * Math.sqrt(frequency)) / 24_730;
  const subrefractiveParameter = Math.min(subrefractiveUnbounded, subrefractiveParameterLimit);
  const exponent =
    -0.376 * Math.tanh((meanPathTerrainClearanceMeters - 147) / 125) -
    0.334 * pathInclinationMilliradians ** 0.39 -
    0.00027 * lowerAntennaAltitudeMetersAmsl +
    17.85 * subrefractiveParameter;
  const multipathOccurrenceFactorWorstMonthPercent =
    (input.geoclimaticFactorWorstMonthPercent as number) *
    distance ** 3.51 *
    (frequency ** 2 + 13) ** 0.447 *
    10 ** exponent;
  const transitionFadeDepthDb = 25 + 1.2 * Math.log10(multipathOccurrenceFactorWorstMonthPercent);
  if (
    input.fadeDepthDb < transitionFadeDepthDb &&
    multipathOccurrenceFactorWorstMonthPercent >= 2000
  )
    return notCalculated(
      "unsupported",
      "P530_SHALLOW_FADING_OCCURRENCE_LIMIT",
      "The all-percentage shallow-fading procedure is bounded to p0 below 2000% where P.530 guarantees a monotonic curve.",
      [],
      inputs,
      input.provenance,
    );
  if (
    !Number.isFinite(multipathOccurrenceFactorWorstMonthPercent) ||
    multipathOccurrenceFactorWorstMonthPercent <= 0
  )
    return notCalculated(
      "unsupported",
      "P530_MULTIPATH_NUMERICALLY_UNRESOLVABLE",
      "The occurrence factor must be finite and positive.",
      [],
      inputs,
      input.provenance,
    );
  const fading = calculateMultipathFadeExceedance(
    multipathOccurrenceFactorWorstMonthPercent,
    input.fadeDepthDb,
  );
  const { fadeExceedanceWorstMonthPercent } = fading;
  if (
    !Number.isFinite(fadeExceedanceWorstMonthPercent) ||
    fadeExceedanceWorstMonthPercent < 0 ||
    fadeExceedanceWorstMonthPercent > 100
  )
    return notCalculated(
      "unsupported",
      "P530_MULTIPATH_NUMERICALLY_UNRESOLVABLE",
      "The P.530 deep-fading equations did not produce a physical exceedance percentage.",
      [],
      inputs,
      input.provenance,
    );
  const nonSelectiveOutageProbabilityWorstMonth = fadeExceedanceWorstMonthPercent / 100;

  return {
    status: "calculated",
    result: calculationResult(
      {
        recommendation: ITU_R_P530_19,
        inputs,
        method: fading.method,
        pathInclinationMilliradians,
        meanPathTerrainClearanceMeters,
        lowerAntennaAltitudeMetersAmsl,
        subrefractiveParameter,
        subrefractiveParameterLimit,
        multipathOccurrenceFactorWorstMonthPercent,
        transitionFadeDepthDb,
        fadeExceedanceWorstMonthPercent,
        nonSelectiveOutageProbabilityWorstMonth,
        equivalentTimeAvailabilityWorstMonthPercent: 100 - fadeExceedanceWorstMonthPercent,
        equivalentOutageSecondsPer30DayWorstMonth:
          nonSelectiveOutageProbabilityWorstMonth * 30 * 24 * 60 * 60,
      },
      {
        id: "itu-r-p530-19-multipath-non-selective-outage",
        version: "P.530-19:2025-09/sections-2.3.1,2.3.2,2.3.6/equations-5-18,28",
        assumptions: [
          "The supplied K is the average-worst-month geoclimatic factor in percent",
          "The supplied dN75 is sourced independently and is not inferred from location",
          "Mean terrain elevation excludes trees and the path has at least grazing clearance at k = 1.33",
          "Deep and shallow non-selective clear-air fade exceedance are calculated",
          "No annual conversion, selective fading, diversity, rain, XPD, interference, or total outage is included",
        ],
      },
      input.provenance,
      warnings(inputs, input.provenance),
    ),
  };
}
