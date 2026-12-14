/**
 * Guided named-revision compare and restore (issue #15) — the pure, DOM-free layer behind the
 * History drawer's revision preview and its restore-as-a-new-scenario flow.
 *
 * Two jobs, both about telling the truth rather than guessing:
 *
 * 1. **Preview.** {@link compareProjectRevisions} is asked for real per-record changes, not the
 *    one-change probe the first thin surface used to get counts. Its `RevisionDiff` carries no
 *    limitation sentence, so this module composes one, mirroring the wording of the scenario
 *    comparison's `limitation`: the entry list is a deterministic bounded prefix while the counts
 *    cover every change. A marker that cannot be compared reports *why* — a scenario removed from
 *    the project is a different fact from a history that cannot be read, and the old bare `catch {}`
 *    collapsed both into a shrug.
 *
 * 2. **Restore.** {@link planRestoreScenarioFromRevision} is a plan, not a write, and it signals
 *    every failure by throwing. A dialog needs to *show* the problem next to the field that causes
 *    it, so this module returns a discriminated outcome instead, with one user-actionable message
 *    per failure. Preconditions the desktop can evaluate itself (head drift, a missing historical
 *    scenario, a name already in use) are checked here so the reported kind is exact rather than
 *    recovered from an error message.
 *
 * Restore never resets the project head and never discards later work: it appends one transaction
 * that creates a new draft scenario at the current head.
 */

import {
  compareProjectRevisions,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  listNamedRevisions,
  type NamedRevision,
  type OmittedScenarioEvidence,
  type ProjectLedger,
  type ProjectState,
  type Provenance,
  planRestoreScenarioFromRevision,
  type RestoreScenarioFromRevisionPlan,
  type RevisionChange,
  type RevisionChangeKind,
  type Scenario,
  stateAtRevision,
} from "@ayrical-rf/project-core";

/** Enough per-record detail to review a marker without turning the drawer into a data dump. */
export const PREVIEW_MAX_CHANGES = 200;
export const PREVIEW_MAX_PATHS_PER_CHANGE = 25;
const PREVIEW_MAX_SERIALIZED_BYTES = 256 * 1024;

export interface RevisionPreviewLimits {
  readonly maxChanges: number;
  readonly maxPathsPerChange: number;
  readonly maxSerializedBytes: number;
}

export type RevisionPreviewUnavailableReason = "scenario-removed" | "comparison-failed";

export type RevisionPreview =
  | {
      readonly status: "ready";
      readonly marker: NamedRevision;
      /** Deterministic bounded prefix of the changes; `counts` still covers every change. */
      readonly changes: readonly RevisionChange[];
      readonly counts: Readonly<Record<RevisionChangeKind, number>>;
      readonly totalChangeCount: number;
      readonly truncated: boolean;
      /** Entries whose changed-path list was itself bounded. */
      readonly pathsTruncatedCount: number;
      readonly disclosure: string;
    }
  | {
      readonly status: "unavailable";
      readonly marker: NamedRevision;
      readonly reason: RevisionPreviewUnavailableReason;
      readonly message: string;
    };

const LIST_DISCLOSURE =
  "Each entry is one record created, updated or deleted since this marker, with its changed field paths; the counts cover every change.";

function disclosure(
  limits: RevisionPreviewLimits,
  shownCount: number,
  totalChangeCount: number,
  truncated: boolean,
  pathsTruncatedCount: number,
): string {
  const bounded = truncated
    ? ` The list was bounded by the preview limits and holds the first ${shownCount} of ${totalChangeCount} changes in the deterministic order above.`
    : "";
  const paths =
    pathsTruncatedCount === 0
      ? ""
      : ` ${pathsTruncatedCount} entr${pathsTruncatedCount === 1 ? "y lists" : "ies list"} only the first ${limits.maxPathsPerChange} changed field path${limits.maxPathsPerChange === 1 ? "" : "s"}.`;
  return `${LIST_DISCLOSURE}${bounded}${paths}`;
}

/**
 * Changes between a marker's protected revision and the current head.
 *
 * Scoped to the marker's scenario when it names one. A scenario that has since been deleted is
 * reported as removed rather than as an unexplained comparison failure — that marker's work is
 * still recoverable through restore, which is exactly what the message has to say.
 */
