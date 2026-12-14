import {
  type CommitMetadata,
  type DeleteEntityCommand,
  type EntityDeletedEvent,
  type EntityType,
  type EntityTypeMap,
  type EntityUpsertedEvent,
  type NamedRevision,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_CHECKPOINT_INTERVAL,
  PROJECT_SCHEMA_VERSION,
  type ProjectCommand,
  type ProjectEvent,
  type ProjectLedger,
  type ProjectMetadata,
  type ProjectSnapshot,
  type ProjectState,
  type Provenance,
  type PutEntityCommand,
  type Transaction,
} from "./domain.js";
import type { PmpEvaluationRecord } from "./pmp.js";
import {
  pmpDependencyFingerprint,
  pmpImmutableChecksum,
  retainedPmpIdentities,
} from "./pmp-integrity.js";
import { rfDependencyFingerprint } from "./rf-integrity.js";
import { BASELINE_SCENARIO_ID } from "./scenario-steering.js";
import { projectScenario } from "./scenarios.js";
import {
  canonicalEqual,
  checksum,
  cloneJson,
  namedRevisionId,
  namedRevisionNameKey,
  normalizeProjectState,
  transactionChainChecksum,
} from "./serialization.js";
import {
  assertEntity,
  assertProjectMetadata,
  assertProjectState,
  getEntity,
  getEntityCollection,
  isIsoDateTime,
  ProjectValidationError,
  type ValidationIssue,
} from "./validation.js";

export type HistoryConflictKind = "idempotency" | "lock" | "revision" | "dependency";

export class HistoryConflictError extends Error {
  readonly kind: HistoryConflictKind | undefined;

  constructor(message: string, kind?: HistoryConflictKind) {
    super(message);
    this.name = "HistoryConflictError";
    this.kind = kind;
  }
}

export interface NewProjectOptions {
  projectId: string;
  name: string;
  createdAt: string;
  actorId: string;
  provenanceMethod?: "manual" | "agent";
  scenarioId?: string;
  description?: string;
}

export function createEmptyProject(options: NewProjectOptions): ProjectState {
  if (!isIsoDateTime(options.createdAt))
    throw new Error("Project createdAt must be an ISO-8601 date-time");
  const provenance: Provenance = {
    method: options.provenanceMethod ?? "manual",
    actorId: options.actorId,
    recordedAt: options.createdAt,
  };
  const project: ProjectMetadata = {
    id: options.projectId,
    name: options.name,
    ...(options.description === undefined ? {} : { description: options.description }),
    lifecycleState: "proposed",
    createdAt: options.createdAt,
    updatedAt: options.createdAt,
    tags: [],
  };
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    project,
    scenarios: [
      {
        id: options.scenarioId ?? BASELINE_SCENARIO_ID,
        name: "Baseline",
        state: "draft",
        provenance,
      },
    ],
    sites: [],
    equipment: [],
    devices: [],
    interfaces: [],
    ipPrefixes: [],
    ipAddresses: [],
    rfLinks: [],
    rfDesigns: [],
    rfCalculations: [],
    attachments: [],
    pmpEvaluations: [],
  };
}

function makeSnapshot(
  state: ProjectState,
  revision: number,
  createdAt: string,
  transactionId?: string,
): ProjectSnapshot {
  const normalized = normalizeProjectState(state);
  return makeNormalizedSnapshot(normalized, revision, createdAt, transactionId);
}

function makeNormalizedSnapshot(
  normalizedState: ProjectState,
  revision: number,
  createdAt: string,
  transactionId?: string,
): ProjectSnapshot {
  return {
    revision,
    createdAt,
    ...(transactionId === undefined ? {} : { transactionId }),
    checksum: checksum(normalizedState),
    state: normalizedState,
  };
}

function snapshotsWithHead(
  ledger: ProjectLedger,
  state: ProjectState,
  revision: number,
  createdAt: string,
  transactionId: string,
): ProjectSnapshot[] {
  return [
    ...ledger.snapshots.filter(
      (snapshot) =>
        snapshot.revision === 0 || snapshot.revision % PROJECT_CHECKPOINT_INTERVAL === 0,
    ),
    makeNormalizedSnapshot(state, revision, createdAt, transactionId),
  ];
}

export function createProjectLedger(
  state: ProjectState,
  createdAt = state.project.createdAt,
): ProjectLedger {
  assertProjectState(state);
  if (!isIsoDateTime(createdAt))
    throw new Error("Snapshot createdAt must be an ISO-8601 date-time");
  return {
    format: PORTABLE_FORMAT,
    formatVersion: PORTABLE_FORMAT_VERSION,
    transactions: [],
    snapshots: [makeSnapshot(state, 0, createdAt)],
  };
}

export function currentSnapshot(ledger: ProjectLedger): ProjectSnapshot {
  const snapshot = ledger.snapshots.at(-1);
  if (!snapshot) throw new Error("Project ledger does not contain a snapshot");
  return snapshot;
}

export function currentState(ledger: ProjectLedger): ProjectState {
  return cloneJson(currentSnapshot(ledger).state);
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  // Recurse regardless of whether this node is already frozen: a shallow-frozen input (top object
  // frozen, nested arrays/objects still mutable) must still yield a fully immutable view, or a
  // caller could mutate a shared snapshot through view.sites.push(...). Project state is
  // JSON-derived and acyclic, so unconditional recursion terminates.
  for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  return Object.freeze(value);
}

const READ_STATE_VIEWS = new WeakMap<ProjectState, ProjectState>();

/**
 * Returns a shared, deeply frozen read-only view of the ledger's head state.
 *
 * {@link currentState} deep-clones on every call so mutating callers stay isolated from the ledger.
 * Read-only callers do not need that isolation and paid a full O(n) clone per tool call regardless.
 * A ledger's head-snapshot state is immutable by construction — commit paths build brand-new state
 * objects and never mutate an existing snapshot in place (verified: no in-place ledger mutation
 * exists in the codebase) — so this returns the snapshot state itself, deep-frozen to make that
 * invariant enforced rather than merely assumed. The freeze is memoized per head-state object, so a
 * long agent session that loads the same cached ledger repeatedly pays the O(n) freeze once and then
 * O(1) per read. Any caller that must mutate the state MUST keep using {@link currentState}; writing
 * through this view throws in strict mode.
 */
