import {
  commitTransaction,
  compareScenarioRecords,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  type ProjectCommand,
  type ProjectLedger,
  type Site,
  scenarioCloneEntityId,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  type AtomicOutboxBackend,
  conflictResolutionCapabilities,
  conflictResolutionIsActive,
  type DurableProjectLedgerStore,
  enqueuePendingChange,
  JsonDurableOutboxStore,
  type PendingChange,
  persistConflictResolution,
  persistConflictResolutionReversal,
  planConflictResolution,
  recoverConflictResolutionTransition,
  resolveConflictWithRecovery,
  reverseConflictResolution,
  type SyncConflict,
} from "../src/index.js";

const NOW = "2026-07-15T00:00:00.000Z";

class MemoryBackend implements AtomicOutboxBackend {
  readonly values = new Map<string, string>();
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
    return true;
  }
}

class MemoryLedgerStore implements DurableProjectLedgerStore {
  ledger: ProjectLedger;
  fail: "before" | "after" | undefined;

  constructor(ledger: ProjectLedger, fail?: "before" | "after") {
    this.ledger = ledger;
    this.fail = fail;
  }

  async load(): Promise<ProjectLedger> {
    return this.ledger;
  }

  async replace(
    _projectId: string,
    expectedRevision: number,
    ledger: ProjectLedger,
  ): Promise<void> {
    if (currentSnapshot(this.ledger).revision !== expectedRevision)
      throw new Error("ledger compare-and-swap failed");
    if (this.fail === "before") {
      this.fail = undefined;
      throw new Error("crash before ledger replace");
    }
    this.ledger = ledger;
    if (this.fail === "after") {
      this.fail = undefined;
      throw new Error("crash after ledger replace");
    }
  }
}

function emptyLedger(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:1",
      name: "Conflict resolution",
      actorId: "user:1",
      createdAt: NOW,
    }),
  );
}

function site(name: string): Site {
  return {
    id: "site:shared",
    scenarioId: "baseline",
    name,
    location: { latitude: 40, longitude: -105 },
    tags: [],
    provenance: { method: "manual", actorId: "user:1", recordedAt: NOW },
  };
}

function pending(commands: readonly ProjectCommand[]): PendingChange {
  return {
    localTransactionId: "local:1",
    cloudBaseRevision: 0,
    commands,
    metadata: { actorId: "user:1", actorType: "human", occurredAt: NOW },
  };
}

const conflict: SyncConflict = {
  pendingTransactionId: "local:1",
  reason: "same-object-changed",
  objectKeys: ["site:site:shared"],
  remoteTransactionIds: ["remote:1"],
  message: "The same site changed locally and remotely.",
};

function remoteLedger(): ProjectLedger {
  return commitTransaction(
    emptyLedger(),
    [{ type: "put-entity", entityType: "site", entity: site("Remote") }],
    {
      transactionId: "remote:1",
      actorId: "user:remote",
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: 0,
    },
  );
}

