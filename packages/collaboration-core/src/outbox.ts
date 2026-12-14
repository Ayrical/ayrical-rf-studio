import {
  canonicalStringify,
  checksum,
  cloneJson,
  type ProjectCommand,
} from "@ayrical-rf/project-core";
import type {
  ConflictResolutionJournalEntry,
  ConflictResolutionRecord,
  ConflictResolutionReversalRecord,
  ConflictResolutionTransitionIntent,
  DurableConflictOutboxStore,
  DurableOutboxSnapshot,
  DurableOutboxStore,
  PendingChange,
  PreparedPushIdentity,
  SyncConflict,
} from "./types.js";

const OUTBOX_FORMAT = "rfstudio.collaboration-outbox";
const OUTBOX_VERSION = 3;
const CHAINED_OUTBOX_VERSION = 2;
const LEGACY_OUTBOX_VERSION = 1;
const MAX_OUTBOX_BYTES = 10 * 1024 * 1024;
const JOURNAL_ROLLOVER_BYTES = 9 * 1024 * 1024;
const MAX_PENDING_CHANGES = 10_000;
const MAX_COMMANDS_PER_CHANGE = 10_000;
const MAX_ACTIVE_JOURNAL_ENTRIES = 1_000;
const JOURNAL_GENESIS = "rfstudio:conflict-journal:genesis";

interface ChainedJournalEntry {
  sequence: number;
  previousChecksum: string;
  checksum: string;
  entry: ConflictResolutionJournalEntry;
}

interface JournalArchiveReference {
  key: string;
  firstSequence: number;
  lastSequence: number;
  previousChecksum: string;
  headChecksum: string;
  entryCount: number;
  archiveChecksum: string;
}

interface JournalArchiveEnvelope {
  format: "rfstudio.collaboration-journal-archive";
  version: 1;
  projectId: string;
  reference: JournalArchiveReference;
  entries: ChainedJournalEntry[];
}

interface OutboxEnvelope {
  format: typeof OUTBOX_FORMAT;
  version: typeof OUTBOX_VERSION;
  projectId: string;
  generation: number;
  pendingChecksum: string;
  pending: PendingChange[];
  journalHead: string;
  archives: JournalArchiveReference[];
  journal: ChainedJournalEntry[];
  transition?: ConflictResolutionTransitionIntent;
  transitionChecksum?: string;
}

interface DecodedOutboxEnvelope extends OutboxEnvelope {
  legacyJournal?: ConflictResolutionJournalEntry[];
}

/**
 * The platform adapter must implement this with a process-safe lock plus atomic replacement
 * (temporary file + fsync + rename on desktop). Returning false signals a compare-and-swap race.
 */
export interface AtomicOutboxBackend {
  read(key: string): Promise<string | null>;
  compareAndSwap(key: string, expected: string | null, replacement: string): Promise<boolean>;
}

export class OutboxConcurrencyError extends Error {
  constructor(message = "The durable outbox changed concurrently") {
    super(message);
    this.name = "OutboxConcurrencyError";
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0)
    throw new TypeError(`${label} contains unknown field '${unexpected[0]}'`);
}

function nonEmptyText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError(`${label} must be a non-empty string`);
  return value;
}

function safeRevision(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError(`${label} must be a non-negative safe integer`);
  return value as number;
}

function scan(value: unknown, path = "$", depth = 0): void {
  if (depth > 50) throw new TypeError(`${path} is nested too deeply`);
  if (Array.isArray(value)) {
    if (value.length > 1_000_000) throw new TypeError(`${path} exceeds the array limit`);
    value.forEach((entry, index) => {
      scan(entry, `${path}[${index}]`, depth + 1);
    });
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "__proto__" || key === "prototype" || key === "constructor")
      throw new TypeError(`${path}.${key} is unsafe`);
    scan(entry, `${path}.${key}`, depth + 1);
  }
}

function decodePreparedPush(value: unknown): PreparedPushIdentity {
  const input = record(value, "preparedPush");
  exactKeys(
    input,
    ["transactionId", "baseRevision", "transactionChecksum", "snapshotChecksum"],
    "preparedPush",
  );
  return {
    transactionId: nonEmptyText(input.transactionId, "preparedPush.transactionId"),
    baseRevision: safeRevision(input.baseRevision, "preparedPush.baseRevision"),
    transactionChecksum: nonEmptyText(
      input.transactionChecksum,
      "preparedPush.transactionChecksum",
    ),
    snapshotChecksum: nonEmptyText(input.snapshotChecksum, "preparedPush.snapshotChecksum"),
  };
}

function decodeCommand(value: unknown, label: string): ProjectCommand {
  const input = record(value, label);
  const type = nonEmptyText(input.type, `${label}.type`);
  if (type === "update-project") {
    exactKeys(input, ["type", "project"], label);
    record(input.project, `${label}.project`);
  } else if (type === "put-entity") {
    exactKeys(input, ["type", "entityType", "entity"], label);
    nonEmptyText(input.entityType, `${label}.entityType`);
    record(input.entity, `${label}.entity`);
  } else if (type === "delete-entity") {
    exactKeys(input, ["type", "entityType", "entityId"], label);
    nonEmptyText(input.entityType, `${label}.entityType`);
    nonEmptyText(input.entityId, `${label}.entityId`);
  } else {
    throw new TypeError(`${label}.type is unsupported`);
  }
  // Full entity and command semantics are authoritatively validated by project-core during replay.
  return cloneJson(input) as unknown as ProjectCommand;
}

