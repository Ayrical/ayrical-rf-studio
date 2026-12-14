import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  ApiError,
  type CommitRequest,
  MAX_EVENTS_BYTES,
  MAX_STATE_BYTES,
  type ProjectSummary,
  type RemoteCommit,
  type RemoteProjectCheckpoint,
  type RemoteProjectHead,
  type ScenarioIndexEntry,
} from "@ayrical-rf/cloud-api";
import type { ConflictResolutionRecord } from "@ayrical-rf/collaboration-core";
import {
  appendRecordedTransaction,
  assertProjectState,
  type ProjectLedger as CoreProjectLedger,
  canonicalStringify,
  checksum,
  createProjectLedger,
  currentSnapshot,
  isSupportedProjectSchemaVersion,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_CHECKPOINT_INTERVAL,
  type ProjectSnapshot,
  type ProjectState,
  rechainRecordedTransaction,
  type Transaction,
} from "@ayrical-rf/project-core";
import type { Db } from "./db.js";
import type { FileStore } from "./files.js";
import { KeyedMutex } from "./keyed-mutex.js";
import type { SubmissionIdentity } from "./submission.js";

const encoder = new TextEncoder();

/**
 * Import bounds. Validating an uploaded ledger replays every transaction and checks every
 * resulting state; these keep one import from monopolizing the server's single event loop or its
 * memory. Replay also yields to other requests between transactions.
 */
export const MAX_IMPORT_TRANSACTIONS = 10_000;
export const MAX_IMPORT_REPLAY_BYTES = 1024 * 1024 * 1024;
/** Serialized transactions per pull page, besides the count limit. One commit always fits. */
export const MAX_PULL_BYTES = 16 * 1024 * 1024;

export interface LedgerLimits {
  importTransactions: number;
  importReplayBytes: number;
  pullBytes: number;
}
const DEFAULT_LIMITS: LedgerLimits = {
  importTransactions: MAX_IMPORT_TRANSACTIONS,
  importReplayBytes: MAX_IMPORT_REPLAY_BYTES,
  pullBytes: MAX_PULL_BYTES,
};

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The registry identity every ledger operation is scoped by. */
export interface ProjectRef {
  id: string;
  orgId: string;
}

interface HeadRow {
  revision: number;
  state: string;
  snapshot_checksum: string;
  state_sha256: string;
  created_at: string;
  transaction_id: string | null;
}

interface CheckpointRow {
  revision: number;
  transaction_id: string | null;
  created_at: string;
  snapshot_checksum: string;
  state_sha256: string;
}

interface CommitRow {
  revision: number;
  transaction_id: string;
  original_transaction_id: string | null;
  transaction_json: string;
  snapshot_checksum: string;
  state_sha256: string;
}

export interface SubmissionReceipt {
  revision: number;
  transactionId?: string;
  status: "attributed" | "unattributed";
  submittedBy?: SubmissionIdentity;
  submittedAt?: string;
  operation?: "import" | "commit";
}

export interface CommitResult {
  committedRevision: number;
  wasDuplicate: boolean;
}

