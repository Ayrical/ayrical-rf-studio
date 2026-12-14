import {
  appendRecordedTransaction,
  applyRecordedEvent,
  checksum,
  cloneJson,
  commitTransaction,
  createNamedRevision,
  currentSnapshot,
  currentState,
  namedRevisionNameKey,
  normalizeProjectState,
  type ProjectCommand,
  type ProjectEvent,
  rechainRecordedTransaction,
} from "@ayrical-rf/project-core";
import type {
  PendingChange,
  RebasedChange,
  ReconciliationResult,
  RemoteCommit,
  RemoteTransaction,
  SyncConflict,
} from "./types.js";

function eventObjectKey(event: ProjectEvent): string {
  if (event.type === "revision.named")
    return `named-revision:${namedRevisionNameKey(event.revision.name)}`;
  if (event.type === "project.updated") return "project";
  const entity = event.type === "entity.upserted" ? event.after : event.before;
  return `${event.entityType}:${entity.id}`;
}

function commandObjectKey(command: ProjectCommand): string {
  if (command.type === "update-project") return "project";
  return `${command.entityType}:${command.type === "put-entity" ? command.entity.id : command.entityId}`;
}

/**
 * Overlap keys for one pending change, in the same key space as `eventObjectKey`.
 *
 * A pending marker must contribute `named-revision:<normalized name>` so it can collide with a
 * remote marker of the same name. Deriving keys only from `commands` left that impossible: the
 * remote side produced marker keys but the local side never could, so a duplicate name fell through
 * to the replay `catch` and surfaced as `replay-invalid` instead of a typed same-object conflict.
 */
function pendingObjectKeys(pending: PendingChange): string[] {
  if (pending.namedRevision)
    return [`named-revision:${namedRevisionNameKey(pending.namedRevision.name)}`];
  return [...new Set(pending.commands.map(commandObjectKey))].sort();
}

function cleanId(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9:._-]/gu, "-").slice(0, 60);
}

