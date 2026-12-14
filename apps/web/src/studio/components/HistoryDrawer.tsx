import { currentState, listNamedRevisions, type ProjectLedger } from "@ayrical-rf/project-core";
import { BookmarkPlus, Bot, Cpu, History, Undo2, Upload, User, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  buildHistoryRows,
  type HistoryActorKind,
  type HistoryFilter,
  type HistoryRow,
} from "../domain/historyView";
import type {
  NameRevisionResponse,
  RestoreScenarioRequest,
  RestoreScenarioResponse,
  RevertTransactionResponse,
} from "../domain/projectStore";
import {
  countNamedRevisionChanges,
  previewNamedRevision,
  type RestorePlanOutcome,
  restoreSourceOptions,
} from "../domain/revisionRestore";
import { EmptyState } from "./EmptyState";
import { RestoreRevisionDialog } from "./RestoreRevisionDialog";

interface HistoryDrawerProps {
  canEdit?: boolean;
  open: boolean;
  ledger: ProjectLedger;
  revision: number;
  onRevert: (transactionId: string, expectedRevision: number) => Promise<RevertTransactionResponse>;
  onNameRevision: (name: string, expectedRevision: number) => Promise<NameRevisionResponse>;
  /** Prepares a restore so the confirmation can disclose it. Never writes. */
  onPlanRestore: (request: RestoreScenarioRequest) => RestorePlanOutcome;
  onRestoreRevision: (request: RestoreScenarioRequest) => Promise<RestoreScenarioResponse>;
  onClose: () => void;
  onNotice?: (message: string) => void;
}

const CHANGE_KIND_LABEL = { created: "Created", updated: "Updated", deleted: "Deleted" } as const;

const FILTERS: { id: HistoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "human", label: "People" },
  { id: "agent", label: "Agents" },
  { id: "import", label: "Imports" },
];

const ACTOR_ICON: Record<HistoryActorKind, typeof User> = {
  human: User,
  agent: Bot,
  import: Upload,
  system: Cpu,
};

interface RevertFeedback {
  transactionId: string;
  tone: "conflict" | "error";
  message: string;
}