function decodePending(value: unknown, index: number): PendingChange {
  const label = `pending[${index}]`;
  const input = record(value, label);
  exactKeys(
    input,
    ["localTransactionId", "cloudBaseRevision", "commands", "metadata", "preparedPush"],
    label,
  );
  if (
    !Array.isArray(input.commands) ||
    input.commands.length === 0 ||
    input.commands.length > MAX_COMMANDS_PER_CHANGE
  )
    throw new TypeError(`${label}.commands must be a bounded non-empty array`);
  const metadata = record(input.metadata, `${label}.metadata`);
  exactKeys(
    metadata,
    ["actorId", "actorType", "occurredAt", "reason", "revertsTransactionId"],
    `${label}.metadata`,
  );
  const actorType = metadata.actorType;
  if (actorType !== "human" && actorType !== "agent" && actorType !== "system")
    throw new TypeError(`${label}.metadata.actorType is invalid`);
  const occurredAt = nonEmptyText(metadata.occurredAt, `${label}.metadata.occurredAt`);
  if (!Number.isFinite(Date.parse(occurredAt)))
    throw new TypeError(`${label}.metadata.occurredAt must be an ISO date-time`);
  return {
    localTransactionId: nonEmptyText(input.localTransactionId, `${label}.localTransactionId`),
    cloudBaseRevision: safeRevision(input.cloudBaseRevision, `${label}.cloudBaseRevision`),
    commands: input.commands.map((command, commandIndex) =>
      decodeCommand(command, `${label}.commands[${commandIndex}]`),
    ),
    metadata: {
      actorId: nonEmptyText(metadata.actorId, `${label}.metadata.actorId`),
      actorType,
      occurredAt,
      ...(metadata.reason === undefined
        ? {}
        : { reason: nonEmptyText(metadata.reason, `${label}.metadata.reason`) }),
      ...(metadata.revertsTransactionId === undefined
        ? {}
        : {
            revertsTransactionId: nonEmptyText(
              metadata.revertsTransactionId,
              `${label}.metadata.revertsTransactionId`,
            ),
          }),
    },
    ...(input.preparedPush === undefined
      ? {}
      : { preparedPush: decodePreparedPush(input.preparedPush) }),
  };
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 10_000)
    throw new TypeError(`${label} must be a bounded array`);
  return value.map((entry, index) => nonEmptyText(entry, `${label}[${index}]`));
}

function decodeConflict(value: unknown, label: string): SyncConflict {
  const input = record(value, label);
  exactKeys(
    input,
    ["pendingTransactionId", "reason", "objectKeys", "remoteTransactionIds", "message"],
    label,
  );
  if (input.reason !== "same-object-changed" && input.reason !== "replay-invalid")
    throw new TypeError(`${label}.reason is invalid`);
  return {
    pendingTransactionId: nonEmptyText(input.pendingTransactionId, `${label}.pendingTransactionId`),
    reason: input.reason,
    objectKeys: stringArray(input.objectKeys, `${label}.objectKeys`),
    remoteTransactionIds: stringArray(input.remoteTransactionIds, `${label}.remoteTransactionIds`),
    message: nonEmptyText(input.message, `${label}.message`),
  };
}

function isoDate(value: unknown, label: string): string {
  const result = nonEmptyText(value, label);
  if (!Number.isFinite(Date.parse(result)))
    throw new TypeError(`${label} must be an ISO date-time`);
  return result;
}

