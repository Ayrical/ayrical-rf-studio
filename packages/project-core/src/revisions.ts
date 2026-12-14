import type {
  CommitMetadata,
  EntityType,
  NamedRevision,
  ProjectEntity,
  ProjectLedger,
  ProjectState,
  Provenance,
  Transaction,
} from "./domain.js";
import {
  appendRecordedTransaction,
  assertProjectLedgerHeadIntegrity,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  rechainRecordedTransaction,
  stateAtRevision,
} from "./history.js";
import { sha256Checksum } from "./rf-integrity.js";
import {
  planCloneScenarioFromState,
  projectScenario,
  referencedScenarioState,
  type ScenarioCloneInput,
  type ScenarioClonePlan,
} from "./scenarios.js";
import {
  canonicalEqual,
  checksum,
  cloneJson,
  namedRevisionId,
  namedRevisionNameKey,
} from "./serialization.js";
import { getEntityCollection, isIsoDateTime } from "./validation.js";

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
  "pmpEvaluation",
  "attachment",
] as const satisfies readonly EntityType[];

export interface CreateNamedRevisionInput {
  name: string;
  description?: string;
  scenarioId?: string;
}

function validateInput(input: CreateNamedRevisionInput): CreateNamedRevisionInput {
  const name = input.name.trim();
  const description = input.description?.trim() || undefined;
  if (!name || name.length > 120) throw new Error("Revision name must be 1 through 120 characters");
  if ((description?.length ?? 0) > 2_000)
    throw new Error("Revision description must not exceed 2000 characters");
  if (input.scenarioId !== undefined && !input.scenarioId.trim())
    throw new Error("Revision scenario ID must not be empty");
  return {
    name,
    ...(description === undefined ? {} : { description }),
    ...(input.scenarioId === undefined ? {} : { scenarioId: input.scenarioId }),
  };
}

/** Named revisions are derived from immutable audit events; there is no mutable side index. */
export function listNamedRevisions(ledger: ProjectLedger): NamedRevision[] {
  return ledger.transactions.flatMap((transaction) =>
    transaction.events.flatMap((event) =>
      event.type === "revision.named" ? [cloneJson(event.revision)] : [],
    ),
  );
}

export function resolveNamedRevision(ledger: ProjectLedger, revisionId: string): NamedRevision {
  const revision = listNamedRevisions(ledger).find(({ id }) => id === revisionId);
  if (!revision) throw new Error(`Named revision '${revisionId}' was not found`);
  return revision;
}

/**
 * Appends a marker-only transaction. The ordinary project revision advances, so native/MCP CAS,
 * autosave, recovery, and collaboration observe the marker exactly like every other durable write.
 */
export function createNamedRevision(
  ledger: ProjectLedger,
  rawInput: CreateNamedRevisionInput,
  metadata: CommitMetadata,
): ProjectLedger {
  assertProjectLedgerHeadIntegrity(ledger);
  const input = validateInput(rawInput);
  if (!metadata.transactionId.trim() || !metadata.actorId.trim())
    throw new Error("Transaction and actor IDs must not be empty");
  if (!isIsoDateTime(metadata.occurredAt))
    throw new Error("Transaction occurredAt must be an ISO-8601 date-time");
  const existing = ledger.transactions.find(({ id }) => id === metadata.transactionId);
  if (existing) {
    const marker = existing.events.length === 1 ? existing.events[0] : undefined;
    const expectedReason = metadata.reason ?? `Name revision ${input.name}`;
    if (
      marker?.type === "revision.named" &&
      marker.revision.name === input.name &&
      marker.revision.description === input.description &&
      marker.revision.scenarioId === input.scenarioId &&
      existing.actorId === metadata.actorId &&
      existing.actorType === metadata.actorType &&
      existing.occurredAt === metadata.occurredAt &&
      existing.expectedRevision === metadata.expectedRevision &&
      existing.reason === expectedReason
    )
      return cloneJson(ledger);
    throw new HistoryConflictError(
      `Transaction '${metadata.transactionId}' already exists with different content`,
      "idempotency",
    );
  }
  const snapshot = currentSnapshot(ledger);
  if (metadata.expectedRevision !== undefined && metadata.expectedRevision !== snapshot.revision)
    throw new HistoryConflictError(
      `Expected revision ${metadata.expectedRevision}, but current revision is ${snapshot.revision}`,
      "revision",
    );
  const prior = listNamedRevisions(ledger);
  const normalizedName = namedRevisionNameKey(input.name);
  if (prior.some(({ name }) => namedRevisionNameKey(name) === normalizedName))
    throw new HistoryConflictError(`Named revision '${input.name}' already exists`, "dependency");
  const state = currentState(ledger);
  if (input.scenarioId && !state.scenarios.some(({ id }) => id === input.scenarioId))
    throw new Error(`Scenario '${input.scenarioId}' was not found`);
  const historyChecksum =
    ledger.transactions.at(-1)?.chainChecksum ?? ledger.snapshots[0]?.checksum;
  if (!historyChecksum) throw new Error("Project history does not have a genesis checksum");
  const previousMarker = prior.at(-1);
  const identityPayload: Omit<NamedRevision, "id"> = {
    name: input.name,
    ...(input.description === undefined ? {} : { description: input.description }),
    projectRevision: snapshot.revision,
    stateChecksum: snapshot.checksum,
    historyChecksum,
    ...(input.scenarioId === undefined
      ? {}
      : {
          scenarioId: input.scenarioId,
          scenarioChecksum: checksum(projectScenario(state, input.scenarioId).state),
        }),
    ...(previousMarker === undefined ? {} : { previousMarkerId: previousMarker.id }),
    actorId: metadata.actorId,
    actorType: metadata.actorType,
    createdAt: metadata.occurredAt,
  };
  const revision: NamedRevision = {
    id: namedRevisionId(identityPayload),
    ...identityPayload,
  };
  const transactionPayload: Omit<Transaction, "chainChecksum"> = {
    id: metadata.transactionId,
    commandChecksum: checksum({ type: "name-revision", revision }),
    actorId: metadata.actorId,
    actorType: metadata.actorType,
    occurredAt: metadata.occurredAt,
    ...(metadata.expectedRevision === undefined
      ? {}
      : { expectedRevision: metadata.expectedRevision }),
    reason: metadata.reason ?? `Name revision ${revision.name}`,
    baseRevision: snapshot.revision,
    committedRevision: snapshot.revision + 1,
    events: [{ type: "revision.named", revision }],
  };
  const transaction = rechainRecordedTransaction(ledger, transactionPayload);
  return appendRecordedTransaction(ledger, transaction, state);
}

