import {
  appendRecordedTransaction,
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  type ProjectCommand,
  type ProjectLedger,
  type Site,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  type AtomicOutboxBackend,
  type CollaborationRecoveryTransport,
  CollaborationTransportError,
  enqueuePendingChange,
  JsonDurableOutboxStore,
  type PendingChange,
  type RebasedChange,
  type RemoteCommit,
  recoverProjectLedger,
  synchronizeProject,
} from "../src/index.js";

const NOW = "2026-07-14T23:00:00.000Z";

function emptyLedger(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:1",
      name: "Sync orchestration",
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
    provenance: { method: "manual", actorId: "user:1", recordedAt: NOW },
  };
}

function pending(id: string, commands: readonly ProjectCommand[]): PendingChange {
  return {
    localTransactionId: id,
    cloudBaseRevision: 0,
    commands,
    metadata: {
      actorId: "user:1",
      actorType: "human",
      occurredAt: NOW,
      reason: "Offline edit",
    },
  };
}

class MemoryCasBackend implements AtomicOutboxBackend {
  readonly values = new Map<string, string>();
  readonly replacements: string[] = [];

  async read(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async compareAndSwap(
    key: string,
    expected: string | null,
    replacement: string,
  ): Promise<boolean> {
    if ((this.values.get(key) ?? null) !== expected) return false;
    this.values.set(key, replacement);
    this.replacements.push(replacement);
    return true;
  }
}

class LedgerTransport implements CollaborationRecoveryTransport {
  ledger = emptyLedger();
  readonly commits: RemoteCommit[] = [];
  pushCalls = 0;
  cursorCalls = 0;
  failAfterNextCommit = false;
  revisionConflictCommands: readonly ProjectCommand[] | undefined;
  readonly sequence: string[] = [];
  readonly pageSize: number;

  constructor(pageSize = 500) {
    this.pageSize = pageSize;
  }

  seed(transactionId: string, commands: readonly ProjectCommand[]): void {
    const baseRevision = currentSnapshot(this.ledger).revision;
    const next = commitTransaction(this.ledger, commands, {
      transactionId,
      actorId: "user:remote",
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: baseRevision,
    });
    const transaction = next.transactions.at(-1);
    if (!transaction) throw new Error("expected seeded transaction");
    const state = currentState(next);
    this.ledger = next;
    this.commits.push({ transaction, resultingState: state, snapshotChecksum: checksum(state) });
  }

  async pull(_projectId: string, afterRevision: number): Promise<RemoteCommit[]> {
    return this.commits
      .filter(({ transaction }) => transaction.committedRevision > afterRevision)
      .slice(0, this.pageSize);
  }

  async push(
    _projectId: string,
    change: RebasedChange,
  ): Promise<{
    committedRevision: number;
    wasDuplicate: boolean;
  }> {
    this.pushCalls += 1;
    this.sequence.push("push");
    if (this.revisionConflictCommands) {
      const commands = this.revisionConflictCommands;
      this.revisionConflictCommands = undefined;
      this.seed("remote:concurrent", commands);
      throw new CollaborationTransportError("revision changed", { code: "40001" });
    }
    const existing = this.commits.find(
      ({ transaction }) => transaction.id === change.transactionId,
    );
    if (existing)
      return { committedRevision: existing.transaction.committedRevision, wasDuplicate: true };
    this.ledger = appendRecordedTransaction(this.ledger, change.transaction, change.resultingState);
    this.commits.push({
      transaction: change.transaction,
      resultingState: change.resultingState,
      snapshotChecksum: change.snapshotChecksum,
    });
    if (this.failAfterNextCommit) {
      this.failAfterNextCommit = false;
      throw new Error("connection lost after server commit");
    }
    return { committedRevision: change.transaction.committedRevision, wasDuplicate: false };
  }

  async updateCursor(): Promise<void> {
    this.cursorCalls += 1;
    this.sequence.push("cursor");
  }

  async loadProjectHead() {
    const state = currentState(this.ledger);
    return {
      revision: currentSnapshot(this.ledger).revision,
      state,
      snapshotChecksum: checksum(state),
      stateSha256: "0".repeat(64),
    };
  }