export function HistoryDrawer({
  canEdit = true,
  open,
  ledger,
  revision,
  onRevert,
  onNameRevision,
  onPlanRestore,
  onRestoreRevision,
  onClose,
  onNotice,
}: HistoryDrawerProps) {
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [confirmingId, setConfirmingId] = useState<string>();
  const [feedback, setFeedback] = useState<RevertFeedback>();
  const [revisionName, setRevisionName] = useState("");
  const [revisionFeedback, setRevisionFeedback] = useState<{
    tone: "success" | "conflict" | "error";
    message: string;
  }>();
  const [selectedRevisionId, setSelectedRevisionId] = useState<string>();
  const [restoringRevisionId, setRestoringRevisionId] = useState<string>();
  const [restoreFeedback, setRestoreFeedback] = useState<string>();
  const closeRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const confirmingIdRef = useRef(confirmingId);
  const restoringRef = useRef(restoringRevisionId);
  const onCloseRef = useRef(onClose);
  const previewId = useId();
  confirmingIdRef.current = confirmingId;
  restoringRef.current = restoringRevisionId;
  onCloseRef.current = onClose;

  const rows = useMemo(
    () => (open ? buildHistoryRows(ledger, { nowMs: Date.now(), filter }) : []),
    [filter, ledger, open],
  );
  const namedRevisions = useMemo(
    () =>
      listNamedRevisions(ledger)
        .map((marker) => countNamedRevisionChanges(ledger, marker, revision))
        .reverse(),
    [ledger, revision],
  );
  // Only the selected marker pays for a real per-record diff; the list needs counts alone.
  const selectedPreview = useMemo(() => {
    const marker = namedRevisions.find(({ marker: { id } }) => id === selectedRevisionId)?.marker;
    return marker ? previewNamedRevision(ledger, marker, revision) : undefined;
  }, [ledger, namedRevisions, revision, selectedRevisionId]);
  const restoringMarker = namedRevisions.find(
    ({ marker: { id } }) => id === restoringRevisionId,
  )?.marker;
  // Both are only needed by the restore confirmation, so neither reads project state until a
  // restore is actually being prepared.
  const scenarioNames = useMemo(
    () => (restoringMarker ? currentState(ledger).scenarios.map(({ name }) => name) : []),
    [ledger, restoringMarker],
  );
  const sourceOptions = useMemo(
    () => (restoringMarker ? restoreSourceOptions(ledger, restoringMarker) : []),
    [ledger, restoringMarker],
  );

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || pendingRef.current) return;
      // The restore dialog is modal and owns its own Escape; the drawer must not close underneath
      // it just because this listener also sees the key.
      if (restoringRef.current) return;
      event.preventDefault();
      // Escape backs out of a pending revert confirmation before closing the drawer.
      if (confirmingIdRef.current) setConfirmingId(undefined);
      else onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (confirmingId) keepRef.current?.focus();
  }, [confirmingId]);

  if (!open) return null;

  const beginRevert = (transactionId: string) => {
    setFeedback(undefined);
    setConfirmingId(transactionId);
  };

  const confirmRevert = async (row: HistoryRow) => {
    if (!canEdit || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const result = await onRevert(row.entry.id, revision);
      if (result.ok) {
        setConfirmingId(undefined);
        onNotice?.(result.message);
        setFeedback(undefined);
      } else {
        setFeedback({ transactionId: row.entry.id, tone: result.kind, message: result.message });
      }
    } catch (error) {
      setFeedback({
        transactionId: row.entry.id,
        tone: "error",
        message: error instanceof Error ? error.message : "The change could not be reverted.",
      });
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  const submitNamedRevision = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const result = await onNameRevision(revisionName, revision);
      if (result.ok) {
        setRevisionName("");
        setRevisionFeedback({ tone: "success", message: result.message });
        onNotice?.(result.message);
      } else {
        setRevisionFeedback({ tone: result.kind, message: result.message });
      }
    } catch (error) {
      setRevisionFeedback({
        tone: "error",
        message: error instanceof Error ? error.message : "The revision could not be named.",
      });
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <aside
      className="history-drawer"
      role="dialog"
      aria-busy={pending}
      aria-modal="false"
      aria-label="Project history and audit"
    >
      <header className="history-drawer__head">
        <div>
          <span className="eyebrow">Reversible ledger</span>
          <h2>History &amp; audit</h2>
        </div>
        <button
          disabled={pending}
          ref={closeRef}
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="Close history"
        >
          <X size={16} />
        </button>
      </header>

      <fieldset className="history-drawer__filters">
        <legend className="sr-only">Filter by actor</legend>
        {FILTERS.map((option) => (
          <button
            disabled={pending}
            key={option.id}
            type="button"
            className="history-filter"
            aria-pressed={filter === option.id}
            onClick={() => setFilter(option.id)}
          >
            {option.label}
          </button>
        ))}
      </fieldset>

      <div className="history-drawer__body">
        <section className="named-revisions" aria-labelledby="named-revisions-title">
          <div className="named-revisions__head">
            <div>
              <span className="eyebrow">Recovery points</span>
              <h3 id="named-revisions-title">Named revisions</h3>
            </div>
            <BookmarkPlus size={16} aria-hidden="true" />
          </div>
          <p className="named-revisions__intro">
            Mark the current project state, then keep experimenting. Markers are immutable and do
            not erase working history.
          </p>
          <form className="named-revisions__form" onSubmit={submitNamedRevision}>
            <label htmlFor="named-revision-name">Revision name</label>
            <div className="named-revisions__controls">
              <input
                disabled={!canEdit || pending}
                id="named-revision-name"
                value={revisionName}
                maxLength={120}
                onChange={(event) => setRevisionName(event.target.value)}
                placeholder="Survey accepted"
              />
              <button
                type="submit"
                className="btn btn--secondary"
                disabled={!canEdit || pending || !revisionName.trim()}
              >
                Name current
              </button>
            </div>
          </form>
          {revisionFeedback ? (
            <p
              className="named-revisions__feedback"
              data-tone={revisionFeedback.tone}
              role={revisionFeedback.tone === "success" ? "status" : "alert"}
            >
              {revisionFeedback.message}
            </p>
          ) : null}
          {namedRevisions.length === 0 ? (
            <EmptyState
              size="inline"
              className="named-revisions__empty"
              body="No named revisions yet. Name the current revision above to mark a milestone you can compare against later."
            />
          ) : (
            <ol className="named-revisions__list">
              {namedRevisions.map((summary) => {
                const { marker } = summary;
                const selected = selectedRevisionId === marker.id;
                const regionId = `${previewId}-${marker.projectRevision}`;
                return (
                  <li key={marker.id} data-selected={selected ? "true" : undefined}>
                    <button
                      disabled={pending}
                      type="button"
                      className="named-revision__select"
                      aria-expanded={selected}
                      {...(selected ? { "aria-controls": regionId } : {})}
                      onClick={() => setSelectedRevisionId(selected ? undefined : marker.id)}
                    >
                      <strong>{marker.name}</strong>
                      <span className="numeric">
                        Project revision {marker.projectRevision}
                        {marker.scenarioId ? ` · ${marker.scenarioId}` : ""}
                      </span>
                      <span>
                        {summary.status === "unavailable"
                          ? "Changes since this marker cannot be listed."
                          : summary.totalChangeCount === 0
                            ? "No changes since this marker."
                            : `${summary.totalChangeCount} record change${summary.totalChangeCount === 1 ? "" : "s"} since this marker.`}
                      </span>
                    </button>
                    {selected && selectedPreview ? (
                      <div className="named-revision__preview" id={regionId}>
                        {selectedPreview.status === "ready" ? (
                          <>
                            <p className="named-revision__counts numeric">
                              {selectedPreview.counts.created} created ·{" "}
                              {selectedPreview.counts.updated} updated ·{" "}
                              {selectedPreview.counts.deleted} deleted
                            </p>
                            {selectedPreview.changes.length === 0 ? (
                              <EmptyState
                                size="inline"
                                body="No records changed since this marker."
                              />
                            ) : (
                              <ul className="named-revision__changes">
                                {selectedPreview.changes.map((change) => (
                                  <li
                                    key={`${change.entityType}:${change.entityId}`}
                                    data-kind={change.kind}
                                  >
                                    <span className="named-revision__kind">
                                      {CHANGE_KIND_LABEL[change.kind]}
                                    </span>
                                    <span className="numeric">
                                      {change.entityType} {change.entityId}
                                    </span>
                                    {change.changedPaths.length > 0 ? (
                                      <span className="named-revision__paths numeric">
                                        {change.changedPaths.join(" ")}
                                        {change.pathsTruncated ? " …" : ""}
                                      </span>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            )}
                            <p className="named-revision__disclosure">
                              {selectedPreview.disclosure}
                            </p>
                          </>
                        ) : (
                          <p className="named-revision__disclosure">{selectedPreview.message}</p>
                        )}
                        <button
                          disabled={!canEdit || pending}
                          type="button"
                          className="btn btn--secondary named-revision__restore"
                          onClick={() => {
                            setRestoreFeedback(undefined);
                            setRestoringRevisionId(marker.id);
                          }}
                        >
                          <History size={13} aria-hidden="true" /> Restore as new scenario…
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
          {restoreFeedback ? (
            <p className="named-revisions__feedback" data-tone="success" role="status">
              {restoreFeedback}
            </p>
          ) : null}
        </section>

        {rows.length === 0 ? (
          <EmptyState
            size="panel"
            className="history-drawer__empty"
            body="No transactions match this filter yet."
            role="status"
          />
        ) : (
          <ol className="history-list">
            {rows.map((row) => {
              const Icon = ACTOR_ICON[row.actorKind];
              const rowFeedback = feedback?.transactionId === row.entry.id ? feedback : undefined;
              return (
                <li
                  key={row.entry.id}
                  className="history-row"
                  data-actor={row.actorKind}
                  data-cursor={row.cursor}
                  data-revert={row.isRevert ? "true" : undefined}
                >
                  <div className="history-row__head">
                    <span className="history-actor" data-actor={row.actorKind}>
                      <Icon size={13} aria-hidden="true" />
                      {row.actorLabel}
                    </span>
                    <time
                      className="history-row__time"
                      dateTime={row.entry.occurredAt}
                      title={row.absoluteTime}
                    >
                      {row.relativeTime}
                    </time>
                  </div>

                  <p className="history-row__reason">
                    {row.entry.reason ?? "Untitled change"}
                    {row.cursor === "undone" ? (
                      <span className="history-row__undone">Undone</span>
                    ) : null}
                  </p>

                  {row.isRevert && row.revertsReason ? (
                    <p className="history-row__revert-of">
                      <Undo2 size={12} aria-hidden="true" /> Reverted “{row.revertsReason}”
                    </p>
                  ) : null}

                  <p className="history-row__summary numeric">{row.entitySummary}</p>

                  {row.modelRuns.length > 0 ? (
                    <ul className="history-row__models">
                      {row.modelRuns.map((run) => (
                        <li key={run.run.calculationId}>
                          <span className="pill" data-status={run.statusTone}>
                            {run.label} · {run.statusLabel}
                          </span>
                          <span className="history-row__model-version numeric">
                            {run.run.modelVersion}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {confirmingId === row.entry.id ? (
                    <div className="history-confirm">
                      <p>
                        Revert this change? It reverses <strong>{row.entitySummary}</strong> and
                        appends a compensating transaction — nothing is erased from the ledger.
                      </p>
                      <div className="history-confirm__actions">
                        <button
                          disabled={pending}
                          ref={keepRef}
                          type="button"
                          className="btn btn--secondary"
                          onClick={() => setConfirmingId(undefined)}
                        >
                          Keep it
                        </button>
                        <button
                          disabled={!canEdit || pending}
                          type="button"
                          className="btn btn--danger"
                          onClick={() => confirmRevert(row)}
                        >
                          Revert this change
                        </button>
                      </div>
                    </div>
                  ) : row.canRevert ? (
                    <div className="history-row__actions">
                      <button
                        disabled={!canEdit || pending}
                        type="button"
                        className="btn btn--ghost history-row__revert"
                        onClick={() => beginRevert(row.entry.id)}
                      >
                        <Undo2 size={13} /> Revert…
                      </button>
                    </div>
                  ) : (
                    <p className="history-row__locked">
                      {row.entry.namedRevision
                        ? "Named revision — immutable recovery point."
                        : row.isGenesis
                          ? "Initial project — revert individual records instead."
                          : "Already undone."}
                    </p>
                  )}

                  {rowFeedback ? (
                    <p className="history-row__conflict" data-tone={rowFeedback.tone} role="alert">
                      {rowFeedback.tone === "conflict"
                        ? "Cannot revert cleanly; review the current history and choose Revert again: "
                        : "Revert failed; choose Revert to try again: "}
                      {rowFeedback.message}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {restoringMarker ? (
        <RestoreRevisionDialog
          canEdit={canEdit}
          open
          marker={restoringMarker}
          sourceOptions={sourceOptions}
          existingScenarioNames={scenarioNames}
          onPlan={onPlanRestore}
          onRestore={onRestoreRevision}
          onDismiss={() => setRestoringRevisionId(undefined)}
          onRestored={(response) => {
            setRestoringRevisionId(undefined);
            setRestoreFeedback(response.message);
            onNotice?.(response.message);
          }}
        />
      ) : null}
    </aside>
  );
}