export type RevisionChangeKind = "created" | "updated" | "deleted";

export interface RevisionChange {
  entityType: EntityType | "project";
  entityId: string;
  kind: RevisionChangeKind;
  beforeChecksum?: string;
  afterChecksum?: string;
  changedPaths: string[];
  pathsTruncated: boolean;
}

export interface RevisionDiff {
  leftRevision: number;
  rightRevision: number;
  scenarioId?: string;
  changes: RevisionChange[];
  counts: Record<RevisionChangeKind, number>;
  truncated: boolean;
}

export interface RevisionDiffOptions {
  scenarioId?: string;
  maxChanges?: number;
  maxPathsPerChange?: number;
  maxSerializedBytes?: number;
}

function boundedLimit(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > 100_000)
    throw new RangeError(`${label} must be a positive safe integer no greater than 100000`);
  return result;
}

function boundedSerializedBytes(value: number | undefined): number {
  const result = value ?? 10 * 1024 * 1024;
  if (!Number.isSafeInteger(result) || result < 1_024 || result > 50 * 1024 * 1024) {
    throw new RangeError("maxSerializedBytes must be between 1024 bytes and 50 MiB");
  }
  return result;
}

function changedPaths(
  left: unknown,
  right: unknown,
  maximum: number,
): {
  paths: string[];
  truncated: boolean;
} {
  const paths: string[] = [];
  const queue: Array<{ left: unknown; right: unknown; path: string }> = [{ left, right, path: "" }];
  let truncated = false;
  while (queue.length > 0) {
    const candidate = queue.shift();
    if (!candidate || canonicalEqual(candidate.left, candidate.right)) continue;
    if (paths.length >= maximum) {
      truncated = true;
      break;
    }
    const leftObject =
      typeof candidate.left === "object" &&
      candidate.left !== null &&
      !Array.isArray(candidate.left)
        ? (candidate.left as Record<string, unknown>)
        : undefined;
    const rightObject =
      typeof candidate.right === "object" &&
      candidate.right !== null &&
      !Array.isArray(candidate.right)
        ? (candidate.right as Record<string, unknown>)
        : undefined;
    if (!leftObject || !rightObject) {
      paths.push(candidate.path || "/");
      continue;
    }
    for (const key of [
      ...new Set([...Object.keys(leftObject), ...Object.keys(rightObject)]),
    ].sort()) {
      const escaped = key.replace(/~/gu, "~0").replace(/\//gu, "~1");
      queue.push({
        left: leftObject[key],
        right: rightObject[key],
        path: `${candidate.path}/${escaped}`,
      });
    }
  }
  return { paths, truncated };
}

function change(
  entityType: RevisionChange["entityType"],
  entityId: string,
  before: unknown,
  after: unknown,
  maximumPaths: number,
): RevisionChange | undefined {
  if (canonicalEqual(before, after)) return undefined;
  const kind: RevisionChangeKind =
    before === undefined ? "created" : after === undefined ? "deleted" : "updated";
  const paths = changedPaths(before, after, maximumPaths);
  return {
    entityType,
    entityId,
    kind,
    ...(before === undefined ? {} : { beforeChecksum: sha256Checksum(before) }),
    ...(after === undefined ? {} : { afterChecksum: sha256Checksum(after) }),
    changedPaths: paths.paths,
    pathsTruncated: paths.truncated,
  };
}

function scopedState(state: ProjectState, scenarioId: string | undefined): ProjectState {
  return scenarioId === undefined ? state : referencedScenarioState(state, scenarioId);
}

function boundedSerializedChanges(
  base: Omit<RevisionDiff, "changes" | "truncated">,
  changes: readonly RevisionChange[],
  maximumBytes: number,
): RevisionChange[] {
  let low = 0;
  let high = changes.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate: RevisionDiff = {
      ...base,
      changes: changes.slice(0, middle),
      truncated: middle !== changes.length,
    };
    if (new TextEncoder().encode(JSON.stringify(candidate)).byteLength <= maximumBytes)
      low = middle;
    else high = middle - 1;
  }
  return changes.slice(0, low);
}

