import {
  currentState,
  type ProjectLedger,
  previewScenarioMerge,
  type ScenarioMergePreview,
} from "@ayrical-rf/project-core";
import { useId, useRef, useState } from "react";
import type { ScenarioActionResponse } from "./ScenarioCompare";
import {
  SCENARIO_RECORD_LABELS,
  ScenarioFieldTable,
  scenarioRecordNameKey,
  scenarioRecordNames,
} from "./ScenarioFieldTable";

export interface ScenarioMergeRequest {
  sourceScenarioId: string;
  targetScenarioId: string;
  previewToken: string;
}
interface Props {
  canEdit?: boolean;
  ledger: ProjectLedger;
  sourceScenarioId: string;
  targetScenarioId: string;
  onApply: (request: ScenarioMergeRequest) => Promise<ScenarioActionResponse>;
  onChangeState: (
    scenarioId: string,
    state: "in-review" | "approved",
  ) => Promise<ScenarioActionResponse>;
}
/** Holds the exact reviewed preview; changing the project never silently replaces it. */
export function ScenarioMergeReview({
  canEdit = true,
  ledger,
  sourceScenarioId,
  targetScenarioId,
  onApply,
  onChangeState,
}: Props) {
  const [preview, setPreview] = useState<ScenarioMergePreview>();
  const [reviewNames, setReviewNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [message, setMessage] = useState<string>();
  const headingId = useId();
  const checkId = useId();
  const state = currentState(ledger);
  const source = state.scenarios.find(({ id }) => id === sourceScenarioId);
  const target = state.scenarios.find(({ id }) => id === targetScenarioId);
  const revision = ledger.snapshots.at(-1)?.revision;
  const stale =
    preview !== undefined &&
    (preview.revision !== revision ||
      preview.sourceScenarioId !== sourceScenarioId ||
      preview.targetScenarioId !== targetScenarioId);
  const afterNames = new Map(reviewNames);
  for (const change of preview?.changes ?? [])
    afterNames.set(scenarioRecordNameKey(change.entityType, change.entityId), change.label);
  const refresh = () => {
    setReviewed(false);
    try {
      setPreview(previewScenarioMerge(ledger, sourceScenarioId, targetScenarioId));
      setReviewNames(scenarioRecordNames(state));
      setMessage(undefined);
    } catch (error) {
      setPreview(undefined);
      setMessage(error instanceof Error ? error.message : "Could not review these changes.");
    }
  };
  const mutate = async (action: () => Promise<ScenarioActionResponse>, applied = false) => {
    if (!canEdit || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const result = await action();
      if (result.ok) {
        setReviewed(false);
        if (applied) setPreview(undefined);
      }
      setMessage(result.message);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The scenario could not be saved.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  if (!source || !target || source.id === target.id) return null;
  return (
    <section className="scenario-merge-review" aria-labelledby={headingId}>
      <h4 id={headingId}>
        Apply {source.name} to {target.name}
      </h4>
      <p>
        Review the changes below before updating {target.name}. Your alternative stays available.
        You can undo the applied changes from History.
      </p>
      <button disabled={pending} type="button" onClick={refresh}>
        {preview ? "Refresh change review" : "Review changes to apply"}
      </button>
      {message ? <p role="status">{message}</p> : null}
      {preview ? (
        <>
          {stale ? (
            <p role="alert">
              The project or selection changed. Refresh the review before applying.
            </p>
          ) : null}
          {preview.conflicts.length ? (
            <div role="alert">
              <h5>Resolve before applying</h5>
              <ul>
                {preview.conflicts.map((conflict) => (
                  <li key={conflict}>{conflict}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <p>
            {preview.changes.length} record{preview.changes.length === 1 ? "" : "s"} to update in{" "}
            {preview.targetName}.
          </p>
          {preview.changes.map((change) => (
            <details
              key={`${change.entityType}:${change.entityId}`}
              className="scenario-merge-review__record"
            >
              <summary>
                {change.action === "add" ? "Add" : change.action === "remove" ? "Remove" : "Change"}{" "}
                {SCENARIO_RECORD_LABELS[change.entityType]}: {change.label}{" "}
                <span>
                  ({change.fields.length} {change.fields.length === 1 ? "field" : "fields"})
                </span>
              </summary>
              <ScenarioFieldTable
                caption={`Changes to ${change.label}`}
                fields={change.fields}
                beforeLabel={`${preview.targetName} now`}
                afterLabel="After applying"
                beforeNames={reviewNames}
                afterNames={afterNames}
              />
            </details>
          ))}
          <p className="scenario-compare__hint">{preview.evidencePolicy}</p>
          {!stale &&
          preview.changes.length > 0 &&
          preview.conflicts.length === 0 &&
          source.state !== "approved" &&
          source.state !== "archived" ? (
            <p>
              {source.state === "draft"
                ? "When the alternative is ready, send it for review."
                : "Approve this alternative when you are satisfied with its design."}{" "}
              <button
                disabled={!canEdit || pending}
                type="button"
                onClick={() =>
                  mutate(() =>
                    onChangeState(source.id, source.state === "draft" ? "in-review" : "approved"),
                  )
                }
              >
                {source.state === "draft" ? "Ready for review" : "Approve alternative"}
              </button>
            </p>
          ) : null}
          <div className="scenario-merge-review__confirm">
            <input
              id={checkId}
              type="checkbox"
              checked={reviewed && !stale}
              disabled={!canEdit || pending || stale || !preview.ready}
              onChange={(event) => setReviewed(event.target.checked)}
            />
            <label htmlFor={checkId}>
              I reviewed these changes and want to update {preview.targetName}.
            </label>
          </div>
          <button
            type="button"
            className="primary-button"
            disabled={!canEdit || pending || stale || !reviewed || !preview.ready}
            onClick={() =>
              mutate(
                () =>
                  onApply({
                    sourceScenarioId: preview.sourceScenarioId,
                    targetScenarioId: preview.targetScenarioId,
                    previewToken: preview.token,
                  }),
                true,
              )
            }
          >
            Apply to {preview.targetName}
          </button>
        </>
      ) : null}
    </section>
  );
}
