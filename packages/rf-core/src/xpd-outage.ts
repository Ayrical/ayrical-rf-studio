import { ITU_R_P530_19 } from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import { multipathActivity } from "./selective-fading.js";
import type { DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export interface ClearAirXpdInput {
  occurrenceFactorWorstMonthPercent: number;
  guaranteedBoresightXpdDb: number;
  carrierToInterferenceAtBerDb: number;
  xpicImprovementDb: number;
  transmitAntennas:
    | { kind: "single" }
    | { kind: "dual"; verticalSeparationMeters: number; wavelengthMeters: number };
  provenance?: readonly DataProvenance[];
}
/** P.530-19 §4.1. Both polarizations must refer to the same BER threshold. */
export function calculateClearAirXpdOutage(input: ClearAirXpdInput) {
  const validation = new ValidationCollector();
  validation.atLeast(
    "occurrenceFactorWorstMonthPercent",
    input.occurrenceFactorWorstMonthPercent,
    0,
  );
  validation.atLeast("guaranteedBoresightXpdDb", input.guaranteedBoresightXpdDb, 0);
  validation.finite("carrierToInterferenceAtBerDb", input.carrierToInterferenceAtBerDb);
  validation.atLeast("xpicImprovementDb", input.xpicImprovementDb, 0);
  if (input.transmitAntennas.kind === "dual") {
    validation.atLeast(
      "transmitAntennas.verticalSeparationMeters",
      input.transmitAntennas.verticalSeparationMeters,
      0,
    );
    validation.greaterThan(
      "transmitAntennas.wavelengthMeters",
      input.transmitAntennas.wavelengthMeters,
      0,
    );
  } else if (input.transmitAntennas.kind !== "single")
    validation.add({
      field: "transmitAntennas.kind",
      code: "UNSUPPORTED_VALUE",
      message: "requires single or dual transmit antennas",
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const xpd0Db = Math.min(input.guaranteedBoresightXpdDb + 5, 40);
  const activity = multipathActivity(input.occurrenceFactorWorstMonthPercent);
  const kxp =
    input.transmitAntennas.kind === "single"
      ? 0.7
      : 1 -
        0.3 *
          Math.exp(
            -4e-6 *
              (input.transmitAntennas.verticalSeparationMeters /
                input.transmitAntennas.wavelengthMeters) **
                2,
          );
  // Algebraic cancellation of P0 avoids 0/0 and log(0) on the zero-multipath branch.
  const outageProbabilityWorstMonth =
    kxp *
    activity *
    10 ** ((input.carrierToInterferenceAtBerDb - input.xpicImprovementDb - xpd0Db) / 10);
  validation.range("calculated.outageProbabilityWorstMonth", outageProbabilityWorstMonth, 0, 1);
  validation.throwIfAny();
  const { provenance, ...inputs } = input;
  return calculationResult(
    {
      recommendation: ITU_R_P530_19,
      inputs,
      xpd0Db,
      multipathActivity: activity,
      kxp,
      outageProbabilityWorstMonth,
    },
    {
      id: "itu-r-p530-19-clear-air-xpd-outage",
      version: "P.530-19:2025-09/section-4.1/equations-101-107",
      assumptions: [
        "Manufacturer guaranteed minimum of transmit/receive boresight XPD",
        "BER-specific C/I and measured XPIC improvement; no typical XPIC gain assumed",
        "Worst-month clear-air cross-polarization outage",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}

export interface RainXpdInput {
  frequencyGigahertz: number;
  attenuation001Db: number;
  u0Db: number;
  carrierToInterferenceAtBerDb: number;
  xpicImprovementDb: number;
  provenance?: readonly DataProvenance[];
}
/** P.530-19 §4.2.2; caller must establish small-angle horizontal/vertical applicability. */
export function calculateRainXpdOutage(input: RainXpdInput) {
  const validation = new ValidationCollector();
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 8, 35);
  validation.greaterThan("attenuation001Db", input.attenuation001Db, 0);
  validation.finite("u0Db", input.u0Db);
  validation.finite("carrierToInterferenceAtBerDb", input.carrierToInterferenceAtBerDb);
  validation.atLeast("xpicImprovementDb", input.xpicImprovementDb, 0);
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const u = input.u0Db + 30 * Math.log10(input.frequencyGigahertz);
  const v = input.frequencyGigahertz <= 20 ? 12.8 * input.frequencyGigahertz ** 0.19 : 22.6;
  const equivalentAttenuationDb =
    10 ** ((u - input.carrierToInterferenceAtBerDb + input.xpicImprovementDb) / v);
  const m = Math.min(
    40,
    23.26 * Math.log10(equivalentAttenuationDb / (0.12 * input.attenuation001Db)),
  );
  const n = (-12.7 + Math.sqrt(161.23 - 4 * m)) / 2;
  validation.finite("calculated.n", n);
  validation.throwIfAny();
  const withinRange = n >= -3 && n <= 0;
  const probability = withinRange ? 10 ** (n - 2) : null;
  const annualProbabilityBounds =
    probability !== null
      ? { lower: probability, upper: probability }
      : n < -3
        ? { lower: 0, upper: 1e-5 }
        : { lower: 0.01, upper: 1 };
  const { provenance, ...inputs } = input;
  return calculationResult(
    {
      recommendation: ITU_R_P530_19,
      inputs,
      u,
      v,
      equivalentAttenuationDb,
      m,
      n,
      status: withinRange ? "calculated" : "bounded",
      outageProbabilityAnnual: probability,
      annualProbabilityBounds,
    },
    {
      id: "itu-r-p530-19-rain-xpd-outage",
      version: "P.530-19:2025-09/section-4.2/equations-108-115",
      assumptions: [
        "Small path elevation angle and horizontal/vertical polarization applicability reviewed",
        "Sourced U0 and BER-specific interference/XPIC parameters",
        "Equation (114) valid only for -3 <= n <= 0; outside that range only probability bounds are reported",
      ],
    },
    input.provenance,
    [
      ...missingProvenanceWarning(input.provenance),
      ...(!withinRange
        ? [
            {
              code: "P530_RAIN_XPD_OUTSIDE_TIME_RANGE",
              severity: "warning" as const,
              message:
                "The equivalent attenuation lies outside the validated time range; no exact extrapolated probability is reported.",
            },
          ]
        : []),
    ],
  );
}