export function currentReadState(ledger: ProjectLedger): ProjectState {
  const state = currentSnapshot(ledger).state;
  const existing = READ_STATE_VIEWS.get(state);
  if (existing) return existing;
  const view = deepFreeze(state);
  READ_STATE_VIEWS.set(state, view);
  return view;
}

function transactionPayload(transaction: Transaction): Omit<Transaction, "chainChecksum"> {
  const { chainChecksum: _chainChecksum, ...payload } = transaction;
  return payload;
}

function headChainChecksum(ledger: ProjectLedger): string {
  return ledger.transactions.at(-1)?.chainChecksum ?? ledger.snapshots[0]?.checksum ?? "";
}

/**
 * Rebinds a transaction received across a trust boundary to this ledger's checksum chain.
 *
 * Collaboration services may replace client-local attribution with a verified server identity,
 * which necessarily invalidates the originating client's chain checksum. The caller must verify
 * that remote attribution and payload before using this helper; appendRecordedTransaction performs
 * the remaining structural, revision, event, and chain validation.
 */
export function rechainRecordedTransaction(
  ledger: ProjectLedger,
  transaction: Omit<Transaction, "chainChecksum"> & { chainChecksum?: string },
): Transaction {
  const { chainChecksum: _chainChecksum, ...payload } = cloneJson(transaction);
  return {
    ...payload,
    chainChecksum: transactionChainChecksum(headChainChecksum(ledger), payload),
  };
}

/**
 * Validates the trusted in-memory commit boundary in constant ledger-history time. Untrusted
 * packages must still pass {@link assertProjectLedgerIntegrity}, which performs a full replay.
 */
export function assertProjectLedgerHeadIntegrity(value: unknown): asserts value is ProjectLedger {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ProjectValidationError("Invalid project ledger head", [
      { path: "$", message: "must be an object" },
    ]);
  const ledger = value as Partial<ProjectLedger>;
  const issues: ValidationIssue[] = [];
  if (ledger.format !== PORTABLE_FORMAT) ledgerIssue(issues, "format", "unsupported format");
  if (ledger.formatVersion !== PORTABLE_FORMAT_VERSION)
    ledgerIssue(issues, "formatVersion", "unsupported format version");
  if (!Array.isArray(ledger.transactions)) ledgerIssue(issues, "transactions", "must be an array");
  if (!Array.isArray(ledger.snapshots) || ledger.snapshots.length === 0)
    ledgerIssue(issues, "snapshots", "must contain a head snapshot");
  if (issues.length > 0) throw new ProjectValidationError("Invalid project ledger head", issues);

  const transactions = ledger.transactions as Transaction[];
  const snapshots = ledger.snapshots as ProjectSnapshot[];
  const head = snapshots.at(-1);
  if (!head) throw new Error("Project ledger does not contain a snapshot");
  if (head.revision !== transactions.length)
    ledgerIssue(issues, "snapshots", "head revision does not match transaction count");
  if (!isIsoDateTime(head.createdAt))
    ledgerIssue(issues, `snapshots[${snapshots.length - 1}].createdAt`, "must be an ISO date-time");
  if (head.state && head.checksum !== checksum(head.state))
    ledgerIssue(issues, `snapshots[${snapshots.length - 1}].checksum`, "does not match head state");

  const transaction = transactions.at(-1);
  if (!transaction) {
    if (head.revision !== 0 || head.transactionId !== undefined)
      ledgerIssue(issues, "snapshots[0]", "must be a revision-zero genesis snapshot");
  } else {
    const path = `transactions[${transactions.length - 1}]`;
    if (
      transaction.baseRevision !== transactions.length - 1 ||
      transaction.committedRevision !== transactions.length
    )
      ledgerIssue(issues, path, "revision sequence is not contiguous");
    if (head.transactionId !== transaction.id)
      ledgerIssue(
        issues,
        `snapshots[${snapshots.length - 1}]`,
        "does not identify head transaction",
      );
    const previousChecksum =
      transactions.at(-2)?.chainChecksum ??
      snapshots.find(({ revision }) => revision === 0)?.checksum;
    if (
      typeof previousChecksum !== "string" ||
      transaction.chainChecksum !==
        transactionChainChecksum(previousChecksum, transactionPayload(transaction))
    )
      ledgerIssue(issues, `${path}.chainChecksum`, "does not extend the ledger checksum chain");
  }
  if (issues.length > 0) throw new ProjectValidationError("Invalid project ledger head", issues);
}

/** Reconstructs a retained or intermediate revision from its nearest preceding checkpoint. */
export function stateAtRevision(ledger: ProjectLedger, revision: number): ProjectState {
  assertProjectLedgerHeadIntegrity(ledger);
  if (!Number.isSafeInteger(revision) || revision < 0 || revision > ledger.transactions.length)
    throw new RangeError(
      `Revision must be a safe integer from 0 through ${ledger.transactions.length}`,
    );
  const checkpoint = [...ledger.snapshots]
    .reverse()
    .find((snapshot) => snapshot.revision <= revision);
  if (!checkpoint) throw new Error(`No checkpoint precedes revision ${revision}`);
  if (checkpoint.checksum !== checksum(checkpoint.state))
    throw new ProjectValidationError("Invalid project checkpoint", [
      {
        path: `snapshots[revision=${checkpoint.revision}].checksum`,
        message: "does not match state",
      },
    ]);
  let state = cloneJson(checkpoint.state);
  for (let index = checkpoint.revision; index < revision; index += 1) {
    const transaction = ledger.transactions[index];
    if (!transaction)
      throw new HistoryConflictError(`Missing transaction for revision ${index + 1}`, "dependency");
    for (const event of transaction.events) state = applyRecordedEvent(state, event);
    assertProjectState(state);
  }
  return normalizeProjectState(state);
}

function validateCommitMetadata(ledger: ProjectLedger, metadata: CommitMetadata): void {
  if (!metadata.transactionId.trim() || !metadata.actorId.trim())
    throw new Error("Transaction and actor IDs must not be empty");
  if (!isIsoDateTime(metadata.occurredAt))
    throw new Error("Transaction occurredAt must be an ISO-8601 date-time");
  const revision = currentSnapshot(ledger).revision;
  if (metadata.expectedRevision !== undefined && metadata.expectedRevision !== revision)
    throw new HistoryConflictError(
      `Expected revision ${metadata.expectedRevision}, but current revision is ${revision}`,
      "revision",
    );
}