export interface NewProject {
  localProjectId: string;
  name: string;
  description?: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function byteLength(value: unknown): number {
  return encoder.encode(canonicalStringify(value)).byteLength;
}

function isCheckpointRevision(revision: number): boolean {
  return revision % PROJECT_CHECKPOINT_INTERVAL === 0;
}

/** The registry's scenario index for a state (`project_registry.scenarios`). */
function scenarioIndex(state: ProjectState): string {
  return JSON.stringify(
    state.scenarios.map((scenario) => ({
      externalId: scenario.id,
      name: scenario.name,
      state: scenario.state,
      ...(scenario.baseScenarioId === undefined ? {} : { baseExternalId: scenario.baseScenarioId }),
    })),
  );
}

function validateState(state: ProjectState): void {
  const version = (state as { schemaVersion?: unknown }).schemaVersion;
  if (!isSupportedProjectSchemaVersion(version))
    throw new ApiError(
      "unsupported_schema_version",
      `Project schema version ${String(version)} is not supported`,
    );
  if (byteLength(state) > MAX_STATE_BYTES)
    throw new ApiError("payload_too_large", "Project state exceeds the maximum size");
  try {
    assertProjectState(state);
  } catch (cause) {
    throw new ApiError("validation_failed", "Project state is invalid", undefined, { cause });
  }
}

function revisionConflict(currentRevision: number): ApiError {
  return new ApiError("revision_conflict", "Project revision has changed", { currentRevision });
}

function validateCommitShape(request: CommitRequest, revision: number): void {
  if (request.transactionId !== request.transaction.id)
    throw new ApiError("validation_failed", "transactionId does not match transaction.id");
  if (
    request.baseRevision !== revision ||
    request.transaction.baseRevision !== revision ||
    request.transaction.committedRevision !== revision + 1 ||
    request.transaction.expectedRevision !== revision
  )
    throw revisionConflict(revision);
  if (byteLength(request.transaction.events) > MAX_EVENTS_BYTES)
    throw new ApiError("payload_too_large", "Transaction events exceed the maximum size");
  validateState(request.resultingState);
}

function corrupt(message: string): ApiError {
  return new ApiError("internal", `Stored project ledger is inconsistent: ${message}`);
}

/**
 * The trusted commit service (ADR 0006, carried over by ADR 0008). Every write for a project runs
 * under that project's in-process mutex, and every commit lands in one SQLite transaction:
 * expected-revision check, event replay through project-core, portable checksum and SHA-256
 * verification, schema-version pinning, size caps, and exactly-once transaction IDs.
 *
 * Commit validation seeds project-core from stored state instead of replaying history: the
 * revision-0 genesis and the current head (itself the nearest checkpoint) plus the recorded
 * transactions, which appendRecordedTransaction needs for chain, revert and named-revision
 * checks. Nothing is held in memory between requests (#437).
 */
export class LedgerStore {
  private readonly mutex = new KeyedMutex();

  constructor(
    private readonly db: Db,
    private readonly files: FileStore,
    private readonly limits: LedgerLimits = DEFAULT_LIMITS,
  ) {}

  /** Serialize work on one project. Exposed so tests can prove commits do not interleave. */
  withProjectLock<T>(projectId: string, task: () => Promise<T> | T): Promise<T> {
    return this.mutex.run(projectId, task);
  }

  private headRow(projectId: string): HeadRow | undefined {
    return this.db
      .prepare<[string], HeadRow>("SELECT * FROM ledger_head WHERE project_id=?")
      .get(projectId);
  }

  private requireHeadRow(projectId: string): HeadRow {
    const row = this.headRow(projectId);
    if (!row) throw new ApiError("not_found", "Project ledger was not initialized");
    return row;
  }

  private checkpointState(project: ProjectRef, row: CheckpointRow): ProjectState {
    let json: string;
    try {
      json = this.files.readCheckpointSync(project.orgId, project.id, row.state_sha256);
    } catch (cause) {
      throw new ApiError("internal", "A project checkpoint file is missing", undefined, { cause });
    }
    if (sha256Hex(json) !== row.state_sha256)
      throw corrupt(`checkpoint ${row.revision} does not match its SHA-256`);
    return JSON.parse(json) as ProjectState;
  }

  head(projectId: string): RemoteProjectHead {
    const row = this.requireHeadRow(projectId);
    return {
      revision: row.revision,
      state: JSON.parse(row.state),
      snapshotChecksum: row.snapshot_checksum,
      stateSha256: row.state_sha256,
    };
  }