function decodeJournalEntry(value: unknown, index: number): ConflictResolutionJournalEntry {
  const label = `journal[${index}]`;
  const input = record(value, label);
  if (input.type === "conflict.resolved") {
    exactKeys(
      input,
      [
        "type",
        "resolutionId",
        "strategy",
        "pendingChange",
        "conflict",
        "actorId",
        "actorType",
        "occurredAt",
        "projectRevisionBefore",
        "projectRevisionAfter",
        "resolutionTransactionId",
        "scenarioId",
      ],
      label,
    );
    if (
      input.strategy !== "choose-remote" &&
      input.strategy !== "reapply-local" &&
      input.strategy !== "preserve-both-as-scenario"
    )
      throw new TypeError(`${label}.strategy is invalid`);
    const result: ConflictResolutionRecord = {
      type: "conflict.resolved",
      resolutionId: nonEmptyText(input.resolutionId, `${label}.resolutionId`),
      strategy: input.strategy,
      pendingChange: decodePending(input.pendingChange, index),
      conflict: decodeConflict(input.conflict, `${label}.conflict`),
      actorId: nonEmptyText(input.actorId, `${label}.actorId`),
      actorType:
        input.actorType === undefined
          ? "human"
          : input.actorType === "human" || input.actorType === "agent"
            ? input.actorType
            : (() => {
                throw new TypeError(`${label}.actorType is invalid`);
              })(),
      occurredAt: isoDate(input.occurredAt, `${label}.occurredAt`),
      projectRevisionBefore: safeRevision(
        input.projectRevisionBefore,
        `${label}.projectRevisionBefore`,
      ),
      projectRevisionAfter: safeRevision(
        input.projectRevisionAfter,
        `${label}.projectRevisionAfter`,
      ),
      ...(input.resolutionTransactionId === undefined
        ? {}
        : {
            resolutionTransactionId: nonEmptyText(
              input.resolutionTransactionId,
              `${label}.resolutionTransactionId`,
            ),
          }),
      ...(input.scenarioId === undefined
        ? {}
        : { scenarioId: nonEmptyText(input.scenarioId, `${label}.scenarioId`) }),
    };
    if (result.conflict.pendingTransactionId !== result.pendingChange.localTransactionId)
      throw new Error(`${label} conflict does not identify its retained pending change`);
    const advancesRevision = result.projectRevisionAfter === result.projectRevisionBefore + 1;
    if (result.strategy === "choose-remote") {
      if (
        result.projectRevisionAfter !== result.projectRevisionBefore ||
        result.resolutionTransactionId !== undefined ||
        result.scenarioId !== undefined
      )
        throw new Error(`${label} choose-remote resolution has an invalid audit shape`);
    } else if (!advancesRevision || result.resolutionTransactionId === undefined) {
      throw new Error(`${label} state-changing resolution has an invalid audit shape`);
    } else if (
      (result.strategy === "preserve-both-as-scenario") !==
      (result.scenarioId !== undefined)
    ) {
      throw new Error(`${label} scenario resolution has an invalid audit shape`);
    }
    return result;
  }
  if (input.type === "conflict.resolution-reversed") {
    exactKeys(
      input,
      [
        "type",
        "reversalId",
        "resolutionId",
        "actorId",
        "occurredAt",
        "projectRevisionBefore",
        "projectRevisionAfter",
        "reversalTransactionId",
      ],
      label,
    );
    const result = {
      type: "conflict.resolution-reversed",
      reversalId: nonEmptyText(input.reversalId, `${label}.reversalId`),
      resolutionId: nonEmptyText(input.resolutionId, `${label}.resolutionId`),
      actorId: nonEmptyText(input.actorId, `${label}.actorId`),
      occurredAt: isoDate(input.occurredAt, `${label}.occurredAt`),
      projectRevisionBefore: safeRevision(
        input.projectRevisionBefore,
        `${label}.projectRevisionBefore`,
      ),
      projectRevisionAfter: safeRevision(
        input.projectRevisionAfter,
        `${label}.projectRevisionAfter`,
      ),
      ...(input.reversalTransactionId === undefined
        ? {}
        : {
            reversalTransactionId: nonEmptyText(
              input.reversalTransactionId,
              `${label}.reversalTransactionId`,
            ),
          }),
    } satisfies ConflictResolutionReversalRecord;
    if (
      result.projectRevisionAfter !==
      result.projectRevisionBefore + (result.reversalTransactionId ? 1 : 0)
    )
      throw new Error(`${label} reversal has an invalid audit shape`);
    return result;
  }
  throw new TypeError(`${label}.type is unsupported`);
}

function chainedEntry(
  entry: ConflictResolutionJournalEntry,
  sequence: number,
  previousChecksum: string,
): ChainedJournalEntry {
  return {
    sequence,
    previousChecksum,
    checksum: checksum({ sequence, previousChecksum, entry }),
    entry,
  };
}

function chainEntries(
  entries: readonly ConflictResolutionJournalEntry[],
  startSequence = 0,
  previousChecksum = JOURNAL_GENESIS,
): ChainedJournalEntry[] {
  const result: ChainedJournalEntry[] = [];
  let head = previousChecksum;
  entries.forEach((entry, index) => {
    const chained = chainedEntry(entry, startSequence + index, head);
    result.push(chained);
    head = chained.checksum;
  });
  return result;
}

function validateChain(
  entries: readonly ChainedJournalEntry[],
  startSequence: number,
  previousChecksum: string,
): string {
  let head = previousChecksum;
  entries.forEach((entry, index) => {
    if (entry.sequence !== startSequence + index || entry.previousChecksum !== head)
      throw new Error("Durable outbox journal hash chain is not contiguous");
    if (
      entry.checksum !==
      checksum({
        sequence: entry.sequence,
        previousChecksum: entry.previousChecksum,
        entry: entry.entry,
      })
    )
      throw new Error("Durable outbox journal hash chain checksum mismatch");
    head = entry.checksum;
  });
  return head;
}

function validateJournalSemantics(journal: readonly ConflictResolutionJournalEntry[]): void {
  const resolutionIds = new Set<string>();
  const reversalIds = new Set<string>();
  const reversedResolutionIds = new Set<string>();
  for (const entry of journal) {
    if (entry.type === "conflict.resolved") {
      if (resolutionIds.has(entry.resolutionId))
        throw new Error(`Duplicate conflict resolution '${entry.resolutionId}'`);
      resolutionIds.add(entry.resolutionId);
      continue;
    }
    if (reversalIds.has(entry.reversalId))
      throw new Error(`Duplicate conflict resolution reversal '${entry.reversalId}'`);
    if (!resolutionIds.has(entry.resolutionId))
      throw new Error(`Conflict resolution reversal references missing '${entry.resolutionId}'`);
    if (reversedResolutionIds.has(entry.resolutionId))
      throw new Error(`Conflict resolution '${entry.resolutionId}' is reversed more than once`);
    reversalIds.add(entry.reversalId);
    reversedResolutionIds.add(entry.resolutionId);
  }
}

