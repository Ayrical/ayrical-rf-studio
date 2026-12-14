import {
  appendRecordedTransaction,
  canonicalEqual,
  checksum,
  createProjectLedger,
  currentSnapshot,
  currentState,
  type ProjectLedger,
  rechainRecordedTransaction,
} from "@ayrical-rf/project-core";
import { collaborationTransactionChecksum, reconcileOfflineChanges } from "./reconcile.js";
import type {
  CollaborationRecoveryTransport,
  CollaborationTransport,
  DurableOutboxSnapshot,
  DurableOutboxStore,
  PendingChange,
  RebasedChange,
  RemoteCommit,
  SyncConflict,
} from "./types.js";
import { CollaborationTransportError, REVISION_CONFLICT_TRANSPORT_CODE } from "./types.js";

const DEFAULT_MAX_PULL_BATCHES = 1_000;

function abortIfRequested(signal: AbortSignal | undefined): void {
  if (signal?.aborted)
    throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

export interface PullOptions {
  maxBatches?: number;
  throughRevision?: number;
}

/** Pulls every available page while proving that the transport makes strict revision progress. */
export async function pullRemoteHistory(
  transport: CollaborationTransport,
  projectId: string,
  afterRevision: number,
  signal?: AbortSignal,
  options: PullOptions = {},
): Promise<RemoteCommit[]> {
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_PULL_BATCHES;
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1)
    throw new RangeError("maxBatches must be a positive safe integer");
  const pulled: RemoteCommit[] = [];
  let cursor = afterRevision;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    abortIfRequested(signal);
    const page = await transport.pull(projectId, cursor, signal);
    if (page.length === 0) return pulled;
    for (const commit of page) {
      if (
        commit.transaction.baseRevision !== cursor ||
        commit.transaction.committedRevision !== cursor + 1
      )
        throw new Error(`Remote history is not contiguous after revision ${cursor}`);
      if (
        options.throughRevision !== undefined &&
        commit.transaction.committedRevision > options.throughRevision
      )
        return pulled;
      pulled.push(commit);
      cursor = commit.transaction.committedRevision;
      if (cursor === options.throughRevision) return pulled;
    }
  }
  throw new Error(`Remote history exceeded ${maxBatches} pull batches`);
}

export interface PushedChange {
  localTransactionId: string;
  transactionId: string;
  committedRevision: number;
  wasDuplicate: boolean;
}

export interface CollaborationSyncResult {
  cloudLedger: ProjectLedger;
  conflicts: SyncConflict[];
  pushed: PushedChange[];
  acknowledgedPendingTransactionIds: string[];
  remainingPending: readonly PendingChange[];
  cursorUpdated: boolean;
  cursorErrorMessage?: string;
}

export interface CollaborationSyncOptions {
  signal?: AbortSignal;
  maxPullBatches?: number;
  maxRevisionConflictRetries?: number;
  /** Persists the verified cloud ledger before any durable remote cursor is advanced. */
  acknowledgeDurableCommit?: (acknowledgement: {
    projectId: string;
    ledger: ProjectLedger;
    revision: number;
    lastPushedTransactionId?: string;
  }) => Promise<void>;
}

function prepared(change: RebasedChange): NonNullable<PendingChange["preparedPush"]> {
  return {
    transactionId: change.transactionId,
    baseRevision: change.baseRevision,
    transactionChecksum: collaborationTransactionChecksum(change.transaction),
    snapshotChecksum: change.snapshotChecksum,
  };
}

async function persistOutbox(
  store: DurableOutboxStore,
  projectId: string,
  snapshot: DurableOutboxSnapshot,
  pending: readonly PendingChange[],
): Promise<DurableOutboxSnapshot> {
  return store.replace(projectId, snapshot.generation, pending);
}

/**
 * Executes one deterministic pull/reconcile/push pass. Every push is prepared in the durable
 * outbox before network I/O and removed only after an exact server acknowledgement.
 */