  transactions(
    projectId: string,
    after: number,
    limit: number,
  ): { commits: RemoteCommit[]; headRevision: number } {
    return this.db.transaction(() => {
      const headRevision = this.requireHeadRow(projectId).revision;
      const commits: RemoteCommit[] = [];
      let bytes = 0;
      // A page ends at `limit` commits or `pullBytes` of transactions, whichever comes first;
      // clients keep pulling until a page is empty.
      for (const row of this.db
        .prepare<
          [string, number, number],
          Pick<CommitRow, "transaction_json" | "snapshot_checksum">
        >(
          "SELECT transaction_json, snapshot_checksum FROM ledger_commit WHERE project_id=? AND revision>? ORDER BY revision LIMIT ?",
        )
        .iterate(projectId, after, limit)) {
        bytes += Buffer.byteLength(row.transaction_json);
        if (commits.length > 0 && bytes > this.limits.pullBytes) break;
        commits.push({
          transaction: JSON.parse(row.transaction_json) as Transaction,
          snapshotChecksum: row.snapshot_checksum,
        });
      }
      return { commits, headRevision };
    })();
  }

  /** The latest checkpoint at or before `bound` (or the latest overall). */
  checkpoint(project: ProjectRef, bound?: number): RemoteProjectCheckpoint {
    const row =
      bound === undefined
        ? this.db
            .prepare<[string], CheckpointRow>(
              "SELECT * FROM ledger_checkpoint WHERE project_id=? ORDER BY revision DESC LIMIT 1",
            )
            .get(project.id)
        : this.db
            .prepare<[string, number], CheckpointRow>(
              "SELECT * FROM ledger_checkpoint WHERE project_id=? AND revision<=? ORDER BY revision DESC LIMIT 1",
            )
            .get(project.id, bound);
    if (!row) throw new ApiError("not_found", "Project checkpoint was not found");
    return {
      revision: row.revision,
      state: this.checkpointState(project, row),
      snapshotChecksum: row.snapshot_checksum,
      stateSha256: row.state_sha256,
      createdAt: row.created_at,
      ...(row.transaction_id === null ? {} : { transactionId: row.transaction_id }),
    };
  }

  /** Operator lookup: who submitted a revision. No public route exposes this. */
  submission(projectId: string, revision: number): SubmissionReceipt {
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new ApiError("validation_failed", "Invalid submission revision");
    const head = this.headRow(projectId);
    const transactionId =
      revision === 0
        ? undefined
        : this.db
            .prepare<[string, number], { transaction_id: string }>(
              "SELECT transaction_id FROM ledger_commit WHERE project_id=? AND revision=?",
            )
            .get(projectId, revision)?.transaction_id;
    if (!head || (revision > 0 && transactionId === undefined))
      throw new ApiError("not_found", "Project revision was not found");
    const receipt = this.db
      .prepare<
        [string, number],
        {
          user_id: string;
          principal_kind: SubmissionIdentity["kind"];
          client_id: string | null;
          submitted_at: string;
          operation: "import" | "commit";
        }
      >("SELECT * FROM ledger_submission WHERE project_id=? AND revision=?")
      .get(projectId, revision);
    return {
      revision,
      ...(transactionId === undefined ? {} : { transactionId }),
      ...(receipt === undefined
        ? { status: "unattributed" as const }
        : {
            status: "attributed" as const,
            submittedBy: {
              userId: receipt.user_id,
              kind: receipt.principal_kind,
              ...(receipt.client_id === null ? {} : { clientId: receipt.client_id }),
            },
            submittedAt: receipt.submitted_at,
            operation: receipt.operation,
          }),
    };
  }

