import type {
  CommitMetadata,
  CreateNamedRevisionInput,
  ProjectCommand,
  ProjectLedger,
  ProjectState,
  Transaction,
} from "@ayrical-rf/project-core";

/** Server-attributed transaction before it is rebound to the receiving ledger's checksum chain. */
export type RemoteTransaction = Omit<Transaction, "chainChecksum"> & {
  chainChecksum?: string;
};

export interface RemoteCommit {
  transaction: RemoteTransaction;
  /** Optional defensive state envelope. Event replay remains authoritative when omitted. */
  resultingState?: ProjectState;
  /** Portable-format checksum supplied by the collaboration service. */
  snapshotChecksum: string;
}

export interface PendingChange {
  /** Stable local identity retained when a rebase creates a new cloud transaction ID. */
  localTransactionId: string;
  /** Cloud revision from which this offline editing session started. */
  cloudBaseRevision: number;
  commands: readonly ProjectCommand[];
  /**
   * Set instead of `commands` to author an immutable named revision offline. Markers are events,
   * not commands: `ProjectCommand` has no marker variant because a marker has no inverse and must
   * never be revertible, and adding one would force throw-guards through every command consumer
   * (`commitTransaction`, `inverseCommand`, conflict resolution). Keeping the marker in its own
   * optional field lets the outbox, rebase, ordering, and prepared-push machinery stay unchanged.
   * When present, `commands` must be empty.
   */
  namedRevision?: CreateNamedRevisionInput;
  metadata: Omit<CommitMetadata, "transactionId" | "expectedRevision">;
  /**
   * Written durably before a network push. If the process dies after the server commits but before
   * the outbox is cleared, this identity lets the next pull acknowledge the exact transaction.
   */
  preparedPush?: PreparedPushIdentity;
}

export interface PreparedPushIdentity {
  transactionId: string;
  baseRevision: number;
  transactionChecksum: string;
  snapshotChecksum: string;
}

export type ConflictReason = "same-object-changed" | "replay-invalid" | "revision-conflict";

export interface SyncConflict {
  pendingTransactionId: string;
  reason: ConflictReason;
  objectKeys: string[];
  remoteTransactionIds: string[];
  message: string;
}

export type ConflictResolutionStrategy =
  | "choose-remote"
  | "reapply-local"
  | "preserve-both-as-scenario";

export interface ConflictResolutionRecord {
  type: "conflict.resolved";
  resolutionId: string;
  strategy: ConflictResolutionStrategy;
  pendingChange: PendingChange;
  conflict: SyncConflict;
  actorId: string;
  actorType: "human" | "agent";
  occurredAt: string;
  projectRevisionBefore: number;
  projectRevisionAfter: number;
  resolutionTransactionId?: string;
  scenarioId?: string;
}

export interface ConflictResolutionReversalRecord {
  type: "conflict.resolution-reversed";
  reversalId: string;
  resolutionId: string;
  actorId: string;
  occurredAt: string;
  projectRevisionBefore: number;
  projectRevisionAfter: number;
  reversalTransactionId?: string;
}

export type ConflictResolutionJournalEntry =
  | ConflictResolutionRecord
  | ConflictResolutionReversalRecord;

export interface RebasedChange {
  originalTransactionId: string;
  transactionId: string;
  baseRevision: number;
  commands: readonly ProjectCommand[];
  transaction: Transaction;
  resultingState: ProjectState;
  snapshotChecksum: string;
}

export interface ReconciliationResult {
  /** Durable cloud-confirmed state after applying every pulled transaction. */
  cloudLedger: ProjectLedger;
  /** Local display state: cloud state plus every clean rebased pending change. */
  workingLedger: ProjectLedger;
  rebased: RebasedChange[];
  conflicts: SyncConflict[];
  /** Pending entries whose prepared transaction is already present in verified cloud history. */
  acknowledgedPendingTransactionIds: string[];
}

export interface RemoteProjectHead {
  revision: number;
  state: ProjectState;
  snapshotChecksum: string;
  /** Server-side SHA-256 retained for diagnostics; portable replay uses snapshotChecksum. */
  stateSha256: string;
}

export interface RemoteProjectCheckpoint extends RemoteProjectHead {
  transactionId?: string;
  createdAt: string;
}

export interface CollaborationTransport {
  pull(projectId: string, afterRevision: number, signal?: AbortSignal): Promise<RemoteCommit[]>;
  push(
    projectId: string,
    change: RebasedChange,
    signal?: AbortSignal,
  ): Promise<{
    committedRevision: number;
    wasDuplicate: boolean;
  }>;
  updateCursor(
    projectId: string,
    clientId: string,
    lastPulledRevision: number,
    lastPushedTransactionId: string | undefined,
    signal?: AbortSignal,
  ): Promise<void>;
}