function replaceEntity<K extends EntityType>(
  state: ProjectState,
  entityType: K,
  entity: EntityTypeMap[K],
): void {
  if (entityType === "pmpEvaluation") state.pmpEvaluations ??= [];
  if (entityType === "attachment") state.attachments ??= [];
  const collection = getEntityCollection(state, entityType);
  const index = collection.findIndex((candidate) => candidate.id === entity.id);
  if (index === -1) collection.push(cloneJson(entity));
  else collection[index] = cloneJson(entity);
}

function removeEntity(state: ProjectState, entityType: EntityType, entityId: string): void {
  const collection = getEntityCollection(state, entityType);
  const index = collection.findIndex((candidate) => candidate.id === entityId);
  if (index >= 0) collection.splice(index, 1);
}

function commandToEvent(state: ProjectState, command: ProjectCommand): ProjectEvent | undefined {
  switch (command.type) {
    case "update-project": {
      assertProjectMetadata(command.project);
      if (command.project.id !== state.project.id)
        throw new Error("A project update cannot change the project ID");
      if (canonicalEqual(command.project, state.project)) return undefined;
      const event: ProjectEvent = {
        type: "project.updated",
        before: cloneJson(state.project),
        after: cloneJson(command.project),
      };
      state.project = cloneJson(command.project);
      return event;
    }
    case "put-entity": {
      assertEntity(command.entityType, command.entity);
      const before = getEntity(state, command.entityType, command.entity.id);
      if (before && canonicalEqual(before, command.entity)) return undefined;
      if (
        before &&
        command.entityType === "pmpEvaluation" &&
        pmpImmutableChecksum(before as PmpEvaluationRecord) !== pmpImmutableChecksum(command.entity)
      )
        throw new HistoryConflictError(
          "PMP evaluation evidence is immutable; use a new evaluation ID",
          "dependency",
        );
      const event = {
        type: "entity.upserted",
        entityType: command.entityType,
        ...(before === undefined ? {} : { before: cloneJson(before) }),
        after: cloneJson(command.entity),
      } as EntityUpsertedEvent;
      replaceEntity(state, command.entityType, command.entity as never);
      return event;
    }
    case "delete-entity": {
      const before = getEntity(state, command.entityType, command.entityId);
      if (!before)
        throw new HistoryConflictError(
          `Cannot delete missing ${command.entityType} '${command.entityId}'`,
          "dependency",
        );
      const event: EntityDeletedEvent = {
        type: "entity.deleted",
        entityType: command.entityType,
        before: cloneJson(before),
      } as EntityDeletedEvent;
      removeEntity(state, command.entityType, command.entityId);
      return event;
    }
  }
}

function invalidateStaleRfCalculations(state: ProjectState, events: ProjectEvent[]): void {
  for (const calculation of [...state.rfCalculations]) {
    if (
      calculation.status === "blocked" ||
      calculation.status === "failed" ||
      calculation.status === "stale"
    )
      continue;
    const design = state.rfDesigns.find(({ id }) => id === calculation.designId);
    const liveFingerprint = rfDependencyFingerprint(state, calculation.rfLinkId);
    const reason =
      design && design.revision !== calculation.designRevision
        ? `RF design '${design.id}' advanced from revision ${calculation.designRevision} to ${design.revision}; this result no longer represents the current design.`
        : liveFingerprint !== undefined && liveFingerprint !== calculation.dependencyFingerprint
          ? `RF link '${calculation.rfLinkId}' engineering inputs or endpoint coordinates changed after this result was captured.`
          : undefined;
    if (!reason) continue;
    const command: ProjectCommand = {
      type: "put-entity",
      entityType: "rfCalculation",
      entity: {
        ...calculation,
        status: "stale",
        stalenessReason: reason,
        warnings: calculation.warnings.includes(reason)
          ? calculation.warnings
          : [...calculation.warnings, reason],
      },
    };
    const event = commandToEvent(state, command);
    if (event) events.push(event);
  }
}

function invalidateStaleRfDesigns(state: ProjectState, events: ProjectEvent[]): void {
  for (const design of [...state.rfDesigns]) {
    if (design.status !== "ready") continue;
    const liveFingerprint = rfDependencyFingerprint(state, design.rfLinkId);
    if (liveFingerprint === undefined || liveFingerprint === design.dependencyFingerprint) continue;
    const missingInput = {
      path: "rfLink.engineeringInputs",
      reason:
        "The live RF link engineering fields or endpoint coordinates changed after this exact design snapshot; review the design before recalculating.",
      requiredBy: design.requestedModels,
    };
    const event = commandToEvent(state, {
      type: "put-entity",
      entityType: "rfDesign",
      entity: {
        ...design,
        revision: design.revision + 1,
        status: "incomplete",
        missingInputs: design.missingInputs.some(({ path }) => path === missingInput.path)
          ? design.missingInputs
          : [...design.missingInputs, missingInput],
      },
    });
    if (event) events.push(event);
  }
}

