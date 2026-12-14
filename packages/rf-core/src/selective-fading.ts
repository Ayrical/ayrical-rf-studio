import { ITU_R_P530_19 } from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export type SelectiveSignature =
  | {
      method: "normalized-system-parameters";
      baudPeriodNanoseconds: number;
      minimumPhaseKn: number;
      nonMinimumPhaseKn: number;
    }
  | { method: "measured-signatures"; minimumPhase: SignatureLobe; nonMinimumPhase: SignatureLobe };
export interface SignatureLobe {
  widthGigahertz: number;
  depthDb: number;
  referenceDelayNanoseconds: number;
}

/** Eq. (102), stable near zero; the occurrence factor can exceed 100%. */
export function multipathActivity(occurrenceFactorPercent: number) {
  return -Math.expm1(-0.2 * (occurrenceFactorPercent / 100) ** 0.75);
}

/** P.530-19 §5.1; parameters must describe the actual modem/equalizer at the chosen BER threshold. */
export function calculateSelectiveFadingOutage(input: {
  pathLengthKilometers: number;
  occurrenceFactorWorstMonthPercent: number;
  signature: SelectiveSignature;
  provenance?: readonly DataProvenance[];
}) {
  const validation = new ValidationCollector();
  validation.greaterThan("pathLengthKilometers", input.pathLengthKilometers, 0);
  validation.atLeast(
    "occurrenceFactorWorstMonthPercent",
    input.occurrenceFactorWorstMonthPercent,
    0,
  );
  const signature = input.signature;
  if (signature.method === "normalized-system-parameters") {
    validation.greaterThan("signature.baudPeriodNanoseconds", signature.baudPeriodNanoseconds, 0);
    validation.atLeast("signature.minimumPhaseKn", signature.minimumPhaseKn, 0);
    validation.atLeast("signature.nonMinimumPhaseKn", signature.nonMinimumPhaseKn, 0);
  } else if (signature.method === "measured-signatures") {
    for (const [name, lobe] of [
      ["minimumPhase", signature.minimumPhase],
      ["nonMinimumPhase", signature.nonMinimumPhase],
    ] as const) {
      validation.atLeast(`signature.${name}.widthGigahertz`, lobe.widthGigahertz, 0);
      validation.finite(`signature.${name}.depthDb`, lobe.depthDb);
      validation.greaterThan(
        `signature.${name}.referenceDelayNanoseconds`,
        Math.abs(lobe.referenceDelayNanoseconds),
        0,
      );
    }
  } else
    validation.add({
      field: "signature.method",
      code: "UNSUPPORTED_VALUE",
      message: "requires normalized system parameters or measured signatures",
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const meanDelayNanoseconds = 0.7 * (input.pathLengthKilometers / 50) ** 1.3;
  const activity = multipathActivity(input.occurrenceFactorWorstMonthPercent);
  const lobeFactor = (lobe: SignatureLobe) =>
    (lobe.widthGigahertz * 10 ** (-lobe.depthDb / 20)) / Math.abs(lobe.referenceDelayNanoseconds);
  const factor =
    signature.method === "normalized-system-parameters"
      ? (signature.minimumPhaseKn + signature.nonMinimumPhaseKn) /
        signature.baudPeriodNanoseconds ** 2
      : lobeFactor(signature.minimumPhase) + lobeFactor(signature.nonMinimumPhase);
  const outageProbabilityWorstMonth = 2.15 * activity * meanDelayNanoseconds ** 2 * factor;
  validation.range("calculated.outageProbabilityWorstMonth", outageProbabilityWorstMonth, 0, 1);
  validation.throwIfAny();
  return calculationResult(
    {
      recommendation: ITU_R_P530_19,
      inputs: {
        pathLengthKilometers: input.pathLengthKilometers,
        occurrenceFactorWorstMonthPercent: input.occurrenceFactorWorstMonthPercent,
        signature,
      },
      meanDelayNanoseconds,
      multipathActivity: activity,
      outageProbabilityWorstMonth,
    },
    {
      id: "itu-r-p530-19-selective-fading-outage",
      version: "P.530-19:2025-09/sections-4.1,5.1/equations-102,116-118",
      assumptions: [
        "Unprotected digital system at the documented BER threshold",
        "Signature parameters are measured or sourced for the configured modem, modulation and equalizer under F.1093; modulation names do not supply Kn",
        "Worst-month propagation error-performance probability, not contractual service availability",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}