/** Deterministic structural diff. It fingerprints records instead of duplicating large payloads. */
export function compareProjectRevisions(
  ledger: ProjectLedger,
  leftRevision: number,
  rightRevision: number,
  options: RevisionDiffOptions = {},
): RevisionDiff {
  const maximumChanges = boundedLimit(options.maxChanges, 10_000, "maxChanges");
  const maximumPaths = boundedLimit(options.maxPathsPerChange, 100, "maxPathsPerChange");
  const maximumBytes = boundedSerializedBytes(options.maxSerializedBytes);
  const left = scopedState(stateAtRevision(ledger, leftRevision), options.scenarioId);
  const right = scopedState(stateAtRevision(ledger, rightRevision), options.scenarioId);
  const all: RevisionChange[] = [];
  const projectChange = change(
    "project",
    left.project.id,
    left.project,
    right.project,
    maximumPaths,
  );
  if (projectChange) all.push(projectChange);
  for (const entityType of ENTITY_TYPES) {
    const leftById = new Map(
      getEntityCollection(left, entityType).map((entity) => [entity.id, entity as ProjectEntity]),
    );
    const rightById = new Map(
      getEntityCollection(right, entityType).map((entity) => [entity.id, entity as ProjectEntity]),
    );
    for (const id of [...new Set([...leftById.keys(), ...rightById.keys()])].sort()) {
      const item = change(entityType, id, leftById.get(id), rightById.get(id), maximumPaths);
      if (item) all.push(item);
    }
  }
  const countBounded = all.slice(0, maximumChanges);
  const counts = { created: 0, updated: 0, deleted: 0 };
  for (const item of all) counts[item.kind] += 1;
  const base = {
    leftRevision,
    rightRevision,
    ...(options.scenarioId === undefined ? {} : { scenarioId: options.scenarioId }),
    counts,
  };
  const changes = boundedSerializedChanges(base, countBounded, maximumBytes);
  return {
    ...base,
    changes,
    truncated: changes.length !== all.length,
  };
}

export function compareNamedRevisions(
  ledger: ProjectLedger,
  leftRevisionId: string,
  rightRevisionId: string,
  options: Omit<RevisionDiffOptions, "scenarioId"> = {},
): RevisionDiff {
  const left = resolveNamedRevision(ledger, leftRevisionId);
  const right = resolveNamedRevision(ledger, rightRevisionId);
  const scenarioId =
    left.scenarioId !== undefined && left.scenarioId === right.scenarioId
      ? left.scenarioId
      : undefined;
  return compareProjectRevisions(ledger, left.projectRevision, right.projectRevision, {
    ...options,
    ...(scenarioId === undefined ? {} : { scenarioId }),
  });
}

export interface RestoreScenarioFromRevisionInput {
  revisionId: string;
  sourceScenarioId?: string;
  target: ScenarioCloneInput["target"];
}

export interface RestoreScenarioFromRevisionPlan extends ScenarioClonePlan {
  namedRevision: NamedRevision;
  sourceScenarioId: string;
}

/** Restores historical work safely as a new materialized scenario; it never resets project head. */
export function planRestoreScenarioFromRevision(
  ledger: ProjectLedger,
  input: RestoreScenarioFromRevisionInput,
  provenance: Provenance,
): RestoreScenarioFromRevisionPlan {
  const namedRevision = resolveNamedRevision(ledger, input.revisionId);
  const sourceScenarioId = input.sourceScenarioId ?? namedRevision.scenarioId;
  if (!sourceScenarioId)
    throw new Error("A source scenario is required for a project-wide named revision");
  const historicalState = stateAtRevision(ledger, namedRevision.projectRevision);
  if (
    namedRevision.scenarioId === sourceScenarioId &&
    namedRevision.scenarioChecksum !==
      checksum(projectScenario(historicalState, sourceScenarioId).state)
  )
    throw new HistoryConflictError(
      "Named revision scenario checksum does not match history",
      "dependency",
    );
  const plan = planCloneScenarioFromState(
    currentState(ledger),
    historicalState,
    { sourceScenarioId, target: input.target },
    provenance,
  );
  return { ...plan, namedRevision, sourceScenarioId };
}
