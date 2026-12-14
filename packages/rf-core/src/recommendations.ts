import type { CalculationWarning, DataProvenance } from "./types.js";

/** Immutable identity for a standards document used by a calculation. */
export interface RecommendationReference {
  readonly organization: "ITU-R";
  readonly number: string;
  readonly revision: string;
  readonly approved: string;
  readonly title: string;
  readonly sourceUri: string;
}

export const ITU_R_P676_13 = Object.freeze({
  organization: "ITU-R",
  number: "P.676",
  revision: "P.676-13",
  approved: "2022-08",
  title: "Attenuation by atmospheric gases and related effects",
  sourceUri: "https://www.itu.int/rec/R-REC-P.676-13-202208-I/en",
} as const satisfies RecommendationReference);

export const ITU_R_P838_3 = Object.freeze({
  organization: "ITU-R",
  number: "P.838",
  revision: "P.838-3",
  approved: "2005-03",
  title: "Specific attenuation model for rain for use in prediction methods",
  sourceUri: "https://www.itu.int/rec/R-REC-P.838-3-200503-I/en",
} as const satisfies RecommendationReference);

export const ITU_R_P530_19 = Object.freeze({
  organization: "ITU-R",
  number: "P.530",
  revision: "P.530-19",
  approved: "2025-09",
  title:
    "Propagation data and prediction methods required for the design of terrestrial line-of-sight systems",
  sourceUri: "https://www.itu.int/rec/R-REC-P.530-19-202509-I/en",
} as const satisfies RecommendationReference);

export const ITU_R_P526_16 = Object.freeze({
  organization: "ITU-R",
  number: "P.526",
  revision: "P.526-16",
  approved: "2025-11",
  title: "Propagation by diffraction",
  sourceUri: "https://www.itu.int/rec/R-REC-P.526-16-202511-I/en",
} as const satisfies RecommendationReference);

export const ITU_R_P2108_1 = Object.freeze({
  organization: "ITU-R",
  number: "P.2108",
  revision: "P.2108-1",
  approved: "2021-09",
  title: "Prediction of clutter loss",
  sourceUri: "https://www.itu.int/rec/R-REC-P.2108-1-202109-I/en",
} as const satisfies RecommendationReference);

export type ModelNotCalculatedStatus = "missing-input" | "unsupported";

/**
 * Auditable non-numeric outcome for models that cannot honestly be evaluated.
 *
 * This is deliberately distinct from CalculationResult: a missing climate field or an unsupported
 * applicability case must never be represented as zero attenuation.
 */
export interface ModelNotCalculated<TInputs> {
  readonly status: ModelNotCalculatedStatus;
  readonly reasonCode: string;
  readonly message: string;
  readonly missingInputs: readonly string[];
  readonly recommendations: readonly RecommendationReference[];
  readonly inputs: TInputs;
  readonly provenance: readonly DataProvenance[];
  readonly warnings: readonly CalculationWarning[];
}

export const ITU_R_P841_5 = Object.freeze({
  organization: "ITU-R",
  number: "P.841",
  revision: "P.841-5",
  approved: "2016-09",
  title: "Conversion of annual statistics to worst-month statistics",
  sourceUri: "https://www.itu.int/rec/R-REC-P.841-5-201609-I/en",
} as const satisfies RecommendationReference);