/** Transport-level code used by the orchestrator for optimistic revision conflicts. */
export const REVISION_CONFLICT_TRANSPORT_CODE = "40001" as const;

export class CollaborationTransportError extends Error {
  readonly code: string | undefined;
  readonly details: unknown;

  constructor(
    message: string,
    options: { code?: string; details?: unknown; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? {} : { cause: options.cause });
    this.name = "CollaborationTransportError";
    this.code = options.code;
    this.details = options.details;
  }
}

export interface ConflictResolutionAuditTransport {
  pushConflictResolutionAudit(
    projectId: string,
    record: ConflictResolutionRecord,
    signal?: AbortSignal,
  ): Promise<{ wasDuplicate: boolean }>;
}

/** Additional reads required to bootstrap a new client or rebuild a corrupt local ledger. */
export interface CollaborationRecoveryTransport extends CollaborationTransport {
  loadProjectHead(projectId: string, signal?: AbortSignal): Promise<RemoteProjectHead>;
  loadCheckpoint(
    projectId: string,
    atOrBeforeRevision: number,
    signal?: AbortSignal,
  ): Promise<RemoteProjectCheckpoint>;
}

export interface DurableOutboxSnapshot {
  generation: number;
  pending: readonly PendingChange[];
  /** Append-only resolution/reversal audit journal. Version-one outboxes migrate to an empty list. */
  journal?: readonly ConflictResolutionJournalEntry[];
  /** Checksum of the complete archive + active-entry hash chain. */
  journalHead?: string;
  /** Write-ahead record for a ledger/outbox transition interrupted by a crash. */
  transition?: ConflictResolutionTransitionIntent;
}

export interface DurableOutboxStore {
  load(projectId: string): Promise<DurableOutboxSnapshot>;
  /**
   * Atomically replaces the complete outbox only when its generation still matches. This prevents
   * a sync pass from overwriting edits enqueued concurrently by another window or process.
   */
  replace(
    projectId: string,
    expectedGeneration: number,
    pending: readonly PendingChange[],
  ): Promise<DurableOutboxSnapshot>;
}

export interface DurableConflictOutboxStore extends DurableOutboxStore {
  appendJournalEntry(
    projectId: string,
    expectedGeneration: number,
    pending: readonly PendingChange[],
    expectedJournalHead: string,
    entry: ConflictResolutionJournalEntry,
  ): Promise<DurableOutboxSnapshot>;
  beginTransition(
    projectId: string,
    expectedGeneration: number,
    expectedJournalHead: string,
    transition: ConflictResolutionTransitionIntent,
  ): Promise<DurableOutboxSnapshot>;
  completeTransition(
    projectId: string,
    expectedGeneration: number,
    transitionId: string,
  ): Promise<DurableOutboxSnapshot>;
}

export type ConflictResolutionTransitionIntent =
  | {
      kind: "resolve";
      transitionId: string;
      resolutionId: string;
      outboxGenerationBefore: number;
      projectRevisionBefore: number;
      projectRevisionAfter: number;
      pendingChecksumBefore: string;
      request: ConflictResolutionRequest;
      record: ConflictResolutionRecord;
    }
  | {
      kind: "reverse";
      transitionId: string;
      resolutionId: string;
      outboxGenerationBefore: number;
      projectRevisionBefore: number;
      projectRevisionAfter: number;
      pendingChecksumBefore: string;
      resolution: ConflictResolutionRecord;
      request: ConflictResolutionReversalRequest;
      record: ConflictResolutionReversalRecord;
    };

export interface ResolutionMetadata {
  resolutionId: string;
  actorId: string;
  actorType: "human" | "agent";
  occurredAt: string;
  transactionId?: string;
  reason?: string;
}

export type ConflictResolutionRequest =
  | (ResolutionMetadata & { strategy: "choose-remote" })
  | (ResolutionMetadata & { strategy: "reapply-local"; transactionId: string })
  | (ResolutionMetadata & {
      strategy: "preserve-both-as-scenario";
      transactionId: string;
      scenarioId: string;
      scenarioName: string;
    });

export interface ConflictResolutionReversalRequest {
  reversalId: string;
  actorId: string;
  actorType: "human" | "agent" | "system";
  occurredAt: string;
  transactionId?: string;
}

export interface DurableProjectLedgerStore {
  load(projectId: string): Promise<ProjectLedger>;
  replace(projectId: string, expectedRevision: number, ledger: ProjectLedger): Promise<void>;
}