export function commitTransaction(
  ledger: ProjectLedger,
  commands: readonly ProjectCommand[],
  metadata: CommitMetadata,
): ProjectLedger {
  assertProjectLedgerHeadIntegrity(ledger);
  if (commands.length === 0) throw new Error("A transaction must contain at least one command");
  const commandChecksum = checksum(commands);
  const existing = ledger.transactions.find(
    (transaction) => transaction.id === metadata.transactionId,
  );
  if (existing) {
    const isExactRetry =
      existing.commandChecksum === commandChecksum &&
      existing.actorId === metadata.actorId &&
      existing.actorType === metadata.actorType &&
      existing.occurredAt === metadata.occurredAt &&
      existing.expectedRevision === metadata.expectedRevision &&
      existing.reason === metadata.reason &&
      existing.revertsTransactionId === metadata.revertsTransactionId;
    if (isExactRetry) return cloneJson(ledger);
    throw new HistoryConflictError(
      `Transaction '${metadata.transactionId}' already exists with different content`,
      "idempotency",
    );
  }
  validateCommitMetadata(ledger, metadata);
  if (
    commands.some(
      (command) => command.type === "put-entity" && command.entityType === "pmpEvaluation",
    )
  ) {
    const identities = retainedPmpIdentities(ledger);
    for (const command of commands)
      if (command.type === "put-entity" && command.entityType === "pmpEvaluation") {
        const prior = identities.get(command.entity.id);
        const identity = pmpImmutableChecksum(command.entity);
        if (prior !== undefined && prior !== identity)
          throw new HistoryConflictError(
            "PMP evaluation ID belongs to immutable retained evidence; use a new ID",
            "dependency",
          );
        identities.set(command.entity.id, identity);
      }
  }
  const state = currentState(ledger);
  const events: ProjectEvent[] = [];
  for (const command of commands) {
    const event = commandToEvent(state, command);
    if (event) events.push(event);
  }
  invalidateStaleRfDesigns(state, events);
  invalidateStaleRfCalculations(state, events);
  for (const record of state.pmpEvaluations ?? []) {
    if (
      record.status === "complete" &&
      pmpDependencyFingerprint(state, record.scenarioId, record.inputs) !==
        record.dependencyFingerprint
    ) {
      const event = commandToEvent(state, {
        type: "put-entity",
        entityType: "pmpEvaluation",
        entity: { ...record, status: "stale" },
      });
      if (event) events.push(event);
    }
  }
  if (events.length === 0) throw new Error("Transaction contains no changes");
  const normalized = normalizeProjectState(state);
  assertProjectState(normalized);
  const baseRevision = currentSnapshot(ledger).revision;
  const committedRevision = baseRevision + 1;
  const transactionPayload: Omit<Transaction, "chainChecksum"> = {
    id: metadata.transactionId,
    commandChecksum,
    actorId: metadata.actorId,
    actorType: metadata.actorType,
    occurredAt: metadata.occurredAt,
    ...(metadata.expectedRevision === undefined
      ? {}
      : { expectedRevision: metadata.expectedRevision }),
    ...(metadata.reason === undefined ? {} : { reason: metadata.reason }),
    ...(metadata.revertsTransactionId === undefined
      ? {}
      : { revertsTransactionId: metadata.revertsTransactionId }),
    baseRevision,
    committedRevision,
    events,
  };
  const transaction: Transaction = {
    ...transactionPayload,
    chainChecksum: transactionChainChecksum(headChainChecksum(ledger), transactionPayload),
  };
  return {
    ...ledger,
    transactions: [...ledger.transactions, transaction],
    snapshots: snapshotsWithHead(
      ledger,
      normalized,
      committedRevision,
      metadata.occurredAt,
      metadata.transactionId,
    ),
  };
}

/**
 * Appends an immutable transaction received from a trusted collaboration transport after verifying
 * its complete event replay and resulting state. The caller must still authenticate/authorize the
 * transport; this function proves project-domain integrity, not identity.
 */
export function appendRecordedTransaction(
  ledger: ProjectLedger,
  transaction: Transaction,
  resultingState?: ProjectState,
): ProjectLedger {
  assertProjectLedgerHeadIntegrity(ledger);
  const revision = currentSnapshot(ledger).revision;
  if (transaction.baseRevision !== revision || transaction.committedRevision !== revision + 1)
    throw new HistoryConflictError(
      `Recorded transaction must advance revision ${revision} to ${revision + 1}`,
      "revision",
    );
  if (ledger.transactions.some((candidate) => candidate.id === transaction.id))
    throw new HistoryConflictError(`Transaction '${transaction.id}' already exists`, "idempotency");
  assertRecordedTransactionForAppend(ledger, transaction);
  if (
    transaction.events.some(
      (event) =>
        (event.type === "entity.upserted" || event.type === "entity.deleted") &&
        event.entityType === "pmpEvaluation",
    )
  )
    retainedPmpIdentities({ ...ledger, transactions: [...ledger.transactions, transaction] });
  let replay = currentState(ledger);
  for (const event of transaction.events) replay = applyRecordedEvent(replay, event);
  const normalized = normalizeProjectState(replay);
  assertProjectState(normalized);
  if (
    resultingState !== undefined &&
    !canonicalEqual(normalized, normalizeProjectState(resultingState))
  )
    throw new HistoryConflictError(
      "Recorded transaction state does not match replayed events",
      "dependency",
    );
  const candidate: ProjectLedger = {
    ...ledger,
    transactions: [...ledger.transactions, cloneJson(transaction)],
    snapshots: snapshotsWithHead(
      ledger,
      normalized,
      transaction.committedRevision,
      transaction.occurredAt,
      transaction.id,
    ),
  };
  assertProjectLedgerHeadIntegrity(candidate);
  return candidate;
}

function expectEqual(actual: unknown, expected: unknown, message: string): void {
  if (!canonicalEqual(actual, expected)) throw new HistoryConflictError(message, "dependency");
}

export function applyRecordedEvent(state: ProjectState, event: ProjectEvent): ProjectState {
  const next = cloneJson(state);
  switch (event.type) {
    case "revision.named":
      return next;
    case "project.updated":
      expectEqual(next.project, event.before, "Recorded project update does not match prior state");
      next.project = cloneJson(event.after);
      break;
    case "entity.upserted": {
      const current = getEntity(next, event.entityType, event.after.id);
      expectEqual(
        current,
        event.before,
        `Recorded ${event.entityType} upsert does not match prior state`,
      );
      replaceEntity(next, event.entityType, event.after as never);
      break;
    }
    case "entity.deleted": {
      const current = getEntity(next, event.entityType, event.before.id);
      expectEqual(
        current,
        event.before,
        `Recorded ${event.entityType} deletion does not match prior state`,
      );
      removeEntity(next, event.entityType, event.before.id);
      break;
    }
  }
  return normalizeProjectState(next);
}

