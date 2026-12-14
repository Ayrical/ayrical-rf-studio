import { latestRfCalculation, type RfCalculationRecord } from "@ayrical-rf/project-core";

export { calculationCommitOrder, latestRfCalculation } from "@ayrical-rf/project-core";

import type { Severity } from "../components/StatusBanner";
import type { PlannedLink } from "../types";
import { CALCULATION_FAILED_MESSAGE, missingCalculationInputMessage } from "./rfCalculationCopy";

/**
 * Evidence-driven link confidence (item 04).
 *
 * The Inspector's confidence banner and checklist used to be HARDCODED — a
 * permanent "Preliminary only" / "Limited" that ignored `analysisStatus` and every
 * durable calculation. A warning that never changes teaches users to ignore it,
 * inverting the staleness system the product is built on. This module derives the
 * banner and checklist purely from facts the app already holds, so the UI can only
 * ever claim what the ledger actually attests.
 *
 * FAIL-CLOSED precedence: among the latest attempt for each calculation model, a
 * failed or blocked calculation outranks a stale one, which outranks a
 * recorded-current one, which outranks a preliminary geodesic-only link. Superseded
 * attempts from the same model do not permanently poison the current confidence.
 *
 * Honesty boundary: the Inspector has geodesic evidence and the durable RF
 * calculation ledger, but NOT the terrain/LOS/Fresnel analysis (that lives in the
 * ProfileTray). So the "recorded" copy speaks only to what the calculations attest
 * (free-space path loss). We never assert "terrain verified · LOS clear" from here.
 */

export type LinkConfidenceLevel = "preliminary" | "recorded" | "stale" | "blocked" | "failed";

export type EvidenceState = "satisfied" | "not-evaluated" | "contradicted";

export interface EvidenceRow {
  readonly key: string;
  readonly label: string;
  readonly state: EvidenceState;
  readonly detail: string;
}

export interface LinkConfidence {
  readonly level: LinkConfidenceLevel;
  readonly severity: Severity;
  /** Bold banner state line. */
  readonly headline: string;
  /** Supporting banner text. */
  readonly detail: string;
  /** Computed pill label replacing the old hardcoded "Limited" — "N of M verified". */
  readonly summary: string;
  /** Present only for failed/blocked levels; retained for diagnostics, not normal UI copy. */
  readonly failureCode: string | undefined;
  /** Present for a failed calculation so the UI can disclose redacted technical context. */
  readonly failureMessage: string | undefined;
  /** True only when a recorded calculation is stale — gates the Recalculate action. */
  readonly canRecalculate: boolean;
  readonly checklist: readonly EvidenceRow[];
}

const FSPL_MODEL_ID = "free-space-path-loss";
const EMPTY_CALCULATION_COMMIT_ORDER: ReadonlyMap<string, number> = new Map();

function firstWithStatus(
  calculations: readonly RfCalculationRecord[],
  status: RfCalculationRecord["status"],
): RfCalculationRecord | undefined {
  return calculations.find((calculation) => calculation.status === status);
}

function latestAttemptPerModel(
  calculations: readonly RfCalculationRecord[],
  commitOrder: ReadonlyMap<string, number>,
): readonly RfCalculationRecord[] {
  const byModel = new Map<string, RfCalculationRecord[]>();
  for (const calculation of calculations) {
    const modelCalculations = byModel.get(calculation.model.id) ?? [];
    modelCalculations.push(calculation);
    byModel.set(calculation.model.id, modelCalculations);
  }
  return [...byModel.values()].flatMap((modelCalculations) => {
    const latest = latestRfCalculation(modelCalculations, commitOrder);
    return latest ? [latest] : [];
  });
}

function geodesicEvidenceDetail(link: PlannedLink): string {
  const model = [link.geodesicEvidence.calculationId, ...link.geodesicEvidence.assumptions].join(
    " · ",
  );
  return link.geodesicEvidence.warnings.length > 0
    ? `${model} · ${link.geodesicEvidence.warnings.length} model warning(s) recorded`
    : `${model} · recorded with input provenance`;
}

/**
 * Compose the confidence view model for a selected link from its planned-link view
 * and the durable RF calculations recorded against it.
 */