/** Small dependency-free SHA-256 for stable IDs in browser and native runtimes. */
function sha256(value: string): string {
  const source = new TextEncoder().encode(value);
  const bitLength = source.length * 8;
  const paddedLength = Math.ceil((source.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(source);
  padded[source.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const words = new Uint32Array(64);
  const rotate = (word: number, bits: number) => (word >>> bits) | (word << (32 - bits));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const before15 = words[index - 15] ?? 0;
      const before2 = words[index - 2] ?? 0;
      const sigma0 = rotate(before15, 7) ^ rotate(before15, 18) ^ (before15 >>> 3);
      const sigma1 = rotate(before2, 17) ^ rotate(before2, 19) ^ (before2 >>> 10);
      words[index] = ((words[index - 16] ?? 0) + sigma0 + (words[index - 7] ?? 0) + sigma1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const first = (h + sum1 + choice + (constants[index] ?? 0) + (words[index] ?? 0)) >>> 0;
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const second = (sum0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + first) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) >>> 0;
    }
    hash[0] = ((hash[0] ?? 0) + a) >>> 0;
    hash[1] = ((hash[1] ?? 0) + b) >>> 0;
    hash[2] = ((hash[2] ?? 0) + c) >>> 0;
    hash[3] = ((hash[3] ?? 0) + d) >>> 0;
    hash[4] = ((hash[4] ?? 0) + e) >>> 0;
    hash[5] = ((hash[5] ?? 0) + f) >>> 0;
    hash[6] = ((hash[6] ?? 0) + g) >>> 0;
    hash[7] = ((hash[7] ?? 0) + h) >>> 0;
  }
  return hash.map((part) => part.toString(16).padStart(8, "0")).join("");
}

export function defaultRebasedTransactionId(
  localId: string,
  baseRevision: number,
  durableClientId: string,
): string {
  if (!durableClientId.trim()) throw new TypeError("durableClientId must be non-empty");
  const digest = sha256(
    `${durableClientId.length}:${durableClientId}:${localId.length}:${localId}`,
  );
  return `${cleanId(localId)}:rebase:${baseRevision}:${digest}`;
}

/**
 * Stable across the authentication boundary: hosted storage replaces a human's client-local
 * actorId with the verified auth subject, while every client-authored/audited field stays exact.
 */
export function collaborationTransactionChecksum(transaction: RemoteTransaction): string {
  return checksum({
    id: transaction.id,
    commandChecksum: transaction.commandChecksum,
    actorType: transaction.actorType,
    occurredAt: transaction.occurredAt,
    ...(transaction.expectedRevision === undefined
      ? {}
      : { expectedRevision: transaction.expectedRevision }),
    ...(transaction.reason === undefined ? {} : { reason: transaction.reason }),
    ...(transaction.revertsTransactionId === undefined
      ? {}
      : { revertsTransactionId: transaction.revertsTransactionId }),
    baseRevision: transaction.baseRevision,
    committedRevision: transaction.committedRevision,
    events: transaction.events,
  });
}

export interface ReconcileOptions {
  transactionId?: (localTransactionId: string, baseRevision: number) => string;
  durableClientId?: string;
}

function stateChecksumAtRevision(
  ledger: ReconciliationResult["cloudLedger"],
  targetRevision: number,
): string {
  const genesis = ledger.snapshots.find(({ revision }) => revision === 0);
  if (!genesis) throw new Error("Cloud ledger is missing its revision-zero checkpoint");
  let state = cloneJson(genesis.state);
  if (targetRevision === 0) return checksum(normalizeProjectState(state));
  for (const transaction of ledger.transactions) {
    for (const event of transaction.events) state = applyRecordedEvent(state, event);
    if (transaction.committedRevision === targetRevision)
      return checksum(normalizeProjectState(state));
  }
  throw new Error(`Cloud ledger does not contain revision ${targetRevision}`);
}

export function reconcileOfflineChanges(
  initialCloudLedger: ReconciliationResult["cloudLedger"],
  remoteCommits: readonly RemoteCommit[],
  pendingChanges: readonly PendingChange[],
  options: ReconcileOptions = {},
): ReconciliationResult {
  let cloudLedger = initialCloudLedger;
  const pulledById = new Map(remoteCommits.map((commit) => [commit.transaction.id, commit]));
  for (const remote of remoteCommits) {
    if (
      remote.resultingState !== undefined &&
      remote.snapshotChecksum !== checksum(remote.resultingState)
    )
      throw new Error(
        `Remote transaction '${remote.transaction.id}' snapshot checksum does not match its state`,
      );
    cloudLedger = appendRecordedTransaction(
      cloudLedger,
      rechainRecordedTransaction(cloudLedger, remote.transaction),
      remote.resultingState,
    );
    if (remote.snapshotChecksum !== checksum(currentState(cloudLedger)))
      throw new Error(
        `Remote transaction '${remote.transaction.id}' snapshot checksum does not match replayed events`,
      );
  }

  let workingLedger = cloudLedger;
  const rebased: RebasedChange[] = [];
  const conflicts: SyncConflict[] = [];
  const acknowledgedPendingTransactionIds: string[] = [];
  const acknowledgedCloudTransactionIds = new Set<string>();
  for (const pending of pendingChanges) {
    const cloudRevision = currentSnapshot(cloudLedger).revision;
    if (
      !Number.isSafeInteger(pending.cloudBaseRevision) ||
      pending.cloudBaseRevision < 0 ||
      pending.cloudBaseRevision > cloudRevision
    )
      throw new Error(
        `Pending transaction '${pending.localTransactionId}' targets unavailable cloud revision ${pending.cloudBaseRevision}; current cloud revision is ${cloudRevision}`,
      );
    if (pending.preparedPush) {
      const existing = cloudLedger.transactions.find(
        (transaction) => transaction.id === pending.preparedPush?.transactionId,
      );
      if (existing) {
        if (
          existing.baseRevision !== pending.preparedPush.baseRevision ||
          collaborationTransactionChecksum(existing) !== pending.preparedPush.transactionChecksum
        )
          throw new Error(
            `Prepared transaction '${existing.id}' exists in cloud history with different content`,
          );
        const pulled = pulledById.get(existing.id);
        const existingSnapshotChecksum =
          pulled?.snapshotChecksum ??
          stateChecksumAtRevision(cloudLedger, existing.committedRevision);
        if (existingSnapshotChecksum !== pending.preparedPush.snapshotChecksum)
          throw new Error(
            `Prepared transaction '${existing.id}' exists with a different snapshot checksum`,
          );
        acknowledgedPendingTransactionIds.push(pending.localTransactionId);
        acknowledgedCloudTransactionIds.add(existing.id);
        continue;
      }
    }

    const interveningTransactions = cloudLedger.transactions.filter(
      (transaction) =>
        transaction.committedRevision > pending.cloudBaseRevision &&
        !acknowledgedCloudTransactionIds.has(transaction.id),
    );
    const remoteKeys = new Map<string, Set<string>>();
    for (const transaction of interveningTransactions) {
      for (const event of transaction.events) {
        const key = eventObjectKey(event);
        const ids = remoteKeys.get(key) ?? new Set<string>();
        ids.add(transaction.id);
        remoteKeys.set(key, ids);
      }
    }
    const keys = pendingObjectKeys(pending);
    const overlapping = keys.filter((key) => remoteKeys.has(key));
    if (overlapping.length > 0) {
      conflicts.push({
        pendingTransactionId: pending.localTransactionId,
        reason: "same-object-changed",
        objectKeys: overlapping,
        remoteTransactionIds: [
          ...new Set(overlapping.flatMap((key) => [...(remoteKeys.get(key) ?? [])])),
        ].sort(),
        message:
          "The same project object changed locally and remotely; explicit resolution is required.",
      });
      continue;
    }

    const baseRevision = currentSnapshot(workingLedger).revision;
    const transactionId =
      options.transactionId?.(pending.localTransactionId, baseRevision) ??
      defaultRebasedTransactionId(
        pending.localTransactionId,
        baseRevision,
        options.durableClientId ?? "unbound-client",
      );
    try {
      const commitMetadata = {
        ...pending.metadata,
        transactionId,
        expectedRevision: baseRevision,
      };
      // A marker is authored through the domain's marker API so it keeps its contextual identity
      // (state, history, and scenario-projection checksums) against the rebased head rather than
      // the stale offline head.
      const next = pending.namedRevision
        ? createNamedRevision(workingLedger, pending.namedRevision, commitMetadata)
        : commitTransaction(workingLedger, pending.commands, commitMetadata);
      const transaction = next.transactions.at(-1);
      if (!transaction) throw new Error("Rebased transaction was not recorded");
      const resultingState = currentState(next);
      rebased.push({
        originalTransactionId: pending.localTransactionId,
        transactionId,
        baseRevision,
        commands: pending.commands,
        transaction,
        resultingState,
        snapshotChecksum: checksum(resultingState),
      });
      workingLedger = next;
    } catch (error) {
      conflicts.push({
        pendingTransactionId: pending.localTransactionId,
        reason: "replay-invalid",
        objectKeys: keys,
        remoteTransactionIds: interveningTransactions.map(({ id }) => id),
        message: error instanceof Error ? error.message : "Pending change no longer validates",
      });
    }
  }

  return {
    cloudLedger,
    workingLedger,
    rebased,
    conflicts,
    acknowledgedPendingTransactionIds,
  };
}
