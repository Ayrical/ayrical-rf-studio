import {
  checksum,
  commitTransaction,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentState,
  listNamedRevisions,
  type ProjectCommand,
  type ProjectLedger,
  type Provenance,
  type Site,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  collaborationTransactionChecksum,
  defaultRebasedTransactionId,
  type PendingChange,
  type RemoteCommit,
  reconcileOfflineChanges,
} from "../src/index.js";

const NOW = "2026-07-14T21:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:1", recordedAt: NOW };

function emptyLedger(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:1",
      name: "Collaboration test",
      actorId: "user:1",
      createdAt: NOW,
    }),
  );
}

function site(id: string, name = id): Site {
  return {
    id,
    scenarioId: "baseline",
    name,
    location: { latitude: 40, longitude: -105 },
    tags: [],
    provenance,
  };
}

function remoteCommit(
  ledger: ProjectLedger,
  transactionId: string,
  commands: readonly ProjectCommand[],
): { ledger: ProjectLedger; commit: RemoteCommit } {
  const baseRevision = ledger.transactions.length;
  const next = commitTransaction(ledger, commands, {
    transactionId,
    actorId: "user:remote",
    actorType: "human",
    occurredAt: NOW,
    expectedRevision: baseRevision,
  });
  const transaction = next.transactions.at(-1);
  if (!transaction) throw new Error("expected transaction fixture");
  const resultingState = currentState(next);
  return {
    ledger: next,
    commit: { transaction, resultingState, snapshotChecksum: checksum(resultingState) },
  };
}

function pending(
  localTransactionId: string,
  cloudBaseRevision: number,
  commands: readonly ProjectCommand[],
): PendingChange {
  return {
    localTransactionId,
    cloudBaseRevision,
    commands,
    metadata: {
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Offline edit",
    },
  };
}