function decodeChainedEntry(value: unknown, index: number): ChainedJournalEntry {
  const input = record(value, `journalChain[${index}]`);
  exactKeys(input, ["sequence", "previousChecksum", "checksum", "entry"], `journalChain[${index}]`);
  return {
    sequence: safeRevision(input.sequence, `journalChain[${index}].sequence`),
    previousChecksum: nonEmptyText(
      input.previousChecksum,
      `journalChain[${index}].previousChecksum`,
    ),
    checksum: nonEmptyText(input.checksum, `journalChain[${index}].checksum`),
    entry: decodeJournalEntry(input.entry, index),
  };
}

function decodeArchiveReference(value: unknown, index: number): JournalArchiveReference {
  const input = record(value, `archives[${index}]`);
  exactKeys(
    input,
    [
      "key",
      "firstSequence",
      "lastSequence",
      "previousChecksum",
      "headChecksum",
      "entryCount",
      "archiveChecksum",
    ],
    `archives[${index}]`,
  );
  const result = {
    key: nonEmptyText(input.key, `archives[${index}].key`),
    firstSequence: safeRevision(input.firstSequence, `archives[${index}].firstSequence`),
    lastSequence: safeRevision(input.lastSequence, `archives[${index}].lastSequence`),
    previousChecksum: nonEmptyText(input.previousChecksum, `archives[${index}].previousChecksum`),
    headChecksum: nonEmptyText(input.headChecksum, `archives[${index}].headChecksum`),
    entryCount: safeRevision(input.entryCount, `archives[${index}].entryCount`),
    archiveChecksum: nonEmptyText(input.archiveChecksum, `archives[${index}].archiveChecksum`),
  };
  if (result.entryCount < 1 || result.lastSequence !== result.firstSequence + result.entryCount - 1)
    throw new Error(`archives[${index}] has an invalid sequence range`);
  return result;
}

function decodeTransition(
  value: unknown,
  pending: readonly PendingChange[],
): ConflictResolutionTransitionIntent {
  const input = record(value, "outbox.transition");
  const kind = input.kind;
  exactKeys(
    input,
    kind === "resolve"
      ? [
          "kind",
          "transitionId",
          "resolutionId",
          "outboxGenerationBefore",
          "projectRevisionBefore",
          "projectRevisionAfter",
          "pendingChecksumBefore",
          "request",
          "record",
        ]
      : [
          "kind",
          "transitionId",
          "resolutionId",
          "outboxGenerationBefore",
          "projectRevisionBefore",
          "projectRevisionAfter",
          "pendingChecksumBefore",
          "resolution",
          "request",
          "record",
        ],
    "outbox.transition",
  );
  if (kind !== "resolve" && kind !== "reverse")
    throw new TypeError("outbox.transition.kind is invalid");
  const common = {
    transitionId: nonEmptyText(input.transitionId, "outbox.transition.transitionId"),
    resolutionId: nonEmptyText(input.resolutionId, "outbox.transition.resolutionId"),
    outboxGenerationBefore: safeRevision(
      input.outboxGenerationBefore,
      "outbox.transition.outboxGenerationBefore",
    ),
    projectRevisionBefore: safeRevision(
      input.projectRevisionBefore,
      "outbox.transition.projectRevisionBefore",
    ),
    projectRevisionAfter: safeRevision(
      input.projectRevisionAfter,
      "outbox.transition.projectRevisionAfter",
    ),
    pendingChecksumBefore: nonEmptyText(
      input.pendingChecksumBefore,
      "outbox.transition.pendingChecksumBefore",
    ),
  };
  if (common.pendingChecksumBefore !== checksum(pending))
    throw new Error("Transition does not bind the current pending outbox");
  if (kind === "resolve") {
    const resolvedRecord = decodeJournalEntry(input.record, 0);
    if (resolvedRecord.type !== "conflict.resolved")
      throw new TypeError("Resolution transition record is invalid");
    const request = record(input.request, "outbox.transition.request");
    if (
      request.resolutionId !== common.resolutionId ||
      resolvedRecord.resolutionId !== common.resolutionId ||
      request.strategy !== resolvedRecord.strategy ||
      (request.actorType !== "human" && request.actorType !== "agent")
    )
      throw new TypeError("Resolution transition request does not match its audit record");
    return {
      kind,
      ...common,
      request: cloneJson(request) as ConflictResolutionTransitionIntent & never,
      record: resolvedRecord,
    } as ConflictResolutionTransitionIntent;
  }
  const resolution = decodeJournalEntry(input.resolution, 0);
  const reversal = decodeJournalEntry(input.record, 0);
  const request = record(input.request, "outbox.transition.request");
  if (resolution.type !== "conflict.resolved" || reversal.type !== "conflict.resolution-reversed")
    throw new TypeError("Reversal transition records are invalid");
  if (
    request.reversalId !== reversal.reversalId ||
    reversal.resolutionId !== resolution.resolutionId ||
    common.resolutionId !== resolution.resolutionId
  )
    throw new TypeError("Reversal transition request does not match its audit record");
  return {
    kind,
    ...common,
    resolution,
    request: cloneJson(request) as ConflictResolutionTransitionIntent & never,
    record: reversal,
  } as ConflictResolutionTransitionIntent;
}

