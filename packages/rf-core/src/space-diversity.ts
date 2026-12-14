import { ITU_R_P530_19 } from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import { multipathActivity } from "./selective-fading.js";
import type { DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

/** Reviewed empirical range of P.530-19 §6.2.4/6.2.5.1, maximum-power combining. */
export function calculateSpaceDiversityOutage(input: {
  pathLengthKilometers: number;
  frequencyGigahertz: number;
  occurrenceFactorWorstMonthPercent: number;
  verticalSeparationMeters: number;
  netGainDifferenceDb: number;
  fadeMarginDb: number;
  nonSelectiveOutageProbability: number;
  selectiveOutageProbability: number;
  overlandPath: boolean;
  provenance?: readonly DataProvenance[];
}) {
  const validation = new ValidationCollector();
  validation.range("pathLengthKilometers", input.pathLengthKilometers, 43, 240);
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 2, 11);
  validation.range("verticalSeparationMeters", input.verticalSeparationMeters, 3, 23);
  validation.greaterThan(
    "occurrenceFactorWorstMonthPercent",
    input.occurrenceFactorWorstMonthPercent,
    0,
  );
  validation.atLeast("netGainDifferenceDb", input.netGainDifferenceDb, 0);
  validation.atLeast(
    "fadeMarginDb",
    input.fadeMarginDb,
    Math.max(0, 25 + 1.2 * Math.log10(input.occurrenceFactorWorstMonthPercent)),
  );
  validation.range("nonSelectiveOutageProbability", input.nonSelectiveOutageProbability, 0, 1);
  validation.range("selectiveOutageProbability", input.selectiveOutageProbability, 0, 1);
  if (input.overlandPath !== true)
    validation.add({
      field: "overlandPath",
      code: "UNSUPPORTED_VALUE",
      message: "must establish an overland path for this space-diversity model",
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const p0 = input.occurrenceFactorWorstMonthPercent;
  const activity = multipathActivity(p0);
  const knsSquared = Math.exp(
    (-0.0004 *
      input.verticalSeparationMeters ** 0.87 *
      input.frequencyGigahertz ** -0.12 *
      input.pathLengthKilometers ** 0.48 *
      p0 ** -0.04) /
      activity,
  );
  const improvementFactor =
    ((100 * activity) / p0) *
    (1 - knsSquared * (1 - (p0 / (100 * activity)) * 10 ** (-input.fadeMarginDb / 10))) *
    10 ** ((input.fadeMarginDb - input.netGainDifferenceDb) / 10);
  const combined = combineSpaceDiversityOutage({
    activity,
    knsSquared,
    improvementFactor,
    nonSelectiveOutageProbability: input.nonSelectiveOutageProbability,
    selectiveOutageProbability: input.selectiveOutageProbability,
  });
  const {
    rw,
    ksSquared,
    nonSelectiveDiversityOutageProbability,
    selectiveDiversityOutageProbability,
    outageProbabilityWorstMonth,
  } = combined;
  const { provenance, ...inputs } = input;
  return calculationResult(
    {
      recommendation: ITU_R_P530_19,
      inputs,
      multipathActivity: activity,
      nonSelectiveCorrelationSquared: knsSquared,
      amplitudeCorrelation: rw,
      selectiveCorrelationSquared: ksSquared,
      improvementFactor,
      nonSelectiveDiversityOutageProbability,
      selectiveDiversityOutageProbability,
      outageProbabilityWorstMonth,
    },
    {
      id: "itu-r-p530-19-vertical-space-diversity-outage",
      version: "P.530-19:2025-09/sections-6.2.4,6.2.5.1/equations-155-162",
      assumptions: [
        "Overland path, deep fading, maximum-power combining",
        "Bounded to measured range 43-240 km, 2-11 GHz, 3-23 m separation",
        "Gain imbalance includes feeder losses at both receive inputs",
        "Frequency, angle, route diversity and other combiners are not represented by this method",
      ],
    },
    provenance,
    missingProvenanceWarning(provenance),
  );
}

/** P.530-19 equations (158)-(162), also used to validate unchanged stages against archived ITU vectors. */
export function combineSpaceDiversityOutage(input: {
  activity: number;
  knsSquared: number;
  improvementFactor: number;
  nonSelectiveOutageProbability: number;
  selectiveOutageProbability: number;
}) {
  const { activity, knsSquared, improvementFactor } = input;
  const validation = new ValidationCollector();
  validation.range("activity", activity, Number.MIN_VALUE, 1);
  validation.range("knsSquared", knsSquared, 0, 1 - Number.EPSILON);
  validation.greaterThan("improvementFactor", improvementFactor, 0);
  validation.range("nonSelectiveOutageProbability", input.nonSelectiveOutageProbability, 0, 1);
  validation.range("selectiveOutageProbability", input.selectiveOutageProbability, 0, 1);
  validation.throwIfAny();
  const rw =
    knsSquared <= 0.26
      ? 1 - 0.9746 * (1 - knsSquared) ** 2.17
      : 1 - 0.6921 * (1 - knsSquared) ** 1.034;
  const ksSquared =
    rw <= 0.5
      ? 0.8238
      : rw <= 0.9628
        ? 1 - 0.195 * (1 - rw) ** (0.109 - 0.13 * Math.log10(1 - rw))
        : 1 - 0.3957 * (1 - rw) ** 0.5136;
  const nonSelectiveDiversityOutageProbability =
    input.nonSelectiveOutageProbability / improvementFactor;
  const selectiveDiversityOutageProbability =
    input.selectiveOutageProbability ** 2 / (activity * (1 - ksSquared));
  const outageProbabilityWorstMonth =
    (selectiveDiversityOutageProbability ** 0.75 +
      nonSelectiveDiversityOutageProbability ** 0.75) **
    (4 / 3);
  validation.range("calculated.outageProbabilityWorstMonth", outageProbabilityWorstMonth, 0, 1);
  validation.throwIfAny();
  return {
    rw,
    ksSquared,
    nonSelectiveDiversityOutageProbability,
    selectiveDiversityOutageProbability,
    outageProbabilityWorstMonth,
  };
}
