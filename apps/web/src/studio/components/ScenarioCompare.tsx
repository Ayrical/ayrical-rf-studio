import {
  currentState,
  type ProjectLedger,
  type ScenarioRecordType,
} from "@ayrical-rf/project-core";
import { Archive, Check, Copy, GitCompareArrows, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  buildScenarioComparison,
  type ComparedLinkFacts,
  type RecordedCalculation,
} from "../domain/scenarioCompare";
import { uniqueScenarioName } from "../domain/scenarioNaming";
import { formatDistance, metersToMiles, type UnitSystem } from "../domain/units";
import type { Scenario } from "../types";
import "./ScenarioCompare.css";
import { EmptyState } from "./EmptyState";
import { ScenarioFieldTable, scenarioRecordNames } from "./ScenarioFieldTable";
import { type ScenarioMergeRequest, ScenarioMergeReview } from "./ScenarioMergeReview";
import { type Severity, StatusBanner, StatusPill } from "./StatusBanner";
import { useFocusTrap } from "./useFocusTrap";

type ScenarioState = Scenario["state"];

export interface ScenarioActionResponse {
  ok: boolean;
  message: string;
  scenarioId?: string;
}

/** Governance attribution for a scenario, sourced from its ledger provenance. */
export interface ScenarioGovernance {
  readonly actorId: string;
  readonly recordedAt: string;
}

interface ScenarioCompareProps {
  canEdit?: boolean;
  scenarios: Scenario[];
  /** Per-scenario provenance (actor + time) for the governance line. */
  scenarioGovernance?: Record<string, ScenarioGovernance>;
  activeScenarioId: string;
  revision: number;
  /** The project ledger — the source for the real two-scenario diff. */
  ledger: ProjectLedger;
  rfCalculationCommitOrder?: ReadonlyMap<string, number>;
  unitSystem?: UnitSystem;
  open: boolean;
  onClose: () => void;
  onSelect: (scenarioId: string) => void;
  onCreate: (name: string) => Promise<ScenarioActionResponse>;
  onClone: (sourceScenarioId: string, name: string) => Promise<ScenarioActionResponse>;
  onChangeState: (
    scenarioId: string,
    state: ScenarioState,
    note?: string,
  ) => Promise<ScenarioActionResponse>;
  onArchive: (scenarioId: string, note?: string) => Promise<ScenarioActionResponse>;
  onMerge?: (request: ScenarioMergeRequest) => Promise<ScenarioActionResponse>;
  onRename?: (scenarioId: string, name: string) => Promise<ScenarioActionResponse>;
  /** Jump to a link to record a baseline (closes the workbench). */
  onJumpToLink?: (scenarioId: string, linkId: string) => void;
}

const NEXT_STATES: Record<ScenarioState, readonly ScenarioState[]> = {
  draft: ["in-review"],
  "in-review": ["draft", "approved"],
  approved: ["in-review"],
  archived: ["draft"],
};

const EMPTY_COMMIT_ORDER: ReadonlyMap<string, number> = new Map();

const RECORD_TYPE_LABEL: Record<ScenarioRecordType, string> = {
  site: "Site",
  device: "Device",
  rfLink: "RF link",
};

function stateLabel(state: ScenarioState): string {
  return state === "in-review" ? "In review" : `${state[0]?.toUpperCase() ?? ""}${state.slice(1)}`;
}

/** Consequence sentence a transition confirm must state plainly (item 12/13). */
function transitionConsequence(target: ScenarioState): string {
  switch (target) {
    case "approved":
      return "Approving marks this alternative ready to apply after reviewing its changes. Approval does not certify RF performance.";
    case "archived":
      return "Archiving makes the scenario read-only. Its records stay inspectable and Undo can restore it.";
    case "in-review":
      return "Moving to review marks the scenario ready for a second look. From here you can approve it or send it back to draft.";
    case "draft":
      return "Returning to draft reopens the scenario for edits.";
  }
}

function calculationSeverity(status: RecordedCalculation["status"]): Severity {
  if (status === "failed" || status === "blocked") return "danger";
  if (status === "stale") return "stale";
  if (status === "complete") return "ok";
  return "info";
}