  async loadCheckpoint() {
    const state = emptyLedger().snapshots[0]?.state;
    if (!state) throw new Error("expected genesis state");
    return {
      revision: 0,
      state,
      snapshotChecksum: checksum(state),
      stateSha256: "0".repeat(64),
      createdAt: NOW,
    };
  }
}

describe("collaboration sync orchestration", () => {
  it("durably prepares a push, commits it, then clears the outbox", async () => {
    const backend = new MemoryCasBackend();
    const outbox = new JsonDurableOutboxStore(backend);
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:1", [{ type: "put-entity", entityType: "site", entity: site("site:local") }]),
    );
    const transport = new LedgerTransport();

    const result = await synchronizeProject(
      transport,
      outbox,
      "cloud:1",
      "client:1",
      emptyLedger(),
      { acknowledgeDurableCommit: async () => undefined },
    );

    expect(result.pushed).toEqual([
      expect.objectContaining({ localTransactionId: "local:1", committedRevision: 1 }),
    ]);
    expect(result.remainingPending).toEqual([]);
    expect(result.cursorUpdated).toBe(true);
    expect(backend.replacements.some((value) => value.includes("preparedPush"))).toBe(true);
    expect(currentState(transport.ledger).sites).toHaveLength(1);
  });

  it("recovers idempotently when the response is lost after the server commits", async () => {
    const backend = new MemoryCasBackend();
    const firstProcessOutbox = new JsonDurableOutboxStore(backend);
    await enqueuePendingChange(
      firstProcessOutbox,
      "cloud:1",
      pending("local:lost-response", [
        { type: "put-entity", entityType: "site", entity: site("site:local") },
      ]),
    );
    const transport = new LedgerTransport();
    transport.failAfterNextCommit = true;

    await expect(
      synchronizeProject(transport, firstProcessOutbox, "cloud:1", "client:1", emptyLedger()),
    ).rejects.toThrow("connection lost");
    expect((await firstProcessOutbox.load("cloud:1")).pending[0]?.preparedPush).toBeDefined();

    const restartedOutbox = new JsonDurableOutboxStore(backend);
    const recovered = await synchronizeProject(
      transport,
      restartedOutbox,
      "cloud:1",
      "client:1",
      emptyLedger(),
    );
    expect(recovered.acknowledgedPendingTransactionIds).toEqual(["local:lost-response"]);
    expect(recovered.pushed).toEqual([]);
    expect(recovered.remainingPending).toEqual([]);
    expect(transport.pushCalls).toBe(1);
    expect(currentState(transport.ledger).sites).toHaveLength(1);
  });

  it("continues later queued edits after acknowledging an earlier lost response", async () => {
    const backend = new MemoryCasBackend();
    const outbox = new JsonDurableOutboxStore(backend);
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:first", [
        { type: "put-entity", entityType: "site", entity: site("site:first") },
      ]),
    );
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:second", [
        { type: "put-entity", entityType: "site", entity: site("site:second") },
      ]),
    );
    const transport = new LedgerTransport();
    transport.failAfterNextCommit = true;
    await expect(
      synchronizeProject(transport, outbox, "cloud:1", "client:1", emptyLedger()),
    ).rejects.toThrow("connection lost");

    const recovered = await synchronizeProject(
      transport,
      new JsonDurableOutboxStore(backend),
      "cloud:1",
      "client:1",
      emptyLedger(),
    );
    expect(recovered.acknowledgedPendingTransactionIds).toEqual(["local:first"]);
    expect(recovered.conflicts).toEqual([]);
    expect(recovered.pushed).toEqual([
      expect.objectContaining({ localTransactionId: "local:second", committedRevision: 2 }),
    ]);
    expect(currentState(recovered.cloudLedger).sites.map(({ id }) => id)).toEqual([
      "site:first",
      "site:second",
    ]);
  });

  it("retains explicit conflicts in the durable outbox", async () => {
    const backend = new MemoryCasBackend();
    const outbox = new JsonDurableOutboxStore(backend);
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:conflict", [
        { type: "put-entity", entityType: "site", entity: site("site:shared", "Local") },
      ]),
    );
    const transport = new LedgerTransport();
    transport.seed("remote:1", [
      { type: "put-entity", entityType: "site", entity: site("site:shared", "Remote") },
    ]);

    const result = await synchronizeProject(
      transport,
      outbox,
      "cloud:1",
      "client:1",
      emptyLedger(),
    );
    expect(result.conflicts).toEqual([
      expect.objectContaining({ pendingTransactionId: "local:conflict" }),
    ]);
    expect(result.remainingPending).toHaveLength(1);
    expect(transport.pushCalls).toBe(0);
  });

  it("rebases a disjoint offline edit after pulling a remote commit", async () => {
    const backend = new MemoryCasBackend();
    const outbox = new JsonDurableOutboxStore(backend);
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:rebase", [
        { type: "put-entity", entityType: "site", entity: site("site:local") },
      ]),
    );
    const transport = new LedgerTransport();
    transport.seed("remote:1", [
      { type: "put-entity", entityType: "site", entity: site("site:remote") },
    ]);

    const result = await synchronizeProject(
      transport,
      outbox,
      "cloud:1",
      "client:1",
      emptyLedger(),
    );
    expect(result.conflicts).toEqual([]);
    expect(result.pushed[0]).toMatchObject({
      localTransactionId: "local:rebase",
      committedRevision: 2,
    });
    expect(result.pushed[0]?.transactionId).toMatch(/^local:rebase:rebase:1:[0-9a-f]{64}$/u);
    expect(currentState(result.cloudLedger).sites.map(({ id }) => id)).toEqual([
      "site:local",
      "site:remote",
    ]);
  });

  it("rebuilds a ledger from genesis across paginated events and verifies current head", async () => {
    const transport = new LedgerTransport(1);
    transport.seed("remote:1", [
      { type: "put-entity", entityType: "site", entity: site("site:1") },
    ]);
    transport.seed("remote:2", [
      { type: "put-entity", entityType: "site", entity: site("site:2") },
    ]);

    const recovered = await recoverProjectLedger(transport, "cloud:1");
    expect(currentSnapshot(recovered).revision).toBe(2);
    expect(currentState(recovered)).toEqual(currentState(transport.ledger));
  });

  it("advances the remote cursor only after durable ledger acknowledgement", async () => {
    const transport = new LedgerTransport();
    transport.seed("remote:1", [
      { type: "put-entity", entityType: "site", entity: site("site:remote") },
    ]);
    const events: string[] = [];
    const result = await synchronizeProject(
      transport,
      new JsonDurableOutboxStore(new MemoryCasBackend()),
      "cloud:1",
      "client:1",
      emptyLedger(),
      {
        acknowledgeDurableCommit: async ({ revision }) => {
          expect(revision).toBe(1);
          events.push("durable");
        },
      },
    );
    events.push(...transport.sequence.filter((event) => event === "cursor"));
    expect(result.cursorUpdated).toBe(true);
    expect(events).toEqual(["durable", "cursor"]);
  });

  it("pulls and rebases once after a structured 40001 push conflict", async () => {
    const outbox = new JsonDurableOutboxStore(new MemoryCasBackend());
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:retry", [
        { type: "put-entity", entityType: "site", entity: site("site:local") },
      ]),
    );
    const transport = new LedgerTransport();
    transport.revisionConflictCommands = [
      { type: "put-entity", entityType: "site", entity: site("site:remote") },
    ];
    const result = await synchronizeProject(
      transport,
      outbox,
      "cloud:1",
      "client:1",
      emptyLedger(),
      { acknowledgeDurableCommit: async () => undefined },
    );
    expect(transport.pushCalls).toBe(2);
    expect(result.conflicts).toEqual([]);
    expect(result.pushed[0]?.committedRevision).toBe(2);
  });

  it("surfaces an explicit conflict when 40001 reconciliation overlaps locally", async () => {
    const outbox = new JsonDurableOutboxStore(new MemoryCasBackend());
    await enqueuePendingChange(
      outbox,
      "cloud:1",
      pending("local:retry-conflict", [
        { type: "put-entity", entityType: "site", entity: site("site:shared", "Local") },
      ]),
    );
    const transport = new LedgerTransport();
    transport.revisionConflictCommands = [
      { type: "put-entity", entityType: "site", entity: site("site:shared", "Remote") },
    ];
    const result = await synchronizeProject(
      transport,
      outbox,
      "cloud:1",
      "client:1",
      emptyLedger(),
      { acknowledgeDurableCommit: async () => undefined },
    );
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        pendingTransactionId: "local:retry-conflict",
        reason: "same-object-changed",
      }),
    ]);
    expect(result.remainingPending).toHaveLength(1);
  });
});