export async function synchronizeProject(
  transport: CollaborationTransport,
  outbox: DurableOutboxStore,
  projectId: string,
  clientId: string,
  initialCloudLedger: ProjectLedger,
  options: CollaborationSyncOptions = {},
): Promise<CollaborationSyncResult> {
  const { signal } = options;
  abortIfRequested(signal);
  let outboxSnapshot = await outbox.load(projectId);
  let cloudLedger = initialCloudLedger;
  const pushed: PushedChange[] = [];
  const acknowledgedIds = new Set<string>();
  let conflicts: SyncConflict[] = [];
  let lastPushedTransactionId: string | undefined;
  const maxRevisionConflictRetries = options.maxRevisionConflictRetries ?? 2;
  if (!Number.isSafeInteger(maxRevisionConflictRetries) || maxRevisionConflictRetries < 0)
    throw new RangeError("maxRevisionConflictRetries must be a non-negative safe integer");
  let revisionConflictRetries = 0;

  syncPass: while (true) {
    const initialRevision = currentSnapshot(cloudLedger).revision;
    const remoteCommits = await pullRemoteHistory(
      transport,
      projectId,
      initialRevision,
      signal,
      options.maxPullBatches === undefined ? {} : { maxBatches: options.maxPullBatches },
    );
    const reconciliation = reconcileOfflineChanges(
      cloudLedger,
      remoteCommits,
      outboxSnapshot.pending,
      { durableClientId: clientId },
    );
    cloudLedger = reconciliation.cloudLedger;
    conflicts = reconciliation.conflicts;

    if (reconciliation.acknowledgedPendingTransactionIds.length > 0) {
      const acknowledged = new Set(reconciliation.acknowledgedPendingTransactionIds);
      reconciliation.acknowledgedPendingTransactionIds.forEach((id) => {
        acknowledgedIds.add(id);
      });
      outboxSnapshot = await persistOutbox(
        outbox,
        projectId,
        outboxSnapshot,
        outboxSnapshot.pending.filter(
          ({ localTransactionId }) => !acknowledged.has(localTransactionId),
        ),
      );
    }

    for (const change of reconciliation.rebased) {
      abortIfRequested(signal);
      const pendingIndex = outboxSnapshot.pending.findIndex(
        ({ localTransactionId }) => localTransactionId === change.originalTransactionId,
      );
      if (pendingIndex < 0)
        throw new OutboxStateError(
          `Pending transaction '${change.originalTransactionId}' disappeared during sync`,
        );
      const withPreparation = [...outboxSnapshot.pending];
      const pending = withPreparation[pendingIndex];
      if (!pending) throw new OutboxStateError("Pending outbox index is invalid");
      withPreparation[pendingIndex] = { ...pending, preparedPush: prepared(change) };
      outboxSnapshot = await persistOutbox(outbox, projectId, outboxSnapshot, withPreparation);

      let response: Awaited<ReturnType<CollaborationTransport["push"]>>;
      try {
        response = await transport.push(projectId, change, signal);
      } catch (error) {
        if (
          error instanceof CollaborationTransportError &&
          error.code === REVISION_CONFLICT_TRANSPORT_CODE &&
          revisionConflictRetries < maxRevisionConflictRetries
        ) {
          revisionConflictRetries += 1;
          continue syncPass;
        }
        if (
          error instanceof CollaborationTransportError &&
          error.code === REVISION_CONFLICT_TRANSPORT_CODE
        ) {
          conflicts = [
            ...conflicts,
            {
              pendingTransactionId: change.originalTransactionId,
              reason: "revision-conflict",
              objectKeys: [],
              remoteTransactionIds: [],
              message: `Cloud revision kept changing after ${revisionConflictRetries} retries; explicit reconciliation is required.`,
            },
          ];
          break syncPass;
        }
        throw error;
      }
      if (response.committedRevision !== change.transaction.committedRevision)
        throw new Error(
          `Server acknowledged revision ${response.committedRevision}; expected ${change.transaction.committedRevision}`,
        );
      cloudLedger = appendRecordedTransaction(
        cloudLedger,
        change.transaction,
        change.resultingState,
      );
      const afterAcknowledgement = outboxSnapshot.pending.filter(
        ({ localTransactionId }) => localTransactionId !== change.originalTransactionId,
      );
      outboxSnapshot = await persistOutbox(outbox, projectId, outboxSnapshot, afterAcknowledgement);
      lastPushedTransactionId = change.transactionId;
      pushed.push({
        localTransactionId: change.originalTransactionId,
        transactionId: change.transactionId,
        committedRevision: response.committedRevision,
        wasDuplicate: response.wasDuplicate,
      });
    }
    break;
  }

  let cursorUpdated = false;
  let cursorErrorMessage: string | undefined;
  if (!options.acknowledgeDurableCommit) {
    cursorErrorMessage = "Durable ledger acknowledgement is required before cursor advancement";
  } else {
    try {
      await options.acknowledgeDurableCommit({
        projectId,
        ledger: cloudLedger,
        revision: currentSnapshot(cloudLedger).revision,
        ...(lastPushedTransactionId === undefined ? {} : { lastPushedTransactionId }),
      });
      await transport.updateCursor(
        projectId,
        clientId,
        currentSnapshot(cloudLedger).revision,
        lastPushedTransactionId,
        signal,
      );
      cursorUpdated = true;
    } catch (error) {
      // Cursor telemetry never rolls back a confirmed transaction or resurrects an outbox entry.
      cursorErrorMessage = error instanceof Error ? error.message : "Cursor update failed";
    }
  }

  return {
    cloudLedger,
    conflicts,
    pushed,
    acknowledgedPendingTransactionIds: [...acknowledgedIds],
    remainingPending: outboxSnapshot.pending,
    cursorUpdated,
    ...(cursorErrorMessage === undefined ? {} : { cursorErrorMessage }),
  };
}