function nextCloneName(scenarios: readonly Scenario[], sourceName: string): string {
  return uniqueScenarioName(
    scenarios.map(({ name }) => name),
    sourceName,
    "copy",
  );
}

function formatGovernance(governance: ScenarioGovernance | undefined): string | undefined {
  if (!governance) return undefined;
  const when = new Date(governance.recordedAt);
  if (Number.isNaN(when.getTime())) return governance.actorId;
  const stamp = when.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `${governance.actorId} · ${stamp}`;
}

function frequencyLabel(frequencyGhz: number): string {
  return `${frequencyGhz.toFixed(3)} GHz`;
}

/** A signed, textual delta (never colour-alone) — e.g. "+0.83 GHz", "−1.2 dB", "no change". */
function signedDelta(value: number | null, unit: string, decimals: number): string {
  if (value === null) return "—";
  if (Math.abs(value) < 10 ** -decimals / 2) return "no change";
  const sign = value > 0 ? "+" : "−";
  return `${sign}${Math.abs(value).toFixed(decimals)} ${unit}`;
}

function RecordedCell({
  facts,
  record,
  scenarioId,
  onJumpToLink,
}: {
  facts: ComparedLinkFacts | null;
  record: RecordedCalculation | null;
  scenarioId: string;
  onJumpToLink?: ((scenarioId: string, linkId: string) => void) | undefined;
}) {
  if (!facts) return <td className="scenario-compare__cell scenario-compare__cell--absent">—</td>;
  // No record at all → offer to record a baseline. A record that exists but carries no numeric
  // output (blocked/failed) is NOT "Not recorded": show its audited status so it is never
  // mistaken for a calculation that was never run.
  if (!record) {
    return (
      <td className="scenario-compare__cell scenario-compare__cell--unrecorded">
        <span>Not recorded</span>
        {onJumpToLink ? (
          <button type="button" onClick={() => onJumpToLink(scenarioId, facts.linkId)}>
            Record baseline
          </button>
        ) : null}
      </td>
    );
  }
  return (
    <td className="scenario-compare__cell">
      <span className="numeric">
        {record.valueDb === null ? "No output" : `${record.valueDb.toFixed(2)} dB`}
      </span>
      <StatusPill status={calculationSeverity(record.status)} label={record.status} />
    </td>
  );
}

function DiffList({
  title,
  lists,
}: {
  title: string;
  lists: { added: readonly string[]; removed: readonly string[]; modified: readonly string[] };
}) {
  const total = lists.added.length + lists.removed.length + lists.modified.length;
  return (
    <div className="scenario-diff">
      <h5>
        {title}{" "}
        <span className="scenario-diff__count">
          {total === 0 ? "no changes shown" : `${total} changed`}
        </span>
      </h5>
      {total === 0 ? (
        <EmptyState size="inline" body="No stored field changes in the records shown." />
      ) : (
        <dl>
          {lists.added.length > 0 ? (
            <div>
              <dt>Added ({lists.added.length})</dt>
              <dd>{lists.added.join(", ")}</dd>
            </div>
          ) : null}
          {lists.removed.length > 0 ? (
            <div>
              <dt>Removed ({lists.removed.length})</dt>
              <dd>{lists.removed.join(", ")}</dd>
            </div>
          ) : null}
          {lists.modified.length > 0 ? (
            <div>
              <dt>Modified ({lists.modified.length})</dt>
              <dd>{lists.modified.join(", ")}</dd>
            </div>
          ) : null}
        </dl>
      )}
    </div>
  );
}