export function deriveLinkConfidence(
  link: PlannedLink,
  allCalculations: readonly RfCalculationRecord[],
  calculationCommitOrder: ReadonlyMap<string, number> = EMPTY_CALCULATION_COMMIT_ORDER,
): LinkConfidence {
  const calculations = latestAttemptPerModel(
    allCalculations.filter(({ rfLinkId }) => rfLinkId === link.id),
    calculationCommitOrder,
  );
  const failed = firstWithStatus(calculations, "failed");
  const blocked = firstWithStatus(calculations, "blocked");
  const stale = firstWithStatus(calculations, "stale");
  const complete = firstWithStatus(calculations, "complete");
  const hasRecordedFspl = calculations.some(
    (calculation) => calculation.model.id === FSPL_MODEL_ID && calculation.status === "complete",
  );

  // --- Checklist: one row per class of evidence, three glyph states. -----------
  const geodesic: EvidenceRow = {
    key: "geodesic",
    label: "Geodesic distance & bearing",
    state: link.geodesicEvidence.provenance.length > 0 ? "satisfied" : "not-evaluated",
    detail: geodesicEvidenceDetail(link),
  };
  const fspl: EvidenceRow = {
    key: "fspl",
    label: "Free-space path loss",
    state: failed || blocked ? "contradicted" : hasRecordedFspl ? "satisfied" : "not-evaluated",
    detail:
      failed || blocked
        ? "Latest recorded attempt did not complete"
        : hasRecordedFspl
          ? "Audited free-space baseline recorded"
          : "No durable free-space calculation recorded",
  };
  const rfChain: EvidenceRow = {
    key: "rf-chain",
    label: "RF chain (Rx power, fade margin)",
    // Never fabricated: these are null in the view until real inputs are recorded.
    state:
      link.receiveLevelDbm !== null && link.fadeMarginDb !== null ? "satisfied" : "not-evaluated",
    detail: link.scalarBudgetEvidence
      ? link.fadeMarginDb === null
        ? "Current scalar received power is recorded; receiver sensitivity is still needed for fade margin."
        : "Current scalar received power and fade margin are recorded for endpoint A to B."
      : "A current, matching scalar budget has not been recorded",
  };
  const hasCurrentRecord = Boolean(complete || link.scalarBudgetEvidence);
  const currency: EvidenceRow = {
    key: "currency",
    label: "Recorded calculation is current",
    state: stale ? "contradicted" : hasCurrentRecord ? "satisfied" : "not-evaluated",
    detail: stale
      ? (stale.stalenessReason ?? "Inputs changed after the recorded calculation")
      : hasCurrentRecord
        ? "Recorded inputs still match the current link"
        : "Nothing recorded to verify",
  };
  const checklist: readonly EvidenceRow[] = [geodesic, fspl, rfChain, currency];
  const satisfiedCount = checklist.filter((row) => row.state === "satisfied").length;
  const summary = `${satisfiedCount} of ${checklist.length} verified`;

  const base = { summary, checklist } as const;

  if (failed) {
    return {
      ...base,
      level: "failed",
      severity: "danger",
      headline: "Results couldn't be calculated",
      detail: CALCULATION_FAILED_MESSAGE,
      failureCode: failed.failure?.code ?? "CALCULATION_FAILED",
      failureMessage: failed.failure?.message,
      canRecalculate: false,
    };
  }
  if (blocked) {
    return {
      ...base,
      level: "blocked",
      severity: "warn",
      headline: "More information needed",
      detail: blocked.missingInputs[0]
        ? missingCalculationInputMessage(blocked.missingInputs[0].path)
        : "Add the missing link information before calculating these results.",
      failureCode: blocked.missingInputs[0]?.path ?? "CALCULATION_BLOCKED",
      failureMessage: undefined,
      canRecalculate: false,
    };
  }
  if (stale) {
    return {
      ...base,
      level: "stale",
      severity: "stale",
      headline: "Results need updating",
      detail:
        "The link changed after these results were calculated. Recalculate before using them.",
      failureCode: undefined,
      failureMessage: undefined,
      canRecalculate: true,
    };
  }
  if (link.scalarBudgetEvidence) {
    return {
      ...base,
      level: "recorded",
      severity: link.fadeMarginDb !== null && link.fadeMarginDb < 0 ? "warn" : "neutral",
      headline: "Scalar link budget recorded",
      detail:
        "Endpoint A to B estimate from recorded power, gains and losses. Review its assumptions; this is not an availability or capacity prediction.",
      failureCode: undefined,
      failureMessage: undefined,
      canRecalculate: false,
    };
  }
  if (hasRecordedFspl) {
    return {
      ...base,
      level: "recorded",
      severity: "ok",
      headline: "Free-space path loss recorded",
      detail:
        "Ideal unobstructed loss is recorded and current. Terrain, RF chain, and availability remain unmodeled.",
      failureCode: undefined,
      failureMessage: undefined,
      canRecalculate: false,
    };
  }
  return {
    ...base,
    level: "preliminary",
    severity: "neutral",
    headline: "Preliminary — geodesic only",
    detail: "Distance and bearing are computed; received power and fade margin are not calculated.",
    failureCode: undefined,
    failureMessage: undefined,
    canRecalculate: false,
  };
}
