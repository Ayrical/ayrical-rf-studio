import { ITU_R_P841_5 } from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export type PropagationTimeBasis = "average-year" | "average-worst-month";
const Q1 = 2.85;
const BETA = 0.13;
const LOW = (Q1 / 12) ** (1 / BETA);
const PLATEAU = Q1 * 3 ** -BETA;
const HIGH_EXPONENT = Math.log(PLATEAU) / Math.log(0.3);

/** Full P.841-5 Annex 1 equations (1)-(4), global multipath/terrestrial attenuation parameters. */
export function convertPropagationTimePercentage(input: {
  percentage: number;
  from: PropagationTimeBasis;
  provenance?: readonly DataProvenance[];
}) {
  const validation = new ValidationCollector();
  validation.range("percentage", input.percentage, 0, 100);
  if (!["average-year", "average-worst-month"].includes(input.from))
    validation.add({
      field: "from",
      code: "UNSUPPORTED_VALUE",
      message: "must specify average-year or average-worst-month",
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const percentage = input.percentage;
  let annualPercent: number;
  let worstMonthPercent: number;
  let branch: "upper-ratio" | "power" | "plateau" | "high-percentage";
  if (input.from === "average-year") {
    annualPercent = percentage;
    branch =
      percentage <= LOW
        ? "upper-ratio"
        : percentage <= 3
          ? "power"
          : percentage <= 30
            ? "plateau"
            : "high-percentage";
    const ratio =
      branch === "upper-ratio"
        ? 12
        : branch === "power"
          ? Q1 * percentage ** -BETA
          : branch === "plateau"
            ? PLATEAU
            : PLATEAU * (percentage / 30) ** HIGH_EXPONENT;
    worstMonthPercent = percentage * ratio;
  } else {
    worstMonthPercent = percentage;
    branch =
      percentage <= 12 * LOW
        ? "upper-ratio"
        : percentage <= 3 * PLATEAU
          ? "power"
          : percentage <= 30 * PLATEAU
            ? "plateau"
            : "high-percentage";
    annualPercent =
      branch === "upper-ratio"
        ? percentage / 12
        : branch === "power"
          ? (percentage / Q1) ** (1 / (1 - BETA))
          : branch === "plateau"
            ? percentage / PLATEAU
            : ((percentage * 30 ** HIGH_EXPONENT) / PLATEAU) ** (1 / (1 + HIGH_EXPONENT));
  }
  // Exact endpoints avoid floating-point residue at the 100% identity.
  if (percentage === 100) {
    annualPercent = 100;
    worstMonthPercent = 100;
  }
  return calculationResult(
    {
      recommendation: ITU_R_P841_5,
      inputs: { percentage, from: input.from },
      annualPercent,
      worstMonthPercent,
      conversionRatio: annualPercent === 0 ? 12 : worstMonthPercent / annualPercent,
      branch,
      parameters: { q1: Q1, beta: BETA },
    },
    {
      id: "itu-r-p841-5-global-time-conversion",
      version: "P.841-5:2016-09/annex-1/equations-1-4/global-2.85-0.13",
      assumptions: [
        "Percentages refer to the same impairment threshold",
        "Global planning parameters for multipath or terrestrial rain attenuation; no rain-rate or regional parameter substitution",
        "A long-term time exceedance is not an event-duration service availability metric",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}
