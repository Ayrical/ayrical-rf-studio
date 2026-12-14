import {
  type ProjectLedger,
  type RfCalculationRecord,
  selectTransactionHistory,
  type TransactionEntityImpact,
  type TransactionHistoryEntry,
  type TransactionModelRun,
} from "@ayrical-rf/project-core";
import { DEMO_SEED_TRANSACTION, historyPosition } from "./projectStore";

export type HistoryActorKind = "human" | "agent" | "import" | "system";
export type HistoryFilter = "all" | "human" | "agent" | "import";
export type HistoryCursor = "active" | "undone";

export interface HistoryModelRunView {
  run: TransactionModelRun;
  label: string;
  statusLabel: string;
  statusTone: "ok" | "warn" | "danger" | "stale";
}

export interface HistoryRow {
  entry: TransactionHistoryEntry;
  actorKind: HistoryActorKind;
  actorLabel: string;
  cursor: HistoryCursor;
  isRevert: boolean;
  wasReverted: boolean;
  revertsReason?: string;
  entitySummary: string;
  modelRuns: HistoryModelRunView[];
  relativeTime: string;
  absoluteTime: string;
  /** The genesis project-creation transaction; shown for provenance but not individually revertible. */
  isGenesis: boolean;
  canRevert: boolean;
}

const ENTITY_NOUNS: Record<TransactionEntityImpact["entityType"], [string, string]> = {
  project: ["project settings", "project settings"],
  scenario: ["scenario", "scenarios"],
  site: ["site", "sites"],
  equipment: ["equipment item", "equipment items"],
  device: ["device", "devices"],
  interface: ["interface", "interfaces"],
  ipPrefix: ["network", "networks"],
  ipAddress: ["address", "addresses"],
  rfLink: ["link", "links"],
  rfDesign: ["RF design", "RF designs"],
  pmpEvaluation: ["PMP evaluation", "PMP evaluations"],
  rfCalculation: ["calculation", "calculations"],
  attachment: ["attachment", "attachments"],
};

const MODEL_LABELS: Record<string, string> = {
  "ntia-itm-point-to-point": "NTIA ITM point-to-point",
  "average-terrain-diffraction": "Average-terrain diffraction",
  "free-space-path-loss": "Free-space path loss",
  "itu-r-p530": "ITU-R P.530",
};

const STATUS_LABELS: Record<RfCalculationRecord["status"], string> = {
  complete: "recorded",
  partial: "partial",
  blocked: "blocked",
  failed: "failed",
  stale: "stale",
};

const STATUS_TONES: Record<RfCalculationRecord["status"], HistoryModelRunView["statusTone"]> = {
  complete: "ok",
  partial: "warn",
  blocked: "warn",
  failed: "danger",
  stale: "stale",
};

export function actorKindOf(entry: TransactionHistoryEntry): HistoryActorKind {
  if (entry.actorType === "agent") return "agent";
  if (entry.actorType === "system") return "system";
  const isImport = /(?:^|:|-)import(?::|$)/.test(entry.id) || /^import\b/i.test(entry.reason ?? "");
  return isImport ? "import" : "human";
}

function actorLabelOf(kind: HistoryActorKind, actorId: string): string {
  switch (kind) {
    case "agent":
      return `Agent · ${actorId}`;
    case "import":
      return `Import · ${actorId}`;
    case "system":
      return `System · ${actorId}`;
    default:
      return actorId;
  }
}

function pluralNoun(entityType: TransactionEntityImpact["entityType"], count: number): string {
  const [singular, plural] = ENTITY_NOUNS[entityType];
  return count === 1 ? singular : plural;
}

export function summarizeImpacts(impacts: readonly TransactionEntityImpact[]): string {
  const parts = impacts
    .map((impact) => {
      const count = impact.created + impact.updated + impact.deleted;
      if (count === 0) return undefined;
      if (impact.entityType === "project") return "project settings";
      return `${count} ${pluralNoun(impact.entityType, count)}`;
    })
    .filter((value): value is string => value !== undefined);
  return parts.length > 0 ? parts.join(" · ") : "no entity changes";
}