function assertCanReverseEvent(state: ProjectState, event: ProjectEvent): void {
  // Reverts intentionally use canonical value equality, not entity-version identity. Therefore an
  // ABA sequence (A -> B -> C -> B) permits reverting A -> B once B is current again.
  switch (event.type) {
    case "revision.named":
      throw new HistoryConflictError(
        `Named revision '${event.revision.name}' is immutable and cannot be reverted`,
      );
    case "project.updated": {
      const expectedState = cloneJson(state);
      expectedState.project = cloneJson(event.after);
      expectEqual(
        state.project,
        normalizeProjectState(expectedState).project,
        "Project has changed since the transaction being reverted",
      );
      break;
    }
    case "entity.upserted": {
      const expectedState = cloneJson(state);
      replaceEntity(expectedState, event.entityType, event.after as never);
      expectEqual(
        getEntity(state, event.entityType, event.after.id),
        getEntity(normalizeProjectState(expectedState), event.entityType, event.after.id),
        `${event.entityType} '${event.after.id}' has changed since the transaction being reverted`,
      );
      break;
    }
    case "entity.deleted":
      if (getEntity(state, event.entityType, event.before.id))
        throw new HistoryConflictError(
          `${event.entityType} '${event.before.id}' was recreated after the transaction being reverted`,
          "dependency",
        );
      break;
  }
}

function inverseCommand(event: ProjectEvent): ProjectCommand {
  switch (event.type) {
    case "revision.named":
      throw new HistoryConflictError(
        `Named revision '${event.revision.name}' is immutable and has no inverse command`,
      );
    case "project.updated":
      return { type: "update-project", project: event.before };
    case "entity.upserted":
      return event.before
        ? ({
            type: "put-entity",
            entityType: event.entityType,
            entity: event.before,
          } as PutEntityCommand)
        : ({
            type: "delete-entity",
            entityType: event.entityType,
            entityId: event.after.id,
          } satisfies DeleteEntityCommand);
    case "entity.deleted":
      return {
        type: "put-entity",
        entityType: event.entityType,
        entity: event.before,
      } as PutEntityCommand;
  }
}

export function revertTransaction(
  ledger: ProjectLedger,
  transactionId: string,
  metadata: Omit<CommitMetadata, "revertsTransactionId">,
): ProjectLedger {
  const transaction = ledger.transactions.find((candidate) => candidate.id === transactionId);
  if (!transaction) throw new Error(`Transaction '${transactionId}' was not found`);
  const simulated = currentState(ledger);
  const inverseCommands: ProjectCommand[] = [];
  for (const event of [...transaction.events].reverse()) {
    assertCanReverseEvent(simulated, event);
    const inverse = inverseCommand(event);
    inverseCommands.push(inverse);
    const inverseEvent = commandToEvent(simulated, inverse);
    if (!inverseEvent)
      throw new Error("Internal error while constructing compensating transaction");
  }
  return commitTransaction(ledger, inverseCommands, {
    ...metadata,
    revertsTransactionId: transactionId,
  });
}

function ledgerIssue(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

function assertOnlyFields(
  value: object,
  allowed: readonly string[],
  path: string,
  issues: ValidationIssue[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) ledgerIssue(issues, `${path}.${key}`, "unknown field");
  }
}

const ENTITY_TYPES = [
  "scenario",
  "site",
  "equipment",
  "device",
  "interface",
  "ipPrefix",
  "ipAddress",
  "rfLink",
  "rfDesign",
  "rfCalculation",
  "attachment",
  "pmpEvaluation",
] as const;

function appendValidationError(error: unknown, path: string, issues: ValidationIssue[]): void {
  if (error instanceof ProjectValidationError)
    issues.push(...error.issues.map((entry) => ({ ...entry, path: `${path}.${entry.path}` })));
  else ledgerIssue(issues, path, error instanceof Error ? error.message : "is invalid");
}

function validateRecordedEvent(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): ProjectEvent | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    ledgerIssue(issues, path, "must be an object");
    return undefined;
  }
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case "revision.named": {
      assertOnlyFields(event, ["type", "revision"], path, issues);
      if (validateNamedRevisionShape(event.revision, `${path}.revision`, issues)) {
        const revision = event.revision as NamedRevision;
        const { id: _id, ...identityPayload } = revision;
        if (revision.id !== namedRevisionId(identityPayload))
          ledgerIssue(issues, `${path}.revision.id`, "does not match immutable revision content");
      }
      return event as unknown as ProjectEvent;
    }
    case "project.updated":
      assertOnlyFields(event, ["type", "before", "after"], path, issues);
      try {
        assertProjectMetadata(event.before);
        assertProjectMetadata(event.after);
        if (event.before.id !== event.after.id)
          ledgerIssue(issues, path, "project update changes the project ID");
      } catch (error) {
        appendValidationError(error, path, issues);
      }
      return event as unknown as ProjectEvent;
    case "entity.upserted":
    case "entity.deleted": {
      const isUpsert = event.type === "entity.upserted";
      assertOnlyFields(
        event,
        isUpsert ? ["type", "entityType", "before", "after"] : ["type", "entityType", "before"],
        path,
        issues,
      );
      if (!ENTITY_TYPES.includes(event.entityType as (typeof ENTITY_TYPES)[number])) {
        ledgerIssue(issues, `${path}.entityType`, "is invalid");
        return undefined;
      }
      const entityType = event.entityType as EntityType;
      try {
        if (event.before !== undefined) assertEntity(entityType, event.before);
        else if (!isUpsert) ledgerIssue(issues, `${path}.before`, "is required");
        if (isUpsert) {
          assertEntity(entityType, event.after);
          if (
            entityType === "pmpEvaluation" &&
            event.before !== undefined &&
            pmpImmutableChecksum(event.before as PmpEvaluationRecord) !==
              pmpImmutableChecksum(event.after as PmpEvaluationRecord)
          )
            ledgerIssue(issues, path, "PMP evaluation evidence is immutable");
          if (
            typeof event.before === "object" &&
            event.before !== null &&
            (event.before as { id?: unknown }).id !== (event.after as { id?: unknown }).id
          )
            ledgerIssue(issues, path, "upsert changes the entity ID");
        }
      } catch (error) {
        appendValidationError(error, path, issues);
      }
      return event as unknown as ProjectEvent;
    }
    default:
      ledgerIssue(issues, `${path}.type`, "is not a supported event type");
      return undefined;
  }
}