function decodeEnvelope(serialized: string, projectId: string): DecodedOutboxEnvelope {
  if (new TextEncoder().encode(serialized).byteLength > MAX_OUTBOX_BYTES)
    throw new Error("Durable outbox exceeds 10 MiB");
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch (error) {
    throw new Error("Durable outbox is not valid JSON", { cause: error });
  }
  scan(value);
  const input = record(value, "outbox");
  const version = input.version;
  exactKeys(
    input,
    version === LEGACY_OUTBOX_VERSION
      ? ["format", "version", "projectId", "generation", "pendingChecksum", "pending"]
      : version === CHAINED_OUTBOX_VERSION
        ? [
            "format",
            "version",
            "projectId",
            "generation",
            "pendingChecksum",
            "pending",
            "journalChecksum",
            "journal",
          ]
        : [
            "format",
            "version",
            "projectId",
            "generation",
            "pendingChecksum",
            "pending",
            "journalHead",
            "archives",
            "journal",
            "transition",
            "transitionChecksum",
          ],
    "outbox",
  );
  if (
    input.format !== OUTBOX_FORMAT ||
    (version !== LEGACY_OUTBOX_VERSION &&
      version !== CHAINED_OUTBOX_VERSION &&
      version !== OUTBOX_VERSION)
  )
    throw new Error("Unsupported durable outbox format or version");
  if (input.projectId !== projectId) throw new Error("Durable outbox project scope mismatch");
  if (!Array.isArray(input.pending) || input.pending.length > MAX_PENDING_CHANGES)
    throw new Error("Durable outbox pending count exceeds its limit");
  const pending = input.pending.map(decodePending);
  const localIds = new Set(pending.map(({ localTransactionId }) => localTransactionId));
  if (localIds.size !== pending.length)
    throw new Error("Durable outbox contains duplicate local transaction IDs");
  const pendingChecksum = nonEmptyText(input.pendingChecksum, "outbox.pendingChecksum");
  if (checksum(pending) !== pendingChecksum) throw new Error("Durable outbox checksum mismatch");
  const legacyJournal =
    version === OUTBOX_VERSION
      ? undefined
      : version === LEGACY_OUTBOX_VERSION
        ? []
        : Array.isArray(input.journal)
          ? input.journal.map(decodeJournalEntry)
          : (() => {
              throw new Error("Durable outbox journal is invalid");
            })();
  if (
    version === CHAINED_OUTBOX_VERSION &&
    checksum(legacyJournal) !== nonEmptyText(input.journalChecksum, "outbox.journalChecksum")
  )
    throw new Error("Durable outbox journal checksum mismatch");
  const activeJournal =
    version === OUTBOX_VERSION
      ? Array.isArray(input.journal) && input.journal.length <= MAX_ACTIVE_JOURNAL_ENTRIES
        ? input.journal.map(decodeChainedEntry)
        : (() => {
            throw new Error("Durable outbox active journal exceeds its limit");
          })()
      : chainEntries(legacyJournal ?? []);
  const archives =
    version === OUTBOX_VERSION
      ? Array.isArray(input.archives)
        ? input.archives.map(decodeArchiveReference)
        : (() => {
            throw new TypeError("outbox.archives must be an array");
          })()
      : [];
  const previousHead = archives.at(-1)?.headChecksum ?? JOURNAL_GENESIS;
  const startSequence = archives.at(-1) ? (archives.at(-1)?.lastSequence ?? -1) + 1 : 0;
  const activeHead = validateChain(activeJournal, startSequence, previousHead);
  const journalHead =
    version === OUTBOX_VERSION ? nonEmptyText(input.journalHead, "outbox.journalHead") : activeHead;
  if (journalHead !== activeHead) throw new Error("Durable outbox journal head mismatch");
  const generation = safeRevision(input.generation, "outbox.generation");
  const transition =
    input.transition === undefined ? undefined : decodeTransition(input.transition, pending);
  if (
    transition !== undefined &&
    checksum(transition) !== nonEmptyText(input.transitionChecksum, "outbox.transitionChecksum")
  )
    throw new Error("Durable outbox transition checksum mismatch");
  if (transition === undefined && input.transitionChecksum !== undefined)
    throw new Error("Durable outbox has a transition checksum without an intent");
  if (transition && transition.outboxGenerationBefore + 1 !== generation)
    throw new Error("Transition does not bind the current outbox generation");
  return {
    format: OUTBOX_FORMAT,
    version: OUTBOX_VERSION,
    projectId,
    generation,
    pendingChecksum,
    pending,
    journalHead,
    archives,
    journal: activeJournal,
    ...(transition === undefined ? {} : { transition }),
    ...(transition === undefined ? {} : { transitionChecksum: checksum(transition) }),
    ...(legacyJournal === undefined ? {} : { legacyJournal }),
  };
}