export function modelLabelOf(modelId: string): string {
  return MODEL_LABELS[modelId] ?? modelId;
}

function modelRunView(run: TransactionModelRun): HistoryModelRunView {
  return {
    run,
    label: modelLabelOf(run.modelId),
    statusLabel: STATUS_LABELS[run.status],
    statusTone: STATUS_TONES[run.status],
  };
}

export function formatRelativeTime(nowMs: number, iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const deltaSeconds = Math.round((nowMs - then) / 1000);
  if (deltaSeconds < 45) return "just now";
  const minutes = Math.round(deltaSeconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(then).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface HistoryRowsOptions {
  nowMs: number;
  filter?: HistoryFilter;
}

/**
 * Builds the newest-first History panel rows: each ledger transaction with its actor identity, the
 * linear undo cursor (undone transactions sit below the fold), the revert relationship, a plain
 * entity summary, and durable RF model runs surfaced with model identity + attempt status.
 */
/**
 * A transaction's effect is currently undone iff the chain of compensating reverts stacked on it has
 * odd length (undo, redo, undo, …). Following `revertedByTransactionId` this way stays correct under
 * the append-only revert-of-a-revert (redo/ABA) sequences the ledger permits.
 */
function revertChainDepth(
  entry: TransactionHistoryEntry,
  byId: Map<string, TransactionHistoryEntry>,
): number {
  let depth = 0;
  let current: TransactionHistoryEntry | undefined = entry;
  const seen = new Set<string>();
  while (current?.revertedByTransactionId && !seen.has(current.id)) {
    seen.add(current.id);
    depth += 1;
    current = byId.get(current.revertedByTransactionId);
  }
  return depth;
}

export function buildHistoryRows(ledger: ProjectLedger, options: HistoryRowsOptions): HistoryRow[] {
  const entries = selectTransactionHistory(ledger);
  const reasonById = new Map(entries.map((entry) => [entry.id, entry.reason]));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const filter = options.filter ?? "all";

  const rows = entries.map((entry): HistoryRow => {
    const actorKind = actorKindOf(entry);
    const isGenesis = entry.id === DEMO_SEED_TRANSACTION;
    const undone = revertChainDepth(entry, byId) % 2 === 1;
    const revertsReason = entry.revertsTransactionId
      ? reasonById.get(entry.revertsTransactionId)
      : undefined;
    return {
      entry,
      actorKind,
      actorLabel: actorLabelOf(actorKind, entry.actorId),
      cursor: undone ? "undone" : "active",
      isRevert: entry.revertsTransactionId !== undefined,
      wasReverted: undone,
      ...(revertsReason === undefined ? {} : { revertsReason }),
      entitySummary: summarizeImpacts(entry.impacts),
      modelRuns: entry.modelRuns.map(modelRunView),
      relativeTime: formatRelativeTime(options.nowMs, entry.occurredAt),
      absoluteTime: new Date(entry.occurredAt).toLocaleString(),
      isGenesis,
      // Genesis creation and an already-undone transaction are not individually revertible.
      canRevert: !isGenesis && !undone && entry.namedRevision === undefined,
    };
  });

  const filtered = filter === "all" ? rows : rows.filter((row) => row.actorKind === filter);
  return filtered.reverse();
}

/** Names the transaction that Undo/Redo would act on, matching the ledger reasons. */
export function describeUndoRedoLabels(ledger: ProjectLedger): {
  undoLabel?: string;
  redoLabel?: string;
} {
  const position = historyPosition(ledger);
  const reasonById = new Map(ledger.transactions.map((tx) => [tx.id, tx.reason]));
  const undoId = position.undoTransactionIds.at(-1);
  const redoId = position.redoTransactionIds.at(-1);
  const undoLabel = undoId ? reasonById.get(undoId) : undefined;
  const redoLabel = redoId ? reasonById.get(redoId) : undefined;
  return {
    ...(undoLabel === undefined ? {} : { undoLabel }),
    ...(redoLabel === undefined ? {} : { redoLabel }),
  };
}