export function ScenarioCompare({
  canEdit = true,
  scenarios,
  scenarioGovernance,
  activeScenarioId,
  revision,
  ledger,
  rfCalculationCommitOrder = EMPTY_COMMIT_ORDER,
  unitSystem = "metric",
  open,
  onClose,
  onSelect,
  onCreate,
  onClone,
  onChangeState,
  onArchive,
  onRename,
  onMerge,
  onJumpToLink,
}: ScenarioCompareProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const confirmTriggerRef = useRef<HTMLElement | null>(null);
  const [tab, setTab] = useState<"manage" | "compare">("manage");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState<string>();
  const [confirm, setConfirm] = useState<{
    scenarioId: string;
    name: string;
    action: { kind: "state"; state: ScenarioState } | { kind: "archive" };
  }>();
  const [note, setNote] = useState("");
  const [renaming, setRenaming] = useState<{ scenarioId: string; name: string }>();
  const [renameError, setRenameError] = useState<string>();
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameErrorId = useId();

  const otherScenarios = scenarios.filter(({ id }) => id !== activeScenarioId);
  const activeBaseId = scenarios.find(({ id }) => id === activeScenarioId)?.baseScenarioId;
  const [leftId, setLeftId] = useState(activeBaseId ?? activeScenarioId);
  const [rightId, setRightId] = useState(
    activeBaseId ? activeScenarioId : (otherScenarios[0]?.id ?? activeScenarioId),
  );

  // Keep the compare selections valid as the scenario set changes.
  useEffect(() => {
    if (!scenarios.some(({ id }) => id === leftId)) setLeftId(activeScenarioId);
    if (!scenarios.some(({ id }) => id === rightId))
      setRightId(scenarios.find(({ id }) => id !== leftId)?.id ?? activeScenarioId);
  }, [activeScenarioId, leftId, rightId, scenarios]);

  const dismissConfirm = () => {
    setConfirm(undefined);
    queueMicrotask(() => confirmTriggerRef.current?.focus());
  };
  const { containerRef: panelRef } = useFocusTrap<HTMLDivElement>({
    active: open,
    onEscape: () => {
      if (pendingRef.current) return;
      if (confirm) dismissConfirm();
      else onClose();
    },
  });

  useEffect(() => {
    if (confirm) keepEditingRef.current?.focus();
  }, [confirm]);

  const recordNames = useMemo(() => scenarioRecordNames(currentState(ledger)), [ledger]);
  const comparison = useMemo(() => {
    if (!open || tab !== "compare" || leftId === rightId) return undefined;
    try {
      return buildScenarioComparison(ledger, leftId, rightId, rfCalculationCommitOrder);
    } catch {
      return undefined;
    }
  }, [ledger, leftId, open, rfCalculationCommitOrder, rightId, tab]);

  if (!open) return null;

  const perform = async (
    action: () => Promise<ScenarioActionResponse>,
  ): Promise<ScenarioActionResponse> => {
    if (!canEdit) return { ok: false, message: "This project is read-only." };
    if (pendingRef.current) return { ok: false, message: "A change is already being saved." };
    pendingRef.current = true;
    setPending(true);
    try {
      return await action();
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : "The scenario could not be saved.",
      };
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const run = async (action: () => Promise<ScenarioActionResponse>) => {
    const response = await perform(action);
    setMessage(response.message);
    if (response.ok && response.scenarioId) onSelect(response.scenarioId);
    return response.ok;
  };

  const create = async () => {
    const name = newName.trim();
    if (!name) {
      setMessage("Enter a scenario name.");
      return;
    }
    if (await run(() => onCreate(name))) setNewName("");
  };

  const openConfirm = (
    scenario: Scenario,
    action: { kind: "state"; state: ScenarioState } | { kind: "archive" },
  ) => {
    confirmTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setNote("");
    setConfirm({ scenarioId: scenario.id, name: scenario.name, action });
  };

  const commitConfirm = async () => {
    if (!confirm) return;
    const trimmed = note.trim() || undefined;
    const accepted = await run(() =>
      confirm.action.kind === "archive"
        ? onArchive(confirm.scenarioId, trimmed)
        : onChangeState(confirm.scenarioId, confirm.action.state, trimmed),
    );
    if (accepted) dismissConfirm();
  };

  const commitRename = async () => {
    if (!renaming || !onRename) return;
    const trimmed = renaming.name.trim();
    if (!trimmed) {
      // A rejected rename used to only swap the text of a polite status paragraph at
      // the far end of the panel, leaving the caret wherever it was. Announce the
      // problem next to the field and put the user back on it.
      setRenameError("Enter a scenario name.");
      renameInputRef.current?.focus();
      return;
    }
    setRenameError(undefined);
    if (await run(() => onRename(renaming.scenarioId, trimmed))) setRenaming(undefined);
  };
  const cancelRename = () => {
    setRenameError(undefined);
    setRenaming(undefined);
  };

  return (
    <div
      ref={panelRef}
      className="scenario-popover scenario-workbench"
      role="dialog"
      aria-busy={pending}
      aria-modal="true"
      aria-labelledby="scenario-title"
    >
      <div className="popover-heading">
        <div>
          <h3 id="scenario-title">Scenarios</h3>
          <p>
            Try an alternative, compare the changes, then choose what to apply. Creating an
            alternative keeps the original unchanged.
          </p>
        </div>
        <button
          disabled={pending}
          ref={closeRef}
          data-autofocus
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="Close scenarios"
        >
          <X size={16} />
        </button>
      </div>

      <div
        className="scenario-workbench__tabs"
        role="tablist"
        aria-label="Scenario workbench views"
      >
        <button
          disabled={pending}
          id="scenario-manage-tab"
          type="button"
          role="tab"
          aria-selected={tab === "manage"}
          aria-controls="scenario-manage-panel"
          tabIndex={tab === "manage" ? 0 : -1}
          className={tab === "manage" ? "is-active" : undefined}
          onClick={() => setTab("manage")}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "ArrowLeft" || event.key === "Home" ? "manage" : "compare";
            setTab(next);
            document.getElementById(`scenario-${next}-tab`)?.focus();
          }}
        >
          Manage
        </button>
        <button
          disabled={pending}
          id="scenario-compare-tab"
          type="button"
          role="tab"
          aria-selected={tab === "compare"}
          aria-controls="scenario-compare-panel"
          tabIndex={tab === "compare" ? 0 : -1}
          className={tab === "compare" ? "is-active" : undefined}
          onClick={() => setTab("compare")}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "ArrowRight" || event.key === "End" ? "compare" : "manage";
            setTab(next);
            document.getElementById(`scenario-${next}-tab`)?.focus();
          }}
        >
          Compare changes
        </button>
      </div>

      {tab === "manage" ? (
        <div id="scenario-manage-panel" role="tabpanel" aria-labelledby="scenario-manage-tab">
          <div className="scenario-grid scenario-grid--records">
            {scenarios.map((scenario) => {
              const active = scenario.id === activeScenarioId;
              const governance = formatGovernance(scenarioGovernance?.[scenario.id]);
              const isRenaming = renaming?.scenarioId === scenario.id;
              return (
                <article
                  className={`scenario-card ${active ? "scenario-card--preferred" : ""}`}
                  key={scenario.id}
                >
                  <div className="scenario-card__heading">
                    <span>{stateLabel(scenario.state)}</span>
                    {active ? (
                      <em>
                        <Check size={11} /> Viewing
                      </em>
                    ) : null}
                  </div>
                  {isRenaming ? (
                    <div className="scenario-card__rename">
                      <input
                        disabled={!canEdit || pending}
                        ref={renameInputRef}
                        aria-label={`Rename ${scenario.name}`}
                        aria-invalid={Boolean(renameError)}
                        aria-describedby={renameError ? renameErrorId : undefined}
                        value={renaming.name}
                        onChange={(event) => {
                          setRenameError(undefined);
                          setRenaming({ scenarioId: scenario.id, name: event.target.value });
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitRename();
                          if (event.key === "Escape") cancelRename();
                        }}
                      />
                      <button disabled={!canEdit || pending} type="button" onClick={commitRename}>
                        Save
                      </button>
                      {renameError ? (
                        <p className="scenario-card__rename-error" id={renameErrorId} role="alert">
                          {renameError}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <h4>
                      {scenario.name}
                      {onRename && scenario.state !== "archived" ? (
                        <button
                          disabled={!canEdit || pending}
                          type="button"
                          className="icon-button scenario-card__rename-toggle"
                          aria-label={`Rename ${scenario.name}`}
                          onClick={() => {
                            setRenameError(undefined);
                            setRenaming({ scenarioId: scenario.id, name: scenario.name });
                          }}
                        >
                          <Pencil size={12} />
                        </button>
                      ) : null}
                    </h4>
                  )}
                  {scenario.baseScenarioId ? (
                    <p className="scenario-lineage">
                      Alternative to{" "}
                      {scenarios.find(({ id }) => id === scenario.baseScenarioId)?.name ??
                        "the original scenario"}
                      .
                    </p>
                  ) : null}
                  <details>
                    <summary>History details</summary>
                    <p className="scenario-card__governance">{governance}</p>
                    <small className="scenario-card__id">
                      {scenario.id} · revision {revision}
                    </small>
                  </details>
                  <dl>
                    <div className="scenario-metric">
                      <dt>Sites</dt>
                      <dd>{scenario.siteCount}</dd>
                    </div>
                    <div className="scenario-metric">
                      <dt>Devices</dt>
                      <dd>{scenario.deviceCount}</dd>
                    </div>
                    <div className="scenario-metric">
                      <dt>RF links</dt>
                      <dd>{scenario.linkCount}</dd>
                    </div>
                    <div className="scenario-metric">
                      <dt>Calculations</dt>
                      <dd>{scenario.calculationCount}</dd>
                    </div>
                  </dl>
                  <div className="scenario-card__actions">
                    <button
                      disabled={pending}
                      type="button"
                      className={
                        active ? "scenario-action scenario-action--active" : "scenario-action"
                      }
                      onClick={() => onSelect(scenario.id)}
                    >
                      {active ? <Check size={13} /> : <GitCompareArrows size={13} />}
                      {active ? "Viewing" : "View scenario"}
                    </button>
                    <button
                      disabled={!canEdit || pending}
                      type="button"
                      onClick={() =>
                        run(() => onClone(scenario.id, nextCloneName(scenarios, scenario.name)))
                      }
                    >
                      <Copy size={13} /> Try an alternative
                    </button>
                    {scenario.baseScenarioId ? (
                      <button
                        disabled={pending}
                        type="button"
                        onClick={() => {
                          setLeftId(scenario.baseScenarioId as string);
                          setRightId(scenario.id);
                          setTab("compare");
                        }}
                      >
                        Review changes
                      </button>
                    ) : null}
                    {NEXT_STATES[scenario.state].map((state) => (
                      <button
                        disabled={!canEdit || pending}
                        key={state}
                        type="button"
                        onClick={() => openConfirm(scenario, { kind: "state", state })}
                      >
                        {scenario.state === "archived" ? <RotateCcw size={13} /> : null}
                        {scenario.state === "archived"
                          ? "Restore to draft"
                          : `Move to ${stateLabel(state)}`}
                      </button>
                    ))}
                    {scenario.state !== "archived" ? (
                      <button
                        disabled={!canEdit || pending}
                        type="button"
                        className="scenario-archive-action"
                        onClick={() => openConfirm(scenario, { kind: "archive" })}
                      >
                        <Archive size={13} /> Archive
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>

          <div className="scenario-create-row">
            <label>
              New empty scenario
              <input
                disabled={!canEdit || pending}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Alternative name"
              />
            </label>
            <button
              type="button"
              className="new-package-button"
              onClick={create}
              disabled={!canEdit || pending || !newName.trim()}
            >
              <Plus size={16} /> Create scenario
            </button>
          </div>
        </div>
      ) : (
        <div
          id="scenario-compare-panel"
          className="scenario-compare"
          role="tabpanel"
          aria-labelledby="scenario-compare-tab"
        >
          <div className="scenario-compare__pickers">
            <label>
              Apply changes to
              <select
                disabled={pending}
                value={leftId}
                onChange={(event) => setLeftId(event.target.value)}
              >
                {scenarios.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name}
                  </option>
                ))}
              </select>
            </label>
            <GitCompareArrows size={16} aria-hidden="true" />
            <label>
              Alternative to review
              <select
                disabled={pending}
                value={rightId}
                onChange={(event) => setRightId(event.target.value)}
              >
                {scenarios.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {comparison?.truncated ? (
            <StatusBanner
              status="warn"
              role="alert"
              label="Incomplete comparison"
              detail={
                <>
                  Only part of these scenarios is shown. Changed records, including wireless links,
                  may be omitted; an empty list does not mean the scenarios are identical.
                  {onMerge
                    ? " Use Review changes to apply below to inspect the actual merge plan before approving or applying changes."
                    : " Inspect the scenarios and their change history before approving changes."}
                </>
              }
            />
          ) : null}

          {onMerge && leftId !== rightId ? (
            <ScenarioMergeReview
              canEdit={canEdit}
              ledger={ledger}
              sourceScenarioId={rightId}
              targetScenarioId={leftId}
              onApply={(request) => perform(() => onMerge(request))}
              onChangeState={(scenarioId, state) => perform(() => onChangeState(scenarioId, state))}
            />
          ) : null}

          {leftId === rightId ? (
            <p className="scenario-compare__hint">
              Pick two different scenarios to compare. Clone the current scenario to create an
              alternative.
            </p>
          ) : comparison ? (
            <>
              <table className="scenario-compare__table">
                <caption className="visually-hidden">
                  Links matched by endpoint pair across {comparison.left.name} and{" "}
                  {comparison.right.name}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Link (endpoints)</th>
                    <th scope="col">{comparison.left.name}</th>
                    <th scope="col">{comparison.right.name}</th>
                    <th scope="col">
                      <span aria-hidden="true">Δ</span>
                      <span className="sr-only">Change</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.linkRows.map((row) => (
                    <Fragment key={row.key}>
                      <tr className="scenario-compare__group">
                        <th scope="rowgroup" rowSpan={2}>
                          {row.endpointLabel}
                          <span className="scenario-compare__link-name">{row.linkName}</span>
                          {row.presence !== "both" ? (
                            <span className="scenario-compare__presence">
                              {row.presence === "left-only"
                                ? `only in ${comparison.left.name}`
                                : `only in ${comparison.right.name}`}
                            </span>
                          ) : null}
                        </th>
                        <td className="scenario-compare__cell">
                          {row.left ? (
                            <>
                              <span className="numeric">
                                {formatDistance(row.left.distanceMeters, unitSystem)}
                              </span>
                              <small className="numeric">
                                {frequencyLabel(row.left.frequencyGhz)}
                              </small>
                            </>
                          ) : (
                            <span className="scenario-compare__cell--absent">—</span>
                          )}
                        </td>
                        <td className="scenario-compare__cell">
                          {row.right ? (
                            <>
                              <span className="numeric">
                                {formatDistance(row.right.distanceMeters, unitSystem)}
                              </span>
                              <small className="numeric">
                                {frequencyLabel(row.right.frequencyGhz)}
                              </small>
                            </>
                          ) : (
                            <span className="scenario-compare__cell--absent">—</span>
                          )}
                        </td>
                        <td className="scenario-compare__cell scenario-compare__delta">
                          <span>
                            {signedDelta(
                              row.deltas.distanceMeters === null
                                ? null
                                : unitSystem === "imperial"
                                  ? metersToMiles(row.deltas.distanceMeters)
                                  : row.deltas.distanceMeters / 1_000,
                              unitSystem === "imperial" ? "mi" : "km",
                              unitSystem === "imperial" ? 2 : 3,
                            )}
                          </span>
                          <small>{signedDelta(row.deltas.frequencyGhz, "GHz", 3)}</small>
                        </td>
                      </tr>
                      <tr className="scenario-compare__calc-row">
                        <RecordedCell
                          facts={row.left}
                          record={row.left?.freeSpace ?? null}
                          scenarioId={comparison.left.id}
                          onJumpToLink={onJumpToLink}
                        />
                        <RecordedCell
                          facts={row.right}
                          record={row.right?.freeSpace ?? null}
                          scenarioId={comparison.right.id}
                          onJumpToLink={onJumpToLink}
                        />
                        <td className="scenario-compare__cell scenario-compare__delta">
                          {signedDelta(row.deltas.freeSpacePathLossDb, "dB", 2)}
                        </td>
                      </tr>
                    </Fragment>
                  ))}
                  {comparison.linkRows.length === 0 ? (
                    <tr>
                      <td colSpan={4}>
                        <EmptyState
                          size="inline"
                          body={
                            comparison.truncated
                              ? "No RF links in the records shown. Other links may be omitted."
                              : "No unambiguous RF links in the records shown."
                          }
                        />
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              <p className="scenario-compare__legend">
                Top row: geodesic distance and centre frequency. Bottom row: recorded free-space
                path loss with its audited status — never an inferred number.
              </p>
              <div className="scenario-compare__diffs">
                <DiffList title="Sites" lists={comparison.topologyDiff.sites} />
                <DiffList title="Links" lists={comparison.topologyDiff.links} />
                <DiffList title="Devices" lists={comparison.topologyDiff.devices} />
              </div>
              <section aria-label="Stored field changes">
                <h5>Stored field changes</h5>
                <p className="scenario-compare__hint">
                  Values in {comparison.left.name} compared with {comparison.right.name}. This
                  comparison does not apply changes.
                  {onMerge ? " Use the change review above to check the merge plan." : null}
                </p>
                {comparison.fieldChanges.length === 0 ? (
                  <p>
                    {comparison.truncated
                      ? "No stored field changes in the records shown. Changes may exist in omitted records."
                      : "No stored field changes in the records shown."}
                  </p>
                ) : null}
                {comparison.fieldChanges.map((record) => (
                  <details
                    key={`${record.recordType}:${record.leftIds[0] ?? record.rightIds[0]}`}
                    className="scenario-merge-review__record"
                  >
                    <summary>
                      {record.disposition === "added"
                        ? "Added"
                        : record.disposition === "removed"
                          ? "Removed"
                          : "Changed"}{" "}
                      {RECORD_TYPE_LABEL[record.recordType]}: {record.label} ({record.fields.length}{" "}
                      {record.fields.length === 1 ? "field" : "fields"})
                    </summary>
                    <ScenarioFieldTable
                      caption={`Stored changes to ${record.label}`}
                      fields={record.fields}
                      beforeLabel={comparison.left.name}
                      afterLabel={comparison.right.name}
                      beforeNames={recordNames}
                    />
                  </details>
                ))}
              </section>
              {comparison.ambiguous.length > 0 ? (
                <section
                  className="scenario-compare__ambiguous"
                  aria-labelledby="scenario-ambiguous"
                >
                  <h5 id="scenario-ambiguous">
                    Records that could not be matched ({comparison.ambiguous.length})
                  </h5>
                  <ul>
                    {comparison.ambiguous.map((record) => (
                      <li
                        key={`${record.recordType}:${record.leftIds.join()}:${record.rightIds.join()}`}
                      >
                        <strong>
                          {RECORD_TYPE_LABEL[record.recordType]} · {record.label}
                        </strong>
                        <span>{record.reason}</span>
                        <span className="numeric">
                          {comparison.left.name}: {record.leftIds.join(", ") || "none"} ·{" "}
                          {comparison.right.name}: {record.rightIds.join(", ") || "none"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <p className="scenario-compare__legend">
                <span className="numeric">
                  {comparison.recordCounts.matched} matched · {comparison.recordCounts.added} added
                  · {comparison.recordCounts.removed} removed · {comparison.recordCounts.ambiguous}{" "}
                  ambiguous
                </span>{" "}
                {comparison.limitation}
              </p>
            </>
          ) : (
            <p className="scenario-compare__hint">
              Comparison unavailable for the selected scenarios.
            </p>
          )}
        </div>
      )}

      {confirm ? (
        <div
          className="scenario-confirm"
          role="alertdialog"
          aria-label="Confirm scenario transition"
        >
          <strong>
            {confirm.action.kind === "archive"
              ? `Archive “${confirm.name}”?`
              : `Move “${confirm.name}” to ${stateLabel(confirm.action.state)}?`}
          </strong>
          <p>
            {confirm.action.kind === "archive"
              ? transitionConsequence("archived")
              : transitionConsequence(confirm.action.state)}
          </p>
          <label>
            Optional note (recorded on the transaction)
            <input
              disabled={!canEdit || pending}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="e.g. Approved at the 18 Jul design review"
            />
          </label>
          <div className="scenario-confirm__actions">
            <button disabled={pending} ref={keepEditingRef} type="button" onClick={dismissConfirm}>
              Keep editing
            </button>
            <button
              disabled={!canEdit || pending}
              type="button"
              className="new-package-button"
              onClick={commitConfirm}
            >
              {confirm.action.kind === "archive"
                ? "Archive scenario"
                : `Move to ${stateLabel(confirm.action.state)}`}
            </button>
          </div>
        </div>
      ) : null}

      {message ? (
        <p className="scenario-message" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