  /**
   * A portable project-core ledger built from stored rows without replaying history: genesis,
   * optionally every 100-revision checkpoint (what a portable export needs), and the head.
   * project-core re-verifies the head checksum and chain on every append.
   */
  loadLedger(project: ProjectRef, options: { checkpoints?: boolean } = {}): CoreProjectLedger {
    return this.db.transaction(() => {
      const head = this.requireHeadRow(project.id);
      // Commit validation needs only genesis and the head; exports need every checkpoint.
      const checkpoints = this.db
        .prepare<[string, number], CheckpointRow>(
          "SELECT * FROM ledger_checkpoint WHERE project_id=? AND revision<=? ORDER BY revision",
        )
        .all(project.id, options.checkpoints ? head.revision : 0);
      const genesisRow = checkpoints[0];
      if (genesisRow?.revision !== 0) throw corrupt("the revision-0 checkpoint is missing");
      const genesis = createProjectLedger(
        this.checkpointState(project, genesisRow),
        genesisRow.created_at,
      );
      const transactions = this.db
        .prepare<[string], { revision: number; transaction_json: string }>(
          "SELECT revision, transaction_json FROM ledger_commit WHERE project_id=? ORDER BY revision",
        )
        .all(project.id)
        .map((row, index) => {
          if (row.revision !== index + 1) throw corrupt(`revision ${index + 1} is missing`);
          return JSON.parse(row.transaction_json) as Transaction;
        });
      if (transactions.length !== head.revision)
        throw corrupt("the head revision does not match the recorded transactions");
      const snapshots: ProjectSnapshot[] = [...genesis.snapshots];
      for (const row of checkpoints.slice(1))
        if (row.revision < head.revision)
          snapshots.push({
            revision: row.revision,
            createdAt: row.created_at,
            ...(row.transaction_id === null ? {} : { transactionId: row.transaction_id }),
            checksum: row.snapshot_checksum,
            state: this.checkpointState(project, row),
          });
      if (head.revision > 0)
        snapshots.push({
          revision: head.revision,
          createdAt: head.created_at,
          ...(head.transaction_id === null ? {} : { transactionId: head.transaction_id }),
          checksum: head.snapshot_checksum,
          state: JSON.parse(head.state) as ProjectState,
        });
      return {
        format: PORTABLE_FORMAT,
        formatVersion: PORTABLE_FORMAT_VERSION,
        transactions,
        snapshots,
      };
    })();
  }