export function previewNamedRevision(
  ledger: ProjectLedger,
  marker: NamedRevision,
  currentRevision: number,
  overrides: Partial<RevisionPreviewLimits> = {},
): RevisionPreview {
  const limits: RevisionPreviewLimits = {
    maxChanges: overrides.maxChanges ?? PREVIEW_MAX_CHANGES,
    maxPathsPerChange: overrides.maxPathsPerChange ?? PREVIEW_MAX_PATHS_PER_CHANGE,
    maxSerializedBytes: overrides.maxSerializedBytes ?? PREVIEW_MAX_SERIALIZED_BYTES,
  };
  const scenarioId = marker.scenarioId;
  if (scenarioId !== undefined && !hasScenario(currentState(ledger), scenarioId)) {
    return {
      status: "unavailable",
      marker,
      reason: "scenario-removed",
      message: `Scenario “${scenarioId}” is no longer in this project, so changes since this marker cannot be scoped to it. Restore it as a new scenario to recover the records this marker protects.`,
    };
  }
  try {
    const diff = compareProjectRevisions(ledger, marker.projectRevision, currentRevision, {
      ...(scenarioId === undefined ? {} : { scenarioId }),
      maxChanges: limits.maxChanges,
      maxPathsPerChange: limits.maxPathsPerChange,
      maxSerializedBytes: limits.maxSerializedBytes,
    });
    const totalChangeCount = diff.counts.created + diff.counts.updated + diff.counts.deleted;
    const pathsTruncatedCount = diff.changes.filter(({ pathsTruncated }) => pathsTruncated).length;
    return {
      status: "ready",
      marker,
      changes: diff.changes,
      counts: diff.counts,
      totalChangeCount,
      truncated: diff.truncated,
      pathsTruncatedCount,
      disclosure: disclosure(
        limits,
        diff.changes.length,
        totalChangeCount,
        diff.truncated,
        pathsTruncatedCount,
      ),
    };
  } catch (error) {
    return {
      status: "unavailable",
      marker,
      reason: "comparison-failed",
      message: `Changes since this marker cannot be computed from the current history: ${
        error instanceof Error ? error.message : "the stored history could not be replayed"
      }.`,
    };
  }
}

/**
 * Counts only. `RevisionDiff.counts` is computed over every change *before* the entry list is
 * bounded, so the cheapest possible bound still returns exact created/updated/deleted totals for
 * the marker list, without materializing an entry list nobody reads.
 */
export function countNamedRevisionChanges(
  ledger: ProjectLedger,
  marker: NamedRevision,
  currentRevision: number,
): RevisionPreview {
  return previewNamedRevision(ledger, marker, currentRevision, {
    maxChanges: 1,
    maxPathsPerChange: 1,
  });
}

export interface RestoreSourceOption {
  readonly id: string;
  readonly name: string;
  readonly state: Scenario["state"];
  /**
   * False when the scenario has since been deleted from the project. Restoring it is still
   * supported — the domain records a fork manifest instead of a lineage reference — so the choice
   * has to stay offered, labelled for what it is.
   */
  readonly presentAtHead: boolean;
}