describe("audited conflict resolution", () => {
  it("chooses remote through an append-only journal and can restore the retained intent", async () => {
    const store = new JsonDurableOutboxStore(new MemoryBackend());
    const retained = pending([{ type: "put-entity", entityType: "site", entity: site("Local") }]);
    const queued = await enqueuePendingChange(store, "cloud:1", retained);
    const ledger = remoteLedger();
    const planned = planConflictResolution(ledger, retained, conflict, {
      strategy: "choose-remote",
      resolutionId: "resolution:1",
      actorId: "user:1",
      actorType: "human",
      occurredAt: NOW,
    });
    expect(planned.ledger).toBe(ledger);
    expect(planned.record).toMatchObject({
      strategy: "choose-remote",
      projectRevisionBefore: 1,
      projectRevisionAfter: 1,
    });

    const resolved = await persistConflictResolution(store, "cloud:1", queued, planned.record);
    expect(resolved.pending).toEqual([]);
    expect(resolved.journal).toEqual([planned.record]);
    expect(conflictResolutionIsActive(resolved.journal ?? [], "resolution:1")).toBe(true);

    const reversal = reverseConflictResolution(ledger, planned.record, {
      reversalId: "reversal:1",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:01:00.000Z",
    });
    if (reversal.status !== "reversed") throw new Error(reversal.conflict.message);
    const restored = await persistConflictResolutionReversal(store, "cloud:1", resolved, reversal);
    expect(restored.pending[0]).toMatchObject({
      localTransactionId: "local:1",
      cloudBaseRevision: 1,
    });
    expect(restored.journal).toHaveLength(2);
    expect(conflictResolutionIsActive(restored.journal ?? [], "resolution:1")).toBe(false);
  });

  it("reapplies local intent as a new reversible compensating transaction", () => {
    const ledger = remoteLedger();
    const retained = pending([{ type: "put-entity", entityType: "site", entity: site("Local") }]);
    const planned = planConflictResolution(ledger, retained, conflict, {
      strategy: "reapply-local",
      resolutionId: "resolution:reapply",
      transactionId: "resolution-transaction:1",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:02:00.000Z",
    });
    expect(currentState(planned.ledger).sites[0]?.name).toBe("Local");
    expect(currentSnapshot(planned.ledger).revision).toBe(2);
    expect(planned.record.resolutionTransactionId).toBe("resolution-transaction:1");

    const reversed = reverseConflictResolution(planned.ledger, planned.record, {
      reversalId: "reversal:reapply",
      transactionId: "reversal-transaction:1",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:03:00.000Z",
    });
    if (reversed.status !== "reversed") throw new Error(reversed.conflict.message);
    expect(currentState(reversed.ledger).sites[0]?.name).toBe("Remote");
    expect(currentSnapshot(reversed.ledger).revision).toBe(3);
    expect(reversed.restoredPending.cloudBaseRevision).toBe(3);
  });

  it("preserves supported local records in a new reversible scenario", () => {
    const ledger = remoteLedger();
    const retained = pending([
      { type: "put-entity", entityType: "site", entity: site("Local alternative") },
    ]);
    expect(conflictResolutionCapabilities(retained).preserveBothAsScenario).toBe(true);
    const planned = planConflictResolution(ledger, retained, conflict, {
      strategy: "preserve-both-as-scenario",
      resolutionId: "resolution:scenario",
      transactionId: "resolution-transaction:scenario",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:04:00.000Z",
      scenarioId: "scenario:local-alternative",
      scenarioName: "Local alternative",
    });
    expect(currentState(planned.ledger).scenarios).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "scenario:local-alternative", state: "draft" }),
      ]),
    );
    expect(currentState(planned.ledger).sites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "site:shared", name: "Remote" }),
        expect.objectContaining({
          id: scenarioCloneEntityId("scenario:local-alternative", "site", "site:shared"),
          name: "Local alternative",
          scenarioId: "scenario:local-alternative",
        }),
      ]),
    );

    const reversed = reverseConflictResolution(planned.ledger, planned.record, {
      reversalId: "reversal:scenario",
      transactionId: "reversal-transaction:scenario",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:05:00.000Z",
    });
    if (reversed.status !== "reversed") throw new Error(reversed.conflict.message);
    expect(currentState(reversed.ledger).scenarios).toHaveLength(1);
    expect(currentState(reversed.ledger).sites).toEqual([
      expect.objectContaining({ id: "site:shared", name: "Remote" }),
    ]);
  });

  it("preserves site identity through clone lineage despite renames and duplicate names", () => {
    // Without lineage IDs, the renamed site becomes added plus removed while the duplicate names
    // become ambiguous. Both are silently wrong because every preserved site has a known source.
    const sourceSites: Site[] = [
      { ...site("Duplicate"), id: "site:duplicate:a" },
      { ...site("Duplicate"), id: "site:duplicate:b" },
      { ...site("Original name"), id: "site:renamed" },
    ];
    const ledger = commitTransaction(
      emptyLedger(),
      sourceSites.map((entity) => ({ type: "put-entity", entityType: "site", entity })),
      {
        transactionId: "remote:lineage",
        actorId: "user:remote",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
      },
    );
    const retained = pending(
      sourceSites.map((entity) => ({
        type: "put-entity",
        entityType: "site",
        entity: entity.id === "site:renamed" ? { ...entity, name: "Renamed locally" } : entity,
      })),
    );
    const planned = planConflictResolution(ledger, retained, conflict, {
      strategy: "preserve-both-as-scenario",
      resolutionId: "resolution:lineage",
      transactionId: "resolution-transaction:lineage",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:04:30.000Z",
      scenarioId: "scenario:lineage",
      scenarioName: "Lineage alternative",
    });

    const comparison = compareScenarioRecords(
      currentState(planned.ledger),
      "baseline",
      "scenario:lineage",
    );
    expect(comparison.counts).toEqual({ matched: 3, added: 0, removed: 0, ambiguous: 0 });
    expect(comparison.records).toHaveLength(3);
    expect(comparison.records.every(({ identitySource }) => identitySource === "lineage")).toBe(
      true,
    );
    expect(
      comparison.records.find(({ leftIds }) => leftIds.includes("site:renamed")),
    ).toMatchObject({
      disposition: "matched",
      identitySource: "lineage",
      label: "Original name",
      rightIds: [scenarioCloneEntityId("scenario:lineage", "site", "site:renamed")],
    });
    expect(comparison.records.filter(({ label }) => label === "Duplicate")).toHaveLength(2);
  });

  it("rejects preserve-both when a graph-aware clone is required", () => {
    const retained = pending([
      { type: "delete-entity", entityType: "site", entityId: "site:shared" },
    ]);
    expect(conflictResolutionCapabilities(retained)).toMatchObject({
      preserveBothAsScenario: false,
      preserveBothUnsupportedReason: expect.stringContaining("graph-aware clone"),
    });
    expect(() =>
      planConflictResolution(remoteLedger(), retained, conflict, {
        strategy: "preserve-both-as-scenario",
        resolutionId: "resolution:unsupported",
        transactionId: "resolution-transaction:unsupported",
        actorId: "user:1",
        actorType: "human",
        occurredAt: NOW,
        scenarioId: "scenario:unsupported",
        scenarioName: "Unsupported",
      }),
    ).toThrow("graph-aware clone");
  });

  it("returns a typed reversal conflict with retained inverse intent", () => {
    const retained = pending([{ type: "put-entity", entityType: "site", entity: site("Local") }]);
    const planned = planConflictResolution(remoteLedger(), retained, conflict, {
      strategy: "reapply-local",
      resolutionId: "resolution:conditional",
      transactionId: "resolution-transaction:conditional",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:10:00.000Z",
    });
    const changedAgain = commitTransaction(
      planned.ledger,
      [{ type: "put-entity", entityType: "site", entity: site("Changed again") }],
      {
        transactionId: "later-change",
        actorId: "user:1",
        actorType: "human",
        occurredAt: "2026-07-15T00:11:00.000Z",
        expectedRevision: 2,
      },
    );
    const outcome = reverseConflictResolution(changedAgain, planned.record, {
      reversalId: "reversal:conditional",
      transactionId: "reversal-transaction:conditional",
      actorId: "user:1",
      actorType: "human",
      occurredAt: "2026-07-15T00:12:00.000Z",
    });
    expect(outcome).toMatchObject({
      status: "conflict",
      conflict: {
        type: "conflict-resolution-reversal-conflict",
        targetTransactionId: "resolution-transaction:conditional",
        proposedCommands: [expect.objectContaining({ type: "put-entity" })],
      },
    });
  });

  it.each([
    "before",
    "after",
  ] as const)("recovers a state-changing resolution after a crash %s ledger persistence", async (failure) => {
    const backend = new MemoryBackend();
    const outbox = new JsonDurableOutboxStore(backend);
    const retained = pending([{ type: "put-entity", entityType: "site", entity: site("Local") }]);
    await enqueuePendingChange(outbox, "cloud:1", retained);
    const ledgers = new MemoryLedgerStore(remoteLedger(), failure);
    const request = {
      strategy: "reapply-local" as const,
      resolutionId: `resolution:crash:${failure}`,
      transactionId: `resolution-transaction:crash:${failure}`,
      actorId: "user:1",
      actorType: "human" as const,
      occurredAt: "2026-07-15T00:13:00.000Z",
    };

    await expect(
      resolveConflictWithRecovery(ledgers, outbox, "cloud:1", retained, conflict, request),
    ).rejects.toThrow(`crash ${failure}`);
    expect((await outbox.load("cloud:1")).transition).toBeDefined();

    const recovered = await recoverConflictResolutionTransition(
      ledgers,
      new JsonDurableOutboxStore(backend),
      "cloud:1",
    );
    expect(currentSnapshot(ledgers.ledger).revision).toBe(2);
    expect(recovered.transition).toBeUndefined();
    expect(recovered.pending).toEqual([]);
    expect(recovered.journal).toEqual([
      expect.objectContaining({ resolutionId: request.resolutionId }),
    ]);
  });

  it("publishes choose-remote through the hosted audit path before finalizing", async () => {
    const outbox = new JsonDurableOutboxStore(new MemoryBackend());
    const retained = pending([{ type: "put-entity", entityType: "site", entity: site("Local") }]);
    await enqueuePendingChange(outbox, "cloud:1", retained);
    const ledgers = new MemoryLedgerStore(remoteLedger());
    const published: string[] = [];
    const result = await resolveConflictWithRecovery(
      ledgers,
      outbox,
      "cloud:1",
      retained,
      conflict,
      {
        strategy: "choose-remote",
        resolutionId: "resolution:hosted-remote",
        actorId: "user:1",
        actorType: "human",
        occurredAt: "2026-07-15T00:14:00.000Z",
      },
      {
        pushConflictResolutionAudit: async (_projectId, record) => {
          published.push(record.resolutionId);
          return { wasDuplicate: false };
        },
      },
    );
    expect(published).toEqual(["resolution:hosted-remote"]);
    expect(result.snapshot.pending).toEqual([]);
    expect(result.snapshot.journal).toEqual([
      expect.objectContaining({ resolutionId: "resolution:hosted-remote" }),
    ]);
  });
});