  /**
   * Validate an uploaded ledger by full replay, then register the project and write its whole
   * history in one transaction. A failure leaves nothing behind.
   */
  async create(
    orgId: string,
    project: NewProject,
    ledger: CoreProjectLedger,
    submittedBy: SubmissionIdentity,
  ): Promise<{ summary: ProjectSummary; head: RemoteProjectHead }> {
    const genesis = ledger.snapshots.find((snapshot) => snapshot.revision === 0);
    if (!genesis) throw new ApiError("validation_failed", "Project ledger has no genesis snapshot");
    validateState(genesis.state);
    if (checksum(genesis.state) !== genesis.checksum)
      throw new ApiError("validation_failed", "Genesis snapshot checksum does not match state");
    if (ledger.transactions.length > this.limits.importTransactions)
      throw new ApiError(
        "payload_too_large",
        `Project history has ${ledger.transactions.length} transactions; one import accepts at most ${this.limits.importTransactions}`,
      );
    let rebuilt = createProjectLedger(genesis.state, genesis.createdAt);
    const commits: Array<{
      transaction: Transaction;
      snapshotChecksum: string;
      /** Kept only where it is written: checkpoint revisions and the head. */
      stateJson?: string;
      stateSha256: string;
    }> = [];
    let replayedBytes = 0;
    for (const [index, transaction] of ledger.transactions.entries()) {
      await yieldToEventLoop();
      const prior = currentSnapshot(rebuilt).revision;
      if (byteLength(transaction.events) > MAX_EVENTS_BYTES)
        throw new ApiError("payload_too_large", "Transaction events exceed the maximum size");
      try {
        rebuilt = appendRecordedTransaction(rebuilt, transaction);
      } catch (cause) {
        throw new ApiError("validation_failed", "Project ledger event replay failed", undefined, {
          cause,
        });
      }
      const snapshot = currentSnapshot(rebuilt);
      if (snapshot.revision !== prior + 1)
        throw new ApiError("validation_failed", "Project ledger revisions are not contiguous");
      validateState(snapshot.state);
      const stateJson = canonicalStringify(snapshot.state);
      replayedBytes += Buffer.byteLength(stateJson);
      if (replayedBytes > this.limits.importReplayBytes)
        throw new ApiError(
          "payload_too_large",
          `Project history is too large to import in one request: replaying it exceeds ${Math.floor(this.limits.importReplayBytes / 1024 / 1024)} MiB of project state`,
        );
      const supplied = ledger.snapshots.find(({ revision }) => revision === snapshot.revision);
      if (
        supplied &&
        (checksum(snapshot.state) !== supplied.checksum ||
          canonicalStringify(supplied.state) !== stateJson)
      )
        throw new ApiError("validation_failed", "Project ledger snapshot does not match replay");
      const keepState =
        isCheckpointRevision(snapshot.revision) || index === ledger.transactions.length - 1;
      commits.push({
        transaction,
        snapshotChecksum: checksum(snapshot.state),
        ...(keepState ? { stateJson } : {}),
        stateSha256: sha256Hex(stateJson),
      });
    }
    const headRevision = currentSnapshot(rebuilt).revision;
    if (!ledger.snapshots.some(({ revision }) => revision === headRevision))
      throw new ApiError("validation_failed", "Project ledger has no head snapshot");

    const projectId = randomUUID();
    const genesisJson = canonicalStringify(genesis.state);
    const genesisSha256 = sha256Hex(genesisJson);
    const headState = currentSnapshot(rebuilt).state;
    const submittedAt = new Date().toISOString();
    const lastCommit = commits.at(-1);
    return this.withProjectLock(projectId, () => {
      try {
        this.files.writeCheckpointSync(orgId, projectId, genesisSha256, genesisJson);
        for (const [index, commit] of commits.entries())
          if (isCheckpointRevision(index + 1) && commit.stateJson !== undefined)
            this.files.writeCheckpointSync(orgId, projectId, commit.stateSha256, commit.stateJson);
        this.db.transaction(() => {
          this.db
            .prepare(
              "INSERT INTO project_registry (id,org_id,local_project_id,name,description,lifecycle_state,portable_format,portable_format_version,project_schema_version,current_revision,created_by,created_at,updated_at,scenarios) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            )
            .run(
              projectId,
              orgId,
              project.localProjectId,
              project.name,
              project.description ?? null,
              headState.project.lifecycleState,
              ledger.format,
              ledger.formatVersion,
              headState.schemaVersion,
              headRevision,
              submittedBy.userId,
              headState.project.createdAt,
              headState.project.updatedAt,
              scenarioIndex(headState),
            );
          const insertCheckpoint = this.db.prepare(
            "INSERT INTO ledger_checkpoint VALUES (?, ?, ?, ?, ?, ?)",
          );
          const insertCommit = this.db.prepare(
            "INSERT INTO ledger_commit VALUES (?, ?, ?, NULL, ?, ?, ?)",
          );
          const insertSubmission = this.db.prepare(
            "INSERT INTO ledger_submission VALUES (?, ?, ?, ?, ?, ?, ?, 'import')",
          );
          const submit = (revision: number, transactionId: string | null) =>
            insertSubmission.run(
              projectId,
              revision,
              transactionId,
              submittedBy.userId,
              submittedBy.kind,
              submittedBy.clientId ?? null,
              submittedAt,
            );
          insertCheckpoint.run(
            projectId,
            0,
            null,
            genesis.createdAt,
            genesis.checksum,
            genesisSha256,
          );
          submit(0, null);
          for (const [index, commit] of commits.entries()) {
            const revision = index + 1;
            insertCommit.run(
              projectId,
              revision,
              commit.transaction.id,
              canonicalStringify(commit.transaction),
              commit.snapshotChecksum,
              commit.stateSha256,
            );
            if (isCheckpointRevision(revision))
              insertCheckpoint.run(
                projectId,
                revision,
                commit.transaction.id,
                commit.transaction.occurredAt,
                commit.snapshotChecksum,
                commit.stateSha256,
              );
            submit(revision, commit.transaction.id);
          }
          this.db
            .prepare("INSERT INTO ledger_head VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(
              projectId,
              headRevision,
              lastCommit?.stateJson ?? genesisJson,
              lastCommit?.snapshotChecksum ?? genesis.checksum,
              lastCommit?.stateSha256 ?? genesisSha256,
              lastCommit?.transaction.occurredAt ?? genesis.createdAt,
              lastCommit?.transaction.id ?? null,
            );
        })();
      } catch (error) {
        // The project id is fresh, so its checkpoint directory holds only this attempt's files.
        rmSync(dirname(this.files.checkpointPath(orgId, projectId, genesisSha256)), {
          recursive: true,
          force: true,
        });
        if (
          error instanceof Error &&
          /UNIQUE constraint failed: project_registry/u.test(error.message)
        )
          throw new ApiError("conflict", "A project with this local project ID already exists");
        throw error;
      }
      const summary = this.summary(projectId);
      return { summary, head: this.head(projectId) };
    });
  }

  private summary(projectId: string): ProjectSummary {
    const row = this.db
      .prepare<[string], Record<string, string | number | null>>(
        "SELECT * FROM project_registry WHERE id=?",
      )
      .get(projectId);
    if (!row) throw new ApiError("internal", "Created project was not found");
    return projectSummaryFromRow(row);
  }

  /** Validate and append one commit, or acknowledge an exact retry of an earlier one. */
  commit(
    project: ProjectRef,
    request: CommitRequest,
    submittedBy: SubmissionIdentity,
  ): Promise<CommitResult> {
    return this.withProjectLock(project.id, () => this.commitLocked(project, request, submittedBy));
  }

  private duplicate(project: ProjectRef, request: CommitRequest): CommitResult | undefined {
    const stored = this.db
      .prepare<[string, string], CommitRow>(
        "SELECT * FROM ledger_commit WHERE project_id=? AND transaction_id=?",
      )
      .get(project.id, request.transactionId);
    if (!stored) return undefined;
    const storedTransaction = JSON.parse(stored.transaction_json) as Transaction;
    const { chainChecksum: _storedChain, ...storedPayload } = storedTransaction;
    const { chainChecksum: _requestChain, ...requestPayload } = request.transaction;
    // Imported history has no transport original ID; never invent or backfill it.
    if (
      (stored.original_transaction_id !== null &&
        stored.original_transaction_id !== request.originalTransactionId) ||
      request.baseRevision !== storedTransaction.baseRevision ||
      canonicalStringify(requestPayload) !== canonicalStringify(storedPayload) ||
      sha256Hex(canonicalStringify(request.resultingState)) !== stored.state_sha256 ||
      request.snapshotChecksum !== stored.snapshot_checksum
    )
      throw new ApiError("conflict", "Transaction ID was already used with a different payload");
    return { committedRevision: stored.revision, wasDuplicate: true };
  }

  private commitLocked(
    project: ProjectRef,
    request: CommitRequest,
    submittedBy: SubmissionIdentity,
  ): CommitResult {
    const duplicate = this.duplicate(project, request);
    if (duplicate) return duplicate;
    const head = this.requireHeadRow(project.id);
    validateCommitShape(request, head.revision);
    const ledger = this.loadLedger(project);
    let rebuilt: CoreProjectLedger;
    let transaction: Transaction;
    try {
      // Canonicalize the chain exactly as clients do on pull (rechain), then append with the
      // full recorded-transaction invariants clients enforce on replay.
      transaction = rechainRecordedTransaction(ledger, request.transaction);
      rebuilt = appendRecordedTransaction(ledger, transaction);
    } catch (cause) {
      throw new ApiError("validation_failed", "Transaction event replay failed", undefined, {
        cause,
      });
    }
    const snapshot = currentSnapshot(rebuilt);
    validateState(snapshot.state);
    const stateJson = canonicalStringify(snapshot.state);
    if (stateJson !== canonicalStringify(request.resultingState))
      throw new ApiError("validation_failed", "Resulting state does not match event replay");
    if (checksum(snapshot.state) !== request.snapshotChecksum)
      throw new ApiError("validation_failed", "Snapshot checksum does not match replayed state");
    const committedRevision = head.revision + 1;
    if (snapshot.revision !== committedRevision)
      throw new ApiError("validation_failed", "Project ledger revisions are not contiguous");
    const stateSha256 = sha256Hex(stateJson);
    const checkpoint = isCheckpointRevision(committedRevision);
    // Content-addressed and written before the row that references it: a crash here leaves at
    // most an unreferenced file, never a checkpoint row without its state.
    if (checkpoint)
      this.files.writeCheckpointSync(project.orgId, project.id, stateSha256, stateJson);
    const submittedAt = new Date().toISOString();
    this.db
      .transaction(() => {
        // The expected-revision check, repeated inside the write transaction.
        const advanced = this.db
          .prepare(
            "UPDATE ledger_head SET revision=?, state=?, snapshot_checksum=?, state_sha256=?, created_at=?, transaction_id=? WHERE project_id=? AND revision=?",
          )
          .run(
            committedRevision,
            stateJson,
            request.snapshotChecksum,
            stateSha256,
            transaction.occurredAt,
            request.transactionId,
            project.id,
            head.revision,
          );
        if (advanced.changes !== 1)
          throw revisionConflict(this.requireHeadRow(project.id).revision);
        this.db
          .prepare("INSERT INTO ledger_commit VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(
            project.id,
            committedRevision,
            request.transactionId,
            request.originalTransactionId,
            canonicalStringify(transaction),
            request.snapshotChecksum,
            stateSha256,
          );
        this.db
          .prepare("INSERT INTO ledger_submission VALUES (?, ?, ?, ?, ?, ?, ?, 'commit')")
          .run(
            project.id,
            committedRevision,
            request.transactionId,
            submittedBy.userId,
            submittedBy.kind,
            submittedBy.clientId ?? null,
            submittedAt,
          );
        if (checkpoint)
          this.db
            .prepare("INSERT INTO ledger_checkpoint VALUES (?, ?, ?, ?, ?, ?)")
            .run(
              project.id,
              committedRevision,
              request.transactionId,
              transaction.occurredAt,
              request.snapshotChecksum,
              stateSha256,
            );
        this.db
          .prepare(
            "UPDATE project_registry SET name=?, description=?, lifecycle_state=?, project_schema_version=?, current_revision=?, updated_at=?, scenarios=? WHERE id=?",
          )
          .run(
            snapshot.state.project.name,
            snapshot.state.project.description ?? null,
            snapshot.state.project.lifecycleState,
            snapshot.state.schemaVersion,
            committedRevision,
            snapshot.state.project.updatedAt,
            scenarioIndex(snapshot.state),
            project.id,
          );
      })
      .immediate();
    return { committedRevision, wasDuplicate: false };
  }

  putSyncClient(projectId: string, clientId: string, payload: unknown): void {
    this.db
      .prepare(
        "INSERT INTO project_sync_client VALUES (?, ?, ?, ?) ON CONFLICT(project_id, client_id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at",
      )
      .run(projectId, clientId, canonicalStringify(payload), new Date().toISOString());
  }

  recordConflictResolution(
    projectId: string,
    record: ConflictResolutionRecord,
  ): { wasDuplicate: boolean } {
    const inserted = this.db
      .prepare("INSERT OR IGNORE INTO project_conflict_resolution VALUES (?, ?, ?, ?)")
      .run(projectId, record.resolutionId, canonicalStringify(record), new Date().toISOString());
    return { wasDuplicate: inserted.changes === 0 };
  }
}

export function projectSummaryFromRow(row: Record<string, string | number | null>): ProjectSummary {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    localProjectId: String(row.local_project_id),
    name: String(row.name),
    ...(row.description === null ? {} : { description: String(row.description) }),
    lifecycleState: row.lifecycle_state as ProjectSummary["lifecycleState"],
    portableFormat: row.portable_format as ProjectSummary["portableFormat"],
    portableFormatVersion: Number(row.portable_format_version),
    projectSchemaVersion: Number(row.project_schema_version),
    currentRevision: Number(row.current_revision),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.archived_at === null ? {} : { archivedAt: String(row.archived_at) }),
    scenarios: (
      JSON.parse(String(row.scenarios ?? "[]")) as Array<Omit<ScenarioIndexEntry, "headRevision">>
    ).map((scenario) => ({ ...scenario, headRevision: Number(row.current_revision) })),
  };
}