/** The scenarios that existed when the marker was named — the only valid restore sources. */
export function restoreSourceOptions(
  ledger: ProjectLedger,
  marker: NamedRevision,
): readonly RestoreSourceOption[] {
  let historical: ProjectState;
  try {
    historical = stateAtRevision(ledger, marker.projectRevision);
  } catch {
    return [];
  }
  const head = currentState(ledger);
  return historical.scenarios
    .map((scenario) => ({
      id: scenario.id,
      name: scenario.name,
      state: scenario.state,
      presentAtHead: hasScenario(head, scenario.id),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export type RestoreFailureKind =
  | "stale-revision"
  | "missing-revision"
  | "source-required"
  | "missing-source-scenario"
  | "invalid-name"
  | "name-in-use"
  | "clone-id-collision"
  | "plan-too-large"
  | "marker-drift"
  | "error";

export type RestorePlanOutcome =
  | { readonly ok: true; readonly plan: RestoreScenarioFromRevisionPlan }
  | { readonly ok: false; readonly kind: RestoreFailureKind; readonly message: string };

export interface RestorePlanInput {
  readonly revisionId: string;
  /** Required when the marker is project-wide; defaults to the marker's own scenario. */
  readonly sourceScenarioId?: string;
  readonly targetId: string;
  readonly targetName: string;
}

function hasScenario(state: ProjectState, scenarioId: string): boolean {
  return state.scenarios.some(({ id }) => id === scenarioId);
}

function nameKey(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

function failure(kind: RestoreFailureKind, message: string): RestorePlanOutcome {
  return { ok: false, kind, message };
}

/**
 * `planCloneScenarioFromState` reports a clone-ID collision and an oversized plan as plain
 * `Error`s with no typed discriminator, so these two are the one place a message has to be
 * recognized. Every other failure is either pre-checked above or carries `HistoryConflictError.kind`.
 */
const CLONE_ID_COLLISION = /^Materialized clone ID /u;
const PLAN_TOO_LARGE = /^Scenario clone requires \d+ commands; limit is \d+$/u;

/**
 * Exported so the failure taxonomy can be exercised directly. Two of these outcomes — an oversized
 * plan and a marker whose recorded checksum no longer matches history — can only be reached by
 * building a ledger past the domain's own 10,000-command clone limit or by corrupting a recorded
 * marker, neither of which belongs in a test suite that has to stay fast and honest.
 */
export function mapRestorePlanError(error: unknown): RestorePlanOutcome {
  if (error instanceof HistoryConflictError) {
    if (error.kind === "revision")
      return failure(
        "stale-revision",
        `${error.message}. Close and reopen History & audit to review the newer history, then restore again.`,
      );
    if (error.kind === "dependency") {
      // One kind covers three preconditions in the domain. Identity collisions are pre-checked
      // above, so a surviving "already exists" can only be a race and the rest is checksum drift.
      if (/already exists/u.test(error.message))
        return failure(
          "name-in-use",
          `${error.message}. Choose a different name for the restored scenario.`,
        );
      return failure(
        "marker-drift",
        `${error.message}. This marker no longer describes the state it recorded, so restoring it would not reproduce that state. Export the project and check its integrity before restoring.`,
      );
    }
    return failure("error", `${error.message}. Review the marker and try the restore again.`);
  }
  if (error instanceof Error) {
    if (CLONE_ID_COLLISION.test(error.message))
      return failure(
        "clone-id-collision",
        `${error.message}. Every restored record ID is derived from the restored scenario's own ID, so restoring under a different name resolves the collision.`,
      );
    if (PLAN_TOO_LARGE.test(error.message))
      return failure(
        "plan-too-large",
        `This historical scenario is too large to restore in one transaction: ${error.message}. Choose a marker whose scenario holds fewer records.`,
      );
    return failure("error", `${error.message}. Review the marker and try the restore again.`);
  }
  return failure(
    "error",
    "The restore could not be prepared. Review the marker and try the restore again.",
  );
}

/**
 * Prepares a restore without writing anything. The returned plan's `omittedEvidence` is what the
 * confirmation has to show before it commits.
 */
export function planScenarioRestore(
  ledger: ProjectLedger,
  input: RestorePlanInput,
  provenance: Provenance,
  expectedRevision: number,
): RestorePlanOutcome {
  const head = currentSnapshot(ledger).revision;
  if (expectedRevision !== head)
    return failure(
      "stale-revision",
      `This project moved to revision ${head} while the restore was being prepared at revision ${expectedRevision}. Review the newer history and start the restore again.`,
    );
  const marker = listNamedRevisions(ledger).find(({ id }) => id === input.revisionId);
  if (!marker)
    return failure(
      "missing-revision",
      `Named revision “${input.revisionId}” is not in this project's history. Choose a marker from the current list and restore again.`,
    );
  const sourceScenarioId = input.sourceScenarioId ?? marker.scenarioId;
  if (!sourceScenarioId)
    return failure(
      "source-required",
      "This marker covers the whole project, so choose which historical scenario to restore.",
    );
  let historical: ProjectState;
  try {
    historical = stateAtRevision(ledger, marker.projectRevision);
  } catch (error) {
    return mapRestorePlanError(error);
  }
  if (!hasScenario(historical, sourceScenarioId))
    return failure(
      "missing-source-scenario",
      `Scenario “${sourceScenarioId}” has no metadata at project revision ${marker.projectRevision}, so this marker holds nothing to restore from it. Choose a scenario that existed when the marker was named.`,
    );
  const targetName = input.targetName.trim();
  if (!targetName) return failure("invalid-name", "Enter a name for the restored scenario.");
  const state = currentState(ledger);
  if (hasScenario(state, input.targetId))
    return failure(
      "name-in-use",
      `Scenario ID “${input.targetId}” already exists. Choose a different name for the restored scenario.`,
    );
  if (state.scenarios.some((scenario) => nameKey(scenario.name) === nameKey(targetName)))
    return failure(
      "name-in-use",
      `A scenario named “${targetName}” already exists. Choose a different name for the restored scenario.`,
    );
  try {
    return {
      ok: true,
      plan: planRestoreScenarioFromRevision(
        ledger,
        {
          revisionId: input.revisionId,
          ...(input.sourceScenarioId === undefined
            ? {}
            : { sourceScenarioId: input.sourceScenarioId }),
          target: { id: input.targetId, name: targetName },
        },
        provenance,
      ),
    };
  } catch (error) {
    return mapRestorePlanError(error);
  }
}

/** Records the plan leaves behind in the source scenario, grouped for disclosure. */
export function omittedEvidenceSummary(omitted: readonly OmittedScenarioEvidence[]): string {
  const designs = omitted.filter(({ entityType }) => entityType === "rfDesign").length;
  const calculations = omitted.filter(({ entityType }) => entityType === "rfCalculation").length;
  const attachments = omitted.filter(({ entityType }) => entityType === "attachment").length;
  if (omitted.length === 0)
    return "This historical scenario recorded no RF design or calculation evidence, so none is left behind. Calculate RF in the restored scenario before relying on it.";
  const parts = [
    ...(designs > 0 ? [`${designs} RF design record${designs === 1 ? "" : "s"}`] : []),
    ...(attachments > 0 ? [`${attachments} attachment${attachments === 1 ? "" : "s"}`] : []),
    ...(calculations > 0
      ? [`${calculations} RF calculation record${calculations === 1 ? "" : "s"}`]
      : []),
  ];
  return `${parts.join(" and ")} stay in the source scenario because every restored record gets a new ID. Recalculate RF in the restored scenario before relying on it.`;
}