export class OutboxStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboxStateError";
  }
}

/**
 * Rebuilds the complete audited local ledger from the revision-zero checkpoint and immutable event
 * stream, then verifies it against the separately stored current project head. Periodic revision
 * 100 checkpoints remain available through loadCheckpoint for diagnostics/future compaction.
 */
export async function recoverProjectLedger(
  transport: CollaborationRecoveryTransport,
  projectId: string,
  signal?: AbortSignal,
  options: Pick<PullOptions, "maxBatches"> = {},
): Promise<ProjectLedger> {
  abortIfRequested(signal);
  const head = await transport.loadProjectHead(projectId, signal);
  const genesis = await transport.loadCheckpoint(projectId, 0, signal);
  if (genesis.revision !== 0)
    throw new Error("Project recovery requires a revision-zero checkpoint");
  if (checksum(genesis.state) !== genesis.snapshotChecksum)
    throw new Error("Revision-zero checkpoint checksum mismatch");
  let ledger = createProjectLedger(genesis.state, genesis.createdAt);
  const commits = await pullRemoteHistory(transport, projectId, 0, signal, {
    ...(options.maxBatches === undefined ? {} : { maxBatches: options.maxBatches }),
    throughRevision: head.revision,
  });
  for (const commit of commits) {
    ledger = appendRecordedTransaction(
      ledger,
      rechainRecordedTransaction(ledger, commit.transaction),
      commit.resultingState,
    );
    if (checksum(currentState(ledger)) !== commit.snapshotChecksum)
      throw new Error(
        `Remote transaction '${commit.transaction.id}' checksum does not match replayed events`,
      );
  }
  if (currentSnapshot(ledger).revision !== head.revision)
    throw new Error(
      `Recovery stopped at revision ${currentSnapshot(ledger).revision}; expected ${head.revision}`,
    );
  if (checksum(currentState(ledger)) !== head.snapshotChecksum)
    throw new Error("Recovered project checksum does not match the current remote head");
  if (!canonicalEqual(currentState(ledger), head.state))
    throw new Error("Recovered project state does not match the current remote head");
  return ledger;
}