function assertRecordedTransactionForAppend(ledger: ProjectLedger, transaction: Transaction): void {
  const issues: ValidationIssue[] = [];
  const path = `transactions[${ledger.transactions.length}]`;
  if (typeof transaction.id !== "string" || !transaction.id.trim())
    ledgerIssue(issues, `${path}.id`, "must be a non-empty string");
  if (typeof transaction.commandChecksum !== "string" || !transaction.commandChecksum.trim())
    ledgerIssue(issues, `${path}.commandChecksum`, "must be a non-empty string");
  if (typeof transaction.actorId !== "string" || !transaction.actorId.trim())
    ledgerIssue(issues, `${path}.actorId`, "must be a non-empty string");
  if (!(["human", "agent", "system"] as unknown[]).includes(transaction.actorType))
    ledgerIssue(issues, `${path}.actorType`, "is invalid");
  if (!isIsoDateTime(transaction.occurredAt))
    ledgerIssue(issues, `${path}.occurredAt`, "must be an ISO date-time");
  if (
    transaction.expectedRevision !== undefined &&
    transaction.expectedRevision !== transaction.baseRevision
  )
    ledgerIssue(issues, `${path}.expectedRevision`, "must equal the base revision");
  if (transaction.reason !== undefined && typeof transaction.reason !== "string")
    ledgerIssue(issues, `${path}.reason`, "must be a string");
  if (
    transaction.revertsTransactionId !== undefined &&
    (transaction.revertsTransactionId === transaction.id ||
      !ledger.transactions.some(({ id }) => id === transaction.revertsTransactionId))
  )
    ledgerIssue(issues, `${path}.revertsTransactionId`, "must reference a prior transaction");
  if (!Array.isArray(transaction.events) || transaction.events.length === 0)
    ledgerIssue(issues, `${path}.events`, "must contain events");
  else
    transaction.events.forEach((event, index) => {
      validateRecordedEvent(event, `${path}.events[${index}]`, issues);
    });
  const marker = transaction.events.find(
    (event): event is Extract<ProjectEvent, { type: "revision.named" }> =>
      event.type === "revision.named",
  );
  if (marker)
    validateNamedRevisionContext(
      recordedNamedRevisions(ledger.transactions),
      headChainChecksum(ledger),
      currentState(ledger),
      transaction,
      marker,
      `${path}.events[${transaction.events.indexOf(marker)}]`,
      issues,
    );
  const expectedChainChecksum = transactionChainChecksum(
    headChainChecksum(ledger),
    transactionPayload(transaction),
  );
  if (transaction.chainChecksum !== expectedChainChecksum)
    ledgerIssue(issues, `${path}.chainChecksum`, "does not extend the ledger checksum chain");
  if (issues.length > 0) throw new ProjectValidationError("Invalid recorded transaction", issues);
}

function validateSnapshotShape(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): value is Partial<ProjectSnapshot> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    ledgerIssue(issues, path, "must be an object");
    return false;
  }
  assertOnlyFields(
    value,
    ["revision", "createdAt", "transactionId", "checksum", "state"],
    path,
    issues,
  );
  const snapshot = value as Partial<ProjectSnapshot>;
  if (!Number.isSafeInteger(snapshot.revision) || (snapshot.revision ?? -1) < 0)
    ledgerIssue(issues, `${path}.revision`, "must be a non-negative safe integer");
  if (typeof snapshot.createdAt !== "string" || !isIsoDateTime(snapshot.createdAt))
    ledgerIssue(issues, `${path}.createdAt`, "must be an ISO date-time");
  if (snapshot.transactionId !== undefined && typeof snapshot.transactionId !== "string")
    ledgerIssue(issues, `${path}.transactionId`, "must be a string");
  if (typeof snapshot.checksum !== "string")
    ledgerIssue(issues, `${path}.checksum`, "must be a string");
  return true;
}

function validateNamedRevisionShape(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): value is Partial<NamedRevision> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    ledgerIssue(issues, path, "must be an object");
    return false;
  }
  assertOnlyFields(
    value,
    [
      "id",
      "name",
      "description",
      "projectRevision",
      "stateChecksum",
      "historyChecksum",
      "scenarioId",
      "scenarioChecksum",
      "previousMarkerId",
      "actorId",
      "actorType",
      "createdAt",
    ],
    path,
    issues,
  );
  const revision = value as Partial<NamedRevision>;
  if (typeof revision.id !== "string" || !/^revision:sha256:[a-f0-9]{64}$/u.test(revision.id))
    ledgerIssue(issues, `${path}.id`, "must be a deterministic revision SHA-256 ID");
  if (typeof revision.name !== "string" || !revision.name.trim() || revision.name.length > 120)
    ledgerIssue(issues, `${path}.name`, "must be 1 through 120 characters");
  if (revision.description !== undefined && typeof revision.description !== "string")
    ledgerIssue(issues, `${path}.description`, "must be a string");
  else if ((revision.description?.length ?? 0) > 2_000)
    ledgerIssue(issues, `${path}.description`, "must not exceed 2000 characters");
  if (!Number.isSafeInteger(revision.projectRevision) || (revision.projectRevision ?? -1) < 0)
    ledgerIssue(issues, `${path}.projectRevision`, "must be a non-negative safe integer");
  for (const key of ["stateChecksum", "historyChecksum", "scenarioChecksum"] as const)
    if (
      key === "scenarioChecksum" &&
      revision.scenarioId === undefined &&
      revision[key] === undefined
    )
      continue;
    else if (
      key === "scenarioChecksum" &&
      revision.scenarioId !== undefined &&
      revision[key] === undefined
    )
      ledgerIssue(issues, `${path}.${key}`, "is required when scenarioId is present");
    else if (typeof revision[key] !== "string" || !revision[key]?.trim())
      ledgerIssue(issues, `${path}.${key}`, "must be a non-empty string");
  if (revision.scenarioId === undefined && revision.scenarioChecksum !== undefined)
    ledgerIssue(issues, `${path}.scenarioChecksum`, "requires scenarioId");
  for (const key of ["scenarioId", "previousMarkerId"] as const)
    if (
      revision[key] !== undefined &&
      (typeof revision[key] !== "string" || !revision[key]?.trim())
    )
      ledgerIssue(issues, `${path}.${key}`, "must be a non-empty string");
  if (typeof revision.actorId !== "string" || !revision.actorId.trim())
    ledgerIssue(issues, `${path}.actorId`, "must be a non-empty string");
  if (!(revision.actorType && ["human", "agent", "system"].includes(revision.actorType)))
    ledgerIssue(issues, `${path}.actorType`, "is invalid");
  if (typeof revision.createdAt !== "string" || !isIsoDateTime(revision.createdAt))
    ledgerIssue(issues, `${path}.createdAt`, "must be an ISO date-time");
  return true;
}