function pendingAfterTransition(
  pending: readonly PendingChange[],
  transition: ConflictResolutionTransitionIntent,
): PendingChange[] {
  if (transition.kind === "resolve")
    return pending.filter(
      ({ localTransactionId }) =>
        localTransactionId !== transition.record.pendingChange.localTransactionId,
    );
  const { preparedPush: _preparedPush, ...retained } = transition.resolution.pendingChange;
  return [...pending, { ...retained, cloudBaseRevision: transition.projectRevisionAfter }];
}

function encodeEnvelope(
  projectId: string,
  generation: number,
  pendingInput: readonly PendingChange[],
  archives: readonly JournalArchiveReference[],
  journal: readonly ChainedJournalEntry[],
  journalHead: string,
  transition?: ConflictResolutionTransitionIntent,
): string {
  if (!projectId.trim()) throw new TypeError("projectId must be a non-empty string");
  if (pendingInput.length > MAX_PENDING_CHANGES)
    throw new Error("Durable outbox pending count exceeds its limit");
  const pending = pendingInput.map((change, index) => decodePending(change, index));
  if (new Set(pending.map(({ localTransactionId }) => localTransactionId)).size !== pending.length)
    throw new Error("Durable outbox contains duplicate local transaction IDs");
  if (journal.length > MAX_ACTIVE_JOURNAL_ENTRIES)
    throw new Error("Durable outbox active journal exceeds its limit");
  const envelope: OutboxEnvelope = {
    format: OUTBOX_FORMAT,
    version: OUTBOX_VERSION,
    projectId,
    generation,
    pendingChecksum: checksum(pending),
    pending,
    journalHead,
    archives: [...archives],
    journal: [...journal],
    ...(transition === undefined ? {} : { transition }),
    ...(transition === undefined ? {} : { transitionChecksum: checksum(transition) }),
  };
  const serialized = canonicalStringify(envelope);
  if (new TextEncoder().encode(serialized).byteLength > MAX_OUTBOX_BYTES)
    throw new Error("Durable outbox exceeds 10 MiB");
  return serialized;
}

export class JsonDurableOutboxStore implements DurableConflictOutboxStore {
  readonly #backend: AtomicOutboxBackend;
  readonly #namespace: string;
  readonly #journalRolloverEntries: number;

  constructor(
    backend: AtomicOutboxBackend,
    namespace = "rfstudio:collaboration-outbox:v1",
    options: { journalRolloverEntries?: number } = {},
  ) {
    this.#backend = backend;
    this.#namespace = nonEmptyText(namespace, "namespace");
    this.#journalRolloverEntries = options.journalRolloverEntries ?? 500;
    if (
      !Number.isSafeInteger(this.#journalRolloverEntries) ||
      this.#journalRolloverEntries < 1 ||
      this.#journalRolloverEntries > MAX_ACTIVE_JOURNAL_ENTRIES
    )
      throw new RangeError("journalRolloverEntries is invalid");
  }

  async #loadComplete(
    projectId: string,
    serialized?: string | null,
  ): Promise<{ envelope: DecodedOutboxEnvelope; journal: ConflictResolutionJournalEntry[] }> {
    const source =
      serialized === undefined ? await this.#backend.read(this.#key(projectId)) : serialized;
    if (source === null) {
      return {
        envelope: {
          format: OUTBOX_FORMAT,
          version: OUTBOX_VERSION,
          projectId,
          generation: 0,
          pendingChecksum: checksum([]),
          pending: [],
          journalHead: JOURNAL_GENESIS,
          archives: [],
          journal: [],
        },
        journal: [],
      };
    }
    const envelope = decodeEnvelope(source, projectId);
    const chained: ChainedJournalEntry[] = [];
    let expectedSequence = 0;
    let head = JOURNAL_GENESIS;
    for (const [index, reference] of envelope.archives.entries()) {
      if (reference.firstSequence !== expectedSequence || reference.previousChecksum !== head)
        throw new Error(`Journal archive ${index} breaks the hash chain`);
      const archived = await this.#backend.read(reference.key);
      if (archived === null) throw new Error(`Journal archive '${reference.key}' is missing`);
      if (checksum(archived) !== reference.archiveChecksum)
        throw new Error(`Journal archive '${reference.key}' checksum mismatch`);
      const parsed = record(JSON.parse(archived) as unknown, `archive[${index}]`);
      if (
        parsed.format !== "rfstudio.collaboration-journal-archive" ||
        parsed.version !== 1 ||
        parsed.projectId !== projectId ||
        !Array.isArray(parsed.entries)
      )
        throw new Error(`Journal archive '${reference.key}' envelope is invalid`);
      const storedReference = decodeArchiveReference(parsed.reference, index);
      if (
        storedReference.key !== reference.key ||
        storedReference.firstSequence !== reference.firstSequence ||
        storedReference.lastSequence !== reference.lastSequence ||
        storedReference.previousChecksum !== reference.previousChecksum ||
        storedReference.headChecksum !== reference.headChecksum ||
        storedReference.entryCount !== reference.entryCount ||
        storedReference.archiveChecksum !== "external"
      )
        throw new Error(`Journal archive '${reference.key}' reference mismatch`);
      const entries = parsed.entries.map(decodeChainedEntry);
      head = validateChain(entries, expectedSequence, head);
      if (entries.length !== reference.entryCount || head !== reference.headChecksum)
        throw new Error(`Journal archive '${reference.key}' metadata mismatch`);
      chained.push(...entries);
      expectedSequence += entries.length;
    }
    head = validateChain(envelope.journal, expectedSequence, head);
    if (head !== envelope.journalHead) throw new Error("Durable outbox journal head mismatch");
    chained.push(...envelope.journal);
    const journal = chained.map(({ entry }) => entry);
    validateJournalSemantics(journal);
    return { envelope, journal };
  }