describe("offline collaboration reconciliation", () => {
  it("hash-binds rebased IDs to the complete local ID and durable client ID", () => {
    const sharedPrefix = `local:${"x".repeat(220)}`;
    const first = defaultRebasedTransactionId(`${sharedPrefix}:a`, 4, "client:a");
    const second = defaultRebasedTransactionId(`${sharedPrefix}:b`, 4, "client:a");
    const otherDevice = defaultRebasedTransactionId(`${sharedPrefix}:a`, 4, "client:b");
    expect(first).not.toBe(second);
    expect(first).not.toBe(otherDevice);
    expect(first.length).toBeLessThanOrEqual(180);
    expect(first).toMatch(/:[0-9a-f]{64}$/u);
    expect(defaultRebasedTransactionId("abc", 0, "client")).toBe(
      "abc:rebase:0:f4fc51a956d23a6c47c6c55df48727a00fb42c6368b00842662ec0ed21c0f2db",
    );
  });

  it("binds the caller's revision precondition into the collaboration checksum", () => {
    const remote = remoteCommit(emptyLedger(), "tx:checksum", [
      { type: "put-entity", entityType: "site", entity: site("site:checksum") },
    ]).commit.transaction;
    const { expectedRevision: _expectedRevision, ...withoutExpectedRevision } = remote;
    expect(collaborationTransactionChecksum(remote)).not.toBe(
      collaborationTransactionChecksum(withoutExpectedRevision),
    );
  });

  it("pulls verified remote history and rebases disjoint offline commands", () => {
    const base = emptyLedger();
    const remote = remoteCommit(base, "tx:remote", [
      { type: "put-entity", entityType: "site", entity: site("site:remote") },
    ]);
    const { resultingState: _resultingState, ...eventOnlyCommit } = remote.commit;
    const result = reconcileOfflineChanges(
      base,
      [eventOnlyCommit],
      [
        pending("tx:local", 0, [
          { type: "put-entity", entityType: "site", entity: site("site:local") },
        ]),
      ],
    );

    expect(currentState(result.cloudLedger).sites.map(({ id }) => id)).toEqual(["site:remote"]);
    expect(result.cloudLedger.transactions[0]?.expectedRevision).toBe(0);
    expect(currentState(result.workingLedger).sites.map(({ id }) => id)).toEqual([
      "site:local",
      "site:remote",
    ]);
    expect(result.rebased[0]).toMatchObject({
      originalTransactionId: "tx:local",
      baseRevision: 1,
    });
    expect(result.rebased[0]?.transactionId).toMatch(/^tx:local:rebase:1:[0-9a-f]{64}$/u);
    expect(result.conflicts).toEqual([]);
  });

  it("surfaces same-object edits rather than applying last-write-wins", () => {
    const base = emptyLedger();
    const remote = remoteCommit(base, "tx:remote", [
      { type: "put-entity", entityType: "site", entity: site("site:shared", "Remote") },
    ]);
    const result = reconcileOfflineChanges(
      base,
      [remote.commit],
      [
        pending("tx:local", 0, [
          { type: "put-entity", entityType: "site", entity: site("site:shared", "Local") },
        ]),
      ],
    );

    expect(result.rebased).toEqual([]);
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        pendingTransactionId: "tx:local",
        reason: "same-object-changed",
        objectKeys: ["site:site:shared"],
        remoteTransactionIds: ["tx:remote"],
      }),
    ]);
    expect(currentState(result.workingLedger).sites[0]?.name).toBe("Remote");
  });

  it("turns dependency failures after a remote delete into explicit conflicts", () => {
    const seeded = remoteCommit(emptyLedger(), "tx:seed", [
      { type: "put-entity", entityType: "site", entity: site("site:a") },
    ]).ledger;
    const deleted = remoteCommit(seeded, "tx:delete", [
      { type: "delete-entity", entityType: "site", entityId: "site:a" },
    ]);
    const result = reconcileOfflineChanges(
      seeded,
      [deleted.commit],
      [
        pending("tx:device", 1, [
          {
            type: "put-entity",
            entityType: "device",
            entity: {
              id: "device:a",
              scenarioId: "baseline",
              siteId: "site:a",
              name: "Offline radio",
              role: "radio",
              provenance,
            },
          },
        ]),
      ],
    );

    expect(result.rebased).toEqual([]);
    expect(result.conflicts[0]).toMatchObject({
      pendingTransactionId: "tx:device",
      reason: "replay-invalid",
      remoteTransactionIds: ["tx:delete"],
    });
  });

  it("rejects corrupt remote snapshots and mismatched outbox bases", () => {
    const base = emptyLedger();
    const remote = remoteCommit(base, "tx:remote", [
      { type: "put-entity", entityType: "site", entity: site("site:remote") },
    ]).commit;
    expect(() =>
      reconcileOfflineChanges(base, [{ ...remote, snapshotChecksum: "fnv1a64:bad" }], []),
    ).toThrow("checksum does not match");
    expect(() =>
      reconcileOfflineChanges(
        base,
        [],
        [
          pending("tx:wrong-base", 9, [
            { type: "put-entity", entityType: "site", entity: site("site:local") },
          ]),
        ],
      ),
    ).toThrow("current cloud revision is 0");
  });

  it("acknowledges an exact prepared push after a response-loss restart", () => {
    const base = emptyLedger();
    const remote = remoteCommit(base, "tx:local:rebase:0", [
      { type: "put-entity", entityType: "site", entity: site("site:local") },
    ]);
    const transaction = remote.commit.transaction;
    const serverAttributedTransaction = { ...transaction, actorId: "verified-auth-subject" };
    const result = reconcileOfflineChanges(
      base,
      [{ ...remote.commit, transaction: serverAttributedTransaction }],
      [
        {
          ...pending("tx:local", 0, [
            { type: "put-entity", entityType: "site", entity: site("site:local") },
          ]),
          preparedPush: {
            transactionId: transaction.id,
            baseRevision: transaction.baseRevision,
            transactionChecksum: collaborationTransactionChecksum(transaction),
            snapshotChecksum: remote.commit.snapshotChecksum,
          },
        },
      ],
    );

    expect(result.acknowledgedPendingTransactionIds).toEqual(["tx:local"]);
    expect(result.rebased).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it("verifies prepared snapshot identity even when the commit was already in the local cloud ledger", () => {
    const remote = remoteCommit(emptyLedger(), "tx:local:rebase:0", [
      { type: "put-entity", entityType: "site", entity: site("site:local") },
    ]);
    const transaction = remote.commit.transaction;
    const recoveredPending: PendingChange = {
      ...pending("tx:local", 0, [
        { type: "put-entity", entityType: "site", entity: site("site:local") },
      ]),
      preparedPush: {
        transactionId: transaction.id,
        baseRevision: transaction.baseRevision,
        transactionChecksum: collaborationTransactionChecksum(transaction),
        snapshotChecksum: "fnv1a64:tampered",
      },
    };
    expect(() => reconcileOfflineChanges(remote.ledger, [], [recoveredPending])).toThrow(
      "different snapshot checksum",
    );
  });

  it("rebases an offline named revision onto advanced remote history", () => {
    // Before this, an offline marker could not enter the outbox at all: PendingChange carried only
    // ProjectCommands and markers are events. Naming a revision offline silently did not sync.
    const remote = remoteCommit(emptyLedger(), "tx:remote", [
      { type: "put-entity", entityType: "site", entity: site("site:remote") },
    ]);
    const pendingMarker: PendingChange = {
      ...pending("tx:marker", 0, []),
      namedRevision: { name: "Accepted baseline" },
    };
    const result = reconcileOfflineChanges(emptyLedger(), [remote.commit], [pendingMarker]);
    expect(result.conflicts).toEqual([]);
    expect(result.rebased).toHaveLength(1);
    const events = result.rebased[0]?.transaction.events ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("revision.named");
    // The marker must pin the rebased head, not the stale offline base revision.
    expect(listNamedRevisions(result.workingLedger)[0]?.projectRevision).toBe(1);
  });

  it("reports a remotely taken marker name as a typed conflict, not a replay failure", () => {
    // A duplicate name is a human-meaningful collision that a person must resolve by renaming.
    // Surfacing it as `replay-invalid` would present a deterministic naming clash as ledger
    // corruption and hide which object actually collided.
    const commits: RemoteCommit[] = [];
    const marker = createNamedRevision(
      emptyLedger(),
      { name: "Accepted baseline" },
      {
        transactionId: "tx:remote:marker",
        actorId: "user:remote",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
      },
    );
    const transaction = marker.transactions.at(-1);
    if (!transaction) throw new Error("expected marker fixture");
    const resultingState = currentState(marker);
    commits.push({ transaction, resultingState, snapshotChecksum: checksum(resultingState) });

    const pendingMarker: PendingChange = {
      ...pending("tx:local:marker", 0, []),
      // NFKC- and case-equivalent to the remote name, so it renders identically to a human.
      namedRevision: { name: "accepted baseline" },
    };
    const result = reconcileOfflineChanges(emptyLedger(), commits, [pendingMarker]);
    expect(result.rebased).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({
      pendingTransactionId: "tx:local:marker",
      reason: "same-object-changed",
      objectKeys: ["named-revision:accepted baseline"],
      remoteTransactionIds: ["tx:remote:marker"],
    });
  });
});