function recordedNamedRevisions(transactions: readonly Transaction[]): NamedRevision[] {
  return transactions.flatMap((transaction) =>
    transaction.events.flatMap((event) =>
      event.type === "revision.named" ? [event.revision] : [],
    ),
  );
}

function validateNamedRevisionContext(
  prior: readonly NamedRevision[],
  precedingHistoryChecksum: string | undefined,
  state: ProjectState,
  transaction: Transaction,
  event: Extract<ProjectEvent, { type: "revision.named" }>,
  path: string,
  issues: ValidationIssue[],
): void {
  const revision = event.revision;
  if (transaction.events.length !== 1)
    ledgerIssue(issues, path, "must be the only event in its transaction");
  if (transaction.revertsTransactionId !== undefined)
    ledgerIssue(issues, path, "cannot be a compensating revert");
  if (transaction.commandChecksum !== checksum({ type: "name-revision", revision }))
    ledgerIssue(issues, `${path}.revision`, "does not match the transaction command checksum");
  if (revision.projectRevision !== transaction.baseRevision)
    ledgerIssue(issues, `${path}.revision.projectRevision`, "must equal transaction baseRevision");
  if (revision.historyChecksum !== precedingHistoryChecksum)
    ledgerIssue(issues, `${path}.revision.historyChecksum`, "does not identify prior history");
  if (
    revision.actorId !== transaction.actorId ||
    revision.actorType !== transaction.actorType ||
    revision.createdAt !== transaction.occurredAt
  )
    ledgerIssue(issues, `${path}.revision`, "provenance does not match its transaction");
  if (revision.previousMarkerId !== prior.at(-1)?.id)
    ledgerIssue(issues, `${path}.revision.previousMarkerId`, "does not identify the prior marker");
  if (prior.some(({ id }) => id === revision.id))
    ledgerIssue(issues, `${path}.revision.id`, "duplicates a named revision ID");
  const nameKey = namedRevisionNameKey(revision.name);
  if (prior.some(({ name }) => namedRevisionNameKey(name) === nameKey))
    ledgerIssue(issues, `${path}.revision.name`, "duplicates a named revision name");
  if (revision.stateChecksum !== checksum(state))
    ledgerIssue(issues, `${path}.revision.stateChecksum`, "does not match pre-marker state");
  if (revision.scenarioId === undefined) return;
  if (!state.scenarios.some(({ id }) => id === revision.scenarioId)) {
    ledgerIssue(issues, `${path}.revision.scenarioId`, "was not present in pre-marker state");
    return;
  }
  if (revision.scenarioChecksum !== checksum(projectScenario(state, revision.scenarioId).state))
    ledgerIssue(issues, `${path}.revision.scenarioChecksum`, "does not match scenario state");
}