  #snapshot(
    envelope: DecodedOutboxEnvelope,
    journal: readonly ConflictResolutionJournalEntry[],
  ): DurableOutboxSnapshot {
    return {
      generation: envelope.generation,
      pending: envelope.pending,
      journal,
      journalHead: envelope.journalHead,
      ...(envelope.transition === undefined ? {} : { transition: envelope.transition }),
    };
  }

  #key(projectId: string): string {
    return `${this.#namespace}:${encodeURIComponent(nonEmptyText(projectId, "projectId"))}`;
  }

  async load(projectId: string): Promise<DurableOutboxSnapshot> {
    const loaded = await this.#loadComplete(projectId);
    return this.#snapshot(loaded.envelope, loaded.journal);
  }

  async replace(
    projectId: string,
    expectedGeneration: number,
    pending: readonly PendingChange[],
  ): Promise<DurableOutboxSnapshot> {
    safeRevision(expectedGeneration, "expectedGeneration");
    const key = this.#key(projectId);
    const current = await this.#backend.read(key);
    const loaded = await this.#loadComplete(projectId, current);
    const currentEnvelope = loaded.envelope;
    const actualGeneration = currentEnvelope.generation;
    if (actualGeneration !== expectedGeneration) throw new OutboxConcurrencyError();
    if (currentEnvelope.transition) throw new Error("An outbox transition must be recovered first");
    const nextGeneration = expectedGeneration + 1;
    const replacement = encodeEnvelope(
      projectId,
      nextGeneration,
      pending,
      currentEnvelope.archives,
      currentEnvelope.journal,
      currentEnvelope.journalHead,
    );
    if (!(await this.#backend.compareAndSwap(key, current, replacement)))
      throw new OutboxConcurrencyError();
    const complete = await this.#loadComplete(projectId, replacement);
    return this.#snapshot(complete.envelope, complete.journal);
  }

  async #archive(
    projectId: string,
    activeKey: string,
    entries: readonly ChainedJournalEntry[],
  ): Promise<JournalArchiveReference> {
    const first = entries[0];
    const last = entries.at(-1);
    if (!first || !last) throw new Error("Cannot archive an empty journal segment");
    const archiveKey = `${activeKey}:journal:${first.sequence}-${last.sequence}:${last.checksum}`;
    const referenceWithoutChecksum = {
      key: archiveKey,
      firstSequence: first.sequence,
      lastSequence: last.sequence,
      previousChecksum: first.previousChecksum,
      headChecksum: last.checksum,
      entryCount: entries.length,
    };
    const reference = { ...referenceWithoutChecksum, archiveChecksum: "external" };
    const stored = canonicalStringify({
      format: "rfstudio.collaboration-journal-archive",
      version: 1,
      projectId,
      reference,
      entries: [...entries],
    } satisfies JournalArchiveEnvelope);
    reference.archiveChecksum = checksum(stored);
    if (!(await this.#backend.compareAndSwap(archiveKey, null, stored))) {
      const existing = await this.#backend.read(archiveKey);
      if (existing !== stored) throw new OutboxConcurrencyError("Journal archive key collision");
    }
    return reference;
  }

  async #appendToEnvelope(
    projectId: string,
    key: string,
    envelope: DecodedOutboxEnvelope,
    entry: ConflictResolutionJournalEntry,
    pending: readonly PendingChange[],
  ): Promise<Pick<DecodedOutboxEnvelope, "archives" | "journal" | "journalHead">> {
    const decoded = decodeJournalEntry(entry, 0);
    const next = chainedEntry(
      decoded,
      (envelope.archives.at(-1)?.lastSequence ?? -1) + envelope.journal.length + 1,
      envelope.journalHead,
    );
    const active = [...envelope.journal, next];
    if (active.length < this.#journalRolloverEntries) {
      try {
        const candidate = encodeEnvelope(
          projectId,
          envelope.generation + 1,
          pending,
          envelope.archives,
          active,
          next.checksum,
        );
        if (new TextEncoder().encode(candidate).byteLength < JOURNAL_ROLLOVER_BYTES)
          return { archives: envelope.archives, journal: active, journalHead: next.checksum };
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("exceeds 10 MiB")) throw error;
      }
    }
    const archive = await this.#archive(projectId, key, active);
    return {
      archives: [...envelope.archives, archive],
      journal: [],
      journalHead: next.checksum,
    };
  }

  async appendJournalEntry(
    projectId: string,
    expectedGeneration: number,
    pending: readonly PendingChange[],
    expectedJournalHead: string,
    entry: ConflictResolutionJournalEntry,
  ): Promise<DurableOutboxSnapshot> {
    safeRevision(expectedGeneration, "expectedGeneration");
    const key = this.#key(projectId);
    const current = await this.#backend.read(key);
    const loaded = await this.#loadComplete(projectId, current);
    if (loaded.envelope.generation !== expectedGeneration) throw new OutboxConcurrencyError();
    if (loaded.envelope.transition) throw new Error("An outbox transition must be recovered first");
    if (loaded.envelope.journalHead !== expectedJournalHead)
      throw new Error(
        "Journal append rejected because the supplied history is not the exact prefix",
      );
    validateJournalSemantics([...loaded.journal, entry]);
    const appended = await this.#appendToEnvelope(projectId, key, loaded.envelope, entry, pending);
    const replacement = encodeEnvelope(
      projectId,
      expectedGeneration + 1,
      pending,
      appended.archives,
      appended.journal,
      appended.journalHead,
    );
    if (!(await this.#backend.compareAndSwap(key, current, replacement)))
      throw new OutboxConcurrencyError();
    const complete = await this.#loadComplete(projectId, replacement);
    return this.#snapshot(complete.envelope, complete.journal);
  }

  async beginTransition(
    projectId: string,
    expectedGeneration: number,
    expectedJournalHead: string,
    transition: ConflictResolutionTransitionIntent,
  ): Promise<DurableOutboxSnapshot> {
    safeRevision(expectedGeneration, "expectedGeneration");
    const key = this.#key(projectId);
    const current = await this.#backend.read(key);
    const loaded = await this.#loadComplete(projectId, current);
    if (loaded.envelope.generation !== expectedGeneration) throw new OutboxConcurrencyError();
    if (loaded.envelope.transition) throw new Error("An outbox transition is already active");
    if (loaded.envelope.journalHead !== expectedJournalHead)
      throw new Error("Transition rejected because the supplied journal is not the exact prefix");
    if (
      transition.outboxGenerationBefore !== expectedGeneration ||
      transition.pendingChecksumBefore !== checksum(loaded.envelope.pending)
    )
      throw new Error("Transition does not bind the current outbox generation and pending set");
    const validatedTransition = decodeTransition(transition, loaded.envelope.pending);
    if (validatedTransition.kind === "resolve") {
      const matches = loaded.envelope.pending.filter(
        ({ localTransactionId }) =>
          localTransactionId === validatedTransition.record.pendingChange.localTransactionId,
      );
      if (
        matches.length !== 1 ||
        checksum(matches[0]) !== checksum(validatedTransition.record.pendingChange)
      )
        throw new Error("Resolution transition does not bind exactly one retained pending change");
    } else {
      const resolutionExists = loaded.journal.some(
        (entry) =>
          entry.type === "conflict.resolved" &&
          entry.resolutionId === validatedTransition.resolutionId,
      );
      if (!resolutionExists) throw new Error("Reversal transition has an invalid pending result");
    }
    const replacement = encodeEnvelope(
      projectId,
      expectedGeneration + 1,
      loaded.envelope.pending,
      loaded.envelope.archives,
      loaded.envelope.journal,
      loaded.envelope.journalHead,
      validatedTransition,
    );
    if (!(await this.#backend.compareAndSwap(key, current, replacement)))
      throw new OutboxConcurrencyError();
    const complete = await this.#loadComplete(projectId, replacement);
    return this.#snapshot(complete.envelope, complete.journal);
  }

  async completeTransition(
    projectId: string,
    expectedGeneration: number,
    transitionId: string,
  ): Promise<DurableOutboxSnapshot> {
    const key = this.#key(projectId);
    const current = await this.#backend.read(key);
    const loaded = await this.#loadComplete(projectId, current);
    if (loaded.envelope.generation !== expectedGeneration) throw new OutboxConcurrencyError();
    const transition = loaded.envelope.transition;
    if (!transition || transition.transitionId !== transitionId)
      throw new Error(`Transition '${transitionId}' is not the active write-ahead record`);
    const pendingAfter = pendingAfterTransition(loaded.envelope.pending, transition);
    validateJournalSemantics([...loaded.journal, transition.record]);
    const appended = await this.#appendToEnvelope(
      projectId,
      key,
      loaded.envelope,
      transition.record,
      pendingAfter,
    );
    const replacement = encodeEnvelope(
      projectId,
      expectedGeneration + 1,
      pendingAfter,
      appended.archives,
      appended.journal,
      appended.journalHead,
    );
    if (!(await this.#backend.compareAndSwap(key, current, replacement)))
      throw new OutboxConcurrencyError();
    const complete = await this.#loadComplete(projectId, replacement);
    return this.#snapshot(complete.envelope, complete.journal);
  }
}

export async function enqueuePendingChange(
  store: DurableOutboxStore,
  projectId: string,
  change: PendingChange,
  maxAttempts = 5,
): Promise<DurableOutboxSnapshot> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const snapshot = await store.load(projectId);
    if (
      snapshot.pending.some(
        ({ localTransactionId }) => localTransactionId === change.localTransactionId,
      )
    )
      throw new Error(`Pending transaction '${change.localTransactionId}' already exists`);
    try {
      return await store.replace(projectId, snapshot.generation, [...snapshot.pending, change]);
    } catch (error) {
      if (!(error instanceof OutboxConcurrencyError) || attempt === maxAttempts - 1) throw error;
    }
  }
  throw new OutboxConcurrencyError();
}
