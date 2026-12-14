import type { NamedRevision } from "@ayrical-rf/project-core";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { RestoreScenarioRequest, RestoreScenarioResponse } from "../domain/projectStore";
import type { RestorePlanOutcome, RestoreSourceOption } from "../domain/revisionRestore";
import { omittedEvidenceSummary } from "../domain/revisionRestore";
import { uniqueScenarioName } from "../domain/scenarioNaming";
import { ModalDialog } from "./ModalDialog";

interface RestoreRevisionDialogProps {
  canEdit?: boolean;
  open: boolean;
  marker: NamedRevision;
  /** Scenarios that existed when the marker was named — the only valid restore sources. */
  sourceOptions: readonly RestoreSourceOption[];
  /** Names in the project at head, for the prefilled unique name and its inline validation. */
  existingScenarioNames: readonly string[];
  onPlan: (request: RestoreScenarioRequest) => RestorePlanOutcome;
  onRestore: (request: RestoreScenarioRequest) => Promise<RestoreScenarioResponse>;
  onDismiss: () => void;
  onRestored: (response: Extract<RestoreScenarioResponse, { ok: true }>) => void;
}

const EVIDENCE_LABEL = {
  rfDesign: "RF design",
  rfCalculation: "RF calculation",
  attachment: "Attachment",
} as const;

function nameKey(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

/**
 * The restore confirmation.
 *
 * It exists because restore is a plan, not a write: the plan knows which RF evidence stays behind
 * in the source scenario, and the operator has to see that list *before* committing, not as a
 * count in a toast afterwards. The dialog therefore re-plans as the source and name change and
 * refuses to offer the confirm button while the plan is unavailable — a restore is never offered
 * blind, and the button says what it will do rather than "OK".
 */
export function RestoreRevisionDialog({
  canEdit = true,
  open,
  marker,
  sourceOptions,
  existingScenarioNames,
  onPlan,
  onRestore,
  onDismiss,
  onRestored,
}: RestoreRevisionDialogProps) {
  const nameErrorId = useId();
  const planErrorId = useId();
  const [sourceScenarioId, setSourceScenarioId] = useState(
    () => marker.scenarioId ?? sourceOptions[0]?.id ?? "",
  );
  const sourceName =
    sourceOptions.find(({ id }) => id === sourceScenarioId)?.name || sourceScenarioId || "Scenario";
  const [name, setName] = useState(() =>
    uniqueScenarioName(existingScenarioNames, sourceName, "restored"),
  );
  const [nameTouched, setNameTouched] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  // Planning is pure, but the callback is recreated by the caller on every render; keeping it in a
  // ref means the plan is recomputed when the *inputs* change, not on every keystroke elsewhere.
  const onPlanRef = useRef(onPlan);
  onPlanRef.current = onPlan;

  useEffect(() => {
    if (nameTouched) return;
    setName(uniqueScenarioName(existingScenarioNames, sourceName, "restored"));
  }, [existingScenarioNames, nameTouched, sourceName]);

  const trimmedName = name.trim();
  const nameError = !trimmedName
    ? "Enter a name for the restored scenario."
    : existingScenarioNames.some((existing) => nameKey(existing) === nameKey(trimmedName))
      ? `A scenario named “${trimmedName}” already exists. Choose a different name.`
      : undefined;

  const outcome = useMemo(
    () =>
      nameError || !sourceScenarioId
        ? undefined
        : onPlanRef.current({ revisionId: marker.id, sourceScenarioId, name: trimmedName }),
    [marker.id, nameError, sourceScenarioId, trimmedName],
  );

  const source = sourceOptions.find(({ id }) => id === sourceScenarioId);
  const plan = outcome?.ok ? outcome.plan : undefined;
  const planError = outcome && !outcome.ok ? outcome.message : undefined;
  const blockingError = failure ?? planError;

  const confirm = async () => {
    if (!canEdit || !plan || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const response = await onRestore({
        revisionId: marker.id,
        sourceScenarioId,
        name: trimmedName,
      });
      if (response.ok) {
        onRestored(response);
        return;
      }
      setFailure(response.message);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "The revision could not be restored.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      className="restore-revision-dialog"
      title={`Restore from “${marker.name}”`}
      description={`Creates a new draft scenario from project revision ${marker.projectRevision}. The current project keeps every later change.`}
      onDismiss={onDismiss}
      dismissible={!pending}
      footer={(requestDismiss) => (
        <>
          <button
            disabled={pending}
            type="button"
            className="btn btn--secondary"
            onClick={requestDismiss}
          >
            Keep the project as it is
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={!canEdit || pending || !plan}
            onClick={confirm}
          >
            Restore as new draft scenario
          </button>
        </>
      )}
    >
      {marker.scenarioId ? (
        <p className="restore-revision-dialog__source">
          Historical scenario: <strong>{sourceName}</strong>
          <span className="numeric"> ({marker.scenarioId})</span>
        </p>
      ) : (
        <label className="restore-revision-dialog__field">
          Historical scenario to restore
          <select
            disabled={pending}
            value={sourceScenarioId}
            onChange={(event) => setSourceScenarioId(event.target.value)}
          >
            {sourceOptions.length === 0 ? <option value="">No scenario available</option> : null}
            {sourceOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
          <small>
            This marker covers the whole project, so the scenario to restore has to be chosen.
          </small>
        </label>
      )}

      {source && source.state === "archived" ? (
        <p className="restore-revision-dialog__note">
          The source scenario was archived. The restored copy is created as an editable draft; the
          archived scenario itself is not reopened or changed.
        </p>
      ) : null}
      {source && !source.presentAtHead ? (
        <p className="restore-revision-dialog__note">
          This scenario is no longer in the project. The restore records where its records came
          from, so later comparisons still line them up with their siblings.
        </p>
      ) : null}

      <label className="restore-revision-dialog__field">
        Restored scenario name
        <input
          disabled={pending}
          data-autofocus
          value={name}
          maxLength={120}
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? nameErrorId : undefined}
          onChange={(event) => {
            setNameTouched(true);
            setFailure(undefined);
            setName(event.target.value);
          }}
        />
      </label>
      {nameError ? (
        <p className="restore-revision-dialog__error" id={nameErrorId} role="alert">
          {nameError}
        </p>
      ) : null}

      {blockingError ? (
        <p className="restore-revision-dialog__error" id={planErrorId} role="alert">
          {blockingError}
        </p>
      ) : null}

      {plan ? (
        <>
          <p className="restore-revision-dialog__summary">
            Restores {plan.commands.length - 1} record
            {plan.commands.length - 1 === 1 ? "" : "s"} into a new draft scenario at the current
            project head. No existing scenario is reset and no later work is discarded.
          </p>
          <section className="restore-revision-dialog__evidence">
            <h3>Evidence that is not restored</h3>
            <p>{omittedEvidenceSummary(plan.omittedEvidence)}</p>
            {plan.omittedEvidence.length > 0 ? (
              <ul>
                {plan.omittedEvidence.map((evidence) => (
                  <li key={`${evidence.entityType}:${evidence.entityId}`}>
                    <strong>{EVIDENCE_LABEL[evidence.entityType]}</strong>{" "}
                    <span className="numeric">{evidence.entityId}</span>
                    <span>{evidence.reason}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </>
      ) : null}
    </ModalDialog>
  );
}