export function assertProjectLedgerIntegrity(value: unknown): asserts value is ProjectLedger {
  const issues: ValidationIssue[] = [];
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ProjectValidationError("Invalid project ledger", [
      { path: "$", message: "must be an object" },
    ]);
  const ledger = value as Partial<ProjectLedger>;
  assertOnlyFields(value, ["format", "formatVersion", "transactions", "snapshots"], "$", issues);
  if (ledger.format !== PORTABLE_FORMAT) ledgerIssue(issues, "format", "unsupported format");
  if (ledger.formatVersion !== PORTABLE_FORMAT_VERSION)
    ledgerIssue(issues, "formatVersion", "unsupported format version");
  if (!Array.isArray(ledger.transactions)) ledgerIssue(issues, "transactions", "must be an array");
  if (!Array.isArray(ledger.snapshots) || ledger.snapshots.length === 0)
    ledgerIssue(issues, "snapshots", "must contain at least the genesis snapshot");
  if (issues.length > 0) throw new ProjectValidationError("Invalid project ledger", issues);

  const transactions = ledger.transactions as unknown[];
  const snapshots = ledger.snapshots as unknown[];
  const expectedSnapshotRevisions = [0];
  for (
    let revision = PROJECT_CHECKPOINT_INTERVAL;
    revision <= transactions.length;
    revision += PROJECT_CHECKPOINT_INTERVAL
  )
    expectedSnapshotRevisions.push(revision);
  if (transactions.length > 0 && expectedSnapshotRevisions.at(-1) !== transactions.length)
    expectedSnapshotRevisions.push(transactions.length);
  const actualSnapshotRevisions = snapshots.map((snapshot) =>
    typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot)
      ? (snapshot as { revision?: unknown }).revision
      : undefined,
  );
  if (!canonicalEqual(actualSnapshotRevisions, expectedSnapshotRevisions))
    ledgerIssue(
      issues,
      "snapshots",
      `must contain genesis, every ${PROJECT_CHECKPOINT_INTERVAL}-revision checkpoint, and the current head`,
    );
  const snapshotsByRevision = new Map<number, Partial<ProjectSnapshot>>();
  for (const [index, snapshot] of snapshots.entries()) {
    if (!validateSnapshotShape(snapshot, `snapshots[${index}]`, issues)) continue;
    if (typeof snapshot.revision === "number") {
      if (snapshotsByRevision.has(snapshot.revision))
        ledgerIssue(issues, `snapshots[${index}].revision`, "duplicates a checkpoint revision");
      else snapshotsByRevision.set(snapshot.revision, snapshot);
    }
  }
  const first = snapshots[0] as Partial<ProjectSnapshot> | undefined;
  if (first?.revision !== 0 || first.transactionId !== undefined)
    ledgerIssue(issues, "snapshots[0]", "must be a revision-zero genesis snapshot");
  try {
    assertProjectState(first?.state);
  } catch (error) {
    if (error instanceof ProjectValidationError)
      issues.push(
        ...error.issues.map((entry) => ({ ...entry, path: `snapshots[0].${entry.path}` })),
      );
    else throw error;
  }
  if (first?.state && first.checksum !== checksum(first.state))
    ledgerIssue(issues, "snapshots[0].checksum", "does not match snapshot state");

  if (issues.length > 0) throw new ProjectValidationError("Invalid project ledger", issues);

  let replay = cloneJson(first?.state as ProjectState);
  const pmpIdentities = new Map(
    (replay.pmpEvaluations ?? []).map((record) => [record.id, pmpImmutableChecksum(record)]),
  );
  const ids = new Set<string>();
  const priorNamedRevisions: NamedRevision[] = [];
  let previousChainChecksum = first?.checksum;
  for (const [index, rawTransaction] of transactions.entries()) {
    const path = `transactions[${index}]`;
    const precedingHistoryChecksum = previousChainChecksum;
    if (
      typeof rawTransaction !== "object" ||
      rawTransaction === null ||
      Array.isArray(rawTransaction)
    ) {
      ledgerIssue(issues, path, "must be an object");
      continue;
    }
    const transaction = rawTransaction as Partial<Transaction>;
    assertOnlyFields(
      rawTransaction,
      [
        "id",
        "commandChecksum",
        "chainChecksum",
        "actorId",
        "actorType",
        "occurredAt",
        "expectedRevision",
        "reason",
        "revertsTransactionId",
        "baseRevision",
        "committedRevision",
        "events",
      ],
      path,
      issues,
    );
    if (typeof transaction.id !== "string" || !transaction.id.trim())
      ledgerIssue(issues, `${path}.id`, "must be a non-empty string");
    else if (ids.has(transaction.id))
      ledgerIssue(issues, `${path}.id`, "duplicates a transaction ID");
    else ids.add(transaction.id);
    if (typeof transaction.commandChecksum !== "string" || !transaction.commandChecksum.trim())
      ledgerIssue(issues, `${path}.commandChecksum`, "must be a non-empty string");
    if (typeof transaction.chainChecksum !== "string" || !transaction.chainChecksum.trim())
      ledgerIssue(issues, `${path}.chainChecksum`, "must be a non-empty string");
    if (typeof transaction.actorId !== "string" || !transaction.actorId.trim())
      ledgerIssue(issues, `${path}.actorId`, "must be a non-empty string");
    if (!(["human", "agent", "system"] as unknown[]).includes(transaction.actorType))
      ledgerIssue(issues, `${path}.actorType`, "is invalid");
    if (typeof transaction.occurredAt !== "string" || !isIsoDateTime(transaction.occurredAt))
      ledgerIssue(issues, `${path}.occurredAt`, "must be an ISO date-time");
    if (
      transaction.expectedRevision !== undefined &&
      transaction.expectedRevision !== transaction.baseRevision
    )
      ledgerIssue(issues, `${path}.expectedRevision`, "must equal the base revision");
    if (transaction.reason !== undefined && typeof transaction.reason !== "string")
      ledgerIssue(issues, `${path}.reason`, "must be a string");
    if (
      transaction.revertsTransactionId !== undefined &&
      (typeof transaction.revertsTransactionId !== "string" ||
        transaction.revertsTransactionId === transaction.id ||
        !ids.has(transaction.revertsTransactionId))
    )
      ledgerIssue(issues, `${path}.revertsTransactionId`, "must reference a prior transaction");
    if (transaction.baseRevision !== index || transaction.committedRevision !== index + 1)
      ledgerIssue(issues, path, "revision sequence is not contiguous");
    if (typeof previousChainChecksum === "string") {
      const { chainChecksum: _chainChecksum, ...payload } = rawTransaction as Transaction;
      const expectedChainChecksum = transactionChainChecksum(previousChainChecksum, payload);
      if (transaction.chainChecksum !== expectedChainChecksum)
        ledgerIssue(issues, `${path}.chainChecksum`, "does not extend the ledger checksum chain");
      if (typeof transaction.chainChecksum === "string")
        previousChainChecksum = transaction.chainChecksum;
    }
    if (!Array.isArray(transaction.events) || transaction.events.length === 0) {
      ledgerIssue(issues, `${path}.events`, "must contain events");
      continue;
    }
    for (const [eventIndex, rawEvent] of transaction.events.entries()) {
      const eventPath = `${path}.events[${eventIndex}]`;
      const event = validateRecordedEvent(rawEvent, eventPath, issues);
      if (!event) continue;
      if (event.type === "entity.upserted" && event.entityType === "pmpEvaluation") {
        const record = event.after as PmpEvaluationRecord;
        const identity = pmpImmutableChecksum(record);
        const previous = pmpIdentities.get(record.id);
        if (previous !== undefined && previous !== identity)
          ledgerIssue(
            issues,
            eventPath,
            "PMP evaluation ID reuses different retained immutable evidence",
          );
        pmpIdentities.set(record.id, identity);
      }
      if (event.type === "revision.named") {
        validateNamedRevisionContext(
          priorNamedRevisions,
          precedingHistoryChecksum,
          replay,
          rawTransaction as Transaction,
          event,
          eventPath,
          issues,
        );
        priorNamedRevisions.push(event.revision);
      }
      try {
        replay = applyRecordedEvent(replay, event);
      } catch (error) {
        ledgerIssue(issues, eventPath, error instanceof Error ? error.message : "invalid event");
      }
    }
    try {
      assertProjectState(replay);
    } catch (error) {
      ledgerIssue(
        issues,
        path,
        error instanceof Error ? error.message : "produces invalid project state",
      );
    }
    const snapshot = snapshotsByRevision.get(index + 1);
    if (snapshot) {
      const snapshotIndex = snapshots.indexOf(snapshot);
      if (snapshot.revision !== index + 1 || snapshot.transactionId !== transaction.id)
        ledgerIssue(
          issues,
          `snapshots[${snapshotIndex}]`,
          "does not identify the corresponding transaction",
        );
      if (!canonicalEqual(snapshot.state, replay))
        ledgerIssue(issues, `snapshots[${snapshotIndex}].state`, "does not match replayed history");
      if (snapshot.state && snapshot.checksum !== checksum(snapshot.state))
        ledgerIssue(
          issues,
          `snapshots[${snapshotIndex}].checksum`,
          "does not match snapshot state",
        );
    }
  }
  if (issues.length > 0) throw new ProjectValidationError("Invalid project ledger", issues);
}
