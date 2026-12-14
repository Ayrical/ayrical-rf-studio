import { canonicalStringify, checksum } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import type { ConflictResolutionRecord, PendingChange } from "../src/index.js";
import {
  type AtomicOutboxBackend,
  enqueuePendingChange,
  JsonDurableOutboxStore,
  OutboxConcurrencyError,
} from "../src/index.js";

class MemoryCasBackend implements AtomicOutboxBackend {
  readonly values = new Map<string, string>();
  failNextSwap = false;

  async read(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async compareAndSwap(
    key: string,
    expected: string | null,
    replacement: string,
  ): Promise<boolean> {
    if (this.failNextSwap) {
      this.failNextSwap = false;
      return false;
    }
    if ((this.values.get(key) ?? null) !== expected) return false;
    this.values.set(key, replacement);
    return true;
  }
}

const pending: PendingChange = {
  localTransactionId: "local:1",
  cloudBaseRevision: 0,
  commands: [
    {
      type: "update-project",
      project: {
        id: "project:1",
        name: "Offline edit",
        lifecycleState: "proposed",
        createdAt: "2026-07-14T20:00:00.000Z",
        updatedAt: "2026-07-14T20:01:00.000Z",
        tags: [],
      },
    },
  ],
  metadata: {
    actorId: "user:1",
    actorType: "human",
    occurredAt: "2026-07-14T20:01:00.000Z",
  },
};

function resolution(resolutionId: string): ConflictResolutionRecord {
  return {
    type: "conflict.resolved",
    resolutionId,
    strategy: "choose-remote",
    pendingChange: pending,
    conflict: {
      pendingTransactionId: pending.localTransactionId,
      reason: "same-object-changed",
      objectKeys: ["project"],
      remoteTransactionIds: ["remote:1"],
      message: "Concurrent project edit",
    },
    actorId: "user:1",
    actorType: "human",
    occurredAt: "2026-07-14T20:02:00.000Z",
    projectRevisionBefore: 1,
    projectRevisionAfter: 1,
  };
}

describe("durable JSON outbox", () => {
  it("survives store recreation and retains a checked generation", async () => {
    const backend = new MemoryCasBackend();
    const firstProcess = new JsonDurableOutboxStore(backend);
    await enqueuePendingChange(firstProcess, "project:1", pending);

    const restartedProcess = new JsonDurableOutboxStore(backend);
    const recovered = await restartedProcess.load("project:1");
    expect(recovered).toMatchObject({ generation: 1, pending: [pending] });
  });

  it("preserves the prior durable value when compare-and-swap fails", async () => {
    const backend = new MemoryCasBackend();
    const store = new JsonDurableOutboxStore(backend);
    const created = await store.replace("project:1", 0, [pending]);
    backend.failNextSwap = true;

    await expect(store.replace("project:1", created.generation, [])).rejects.toBeInstanceOf(
      OutboxConcurrencyError,
    );
    await expect(store.load("project:1")).resolves.toMatchObject({ pending: [pending] });
  });

  it("rejects tampering instead of silently dropping queued work", async () => {
    const backend = new MemoryCasBackend();
    const store = new JsonDurableOutboxStore(backend);
    await store.replace("project:1", 0, [pending]);
    const [key, serialized] = [...backend.values.entries()][0] ?? [];
    if (!key || !serialized) throw new Error("expected durable fixture");
    backend.values.set(key, serialized.replace("Offline edit", "Tampered edit"));

    await expect(store.load("project:1")).rejects.toThrow("checksum mismatch");
  });

  it("migrates version-one outboxes to an empty append-only resolution journal", async () => {
    const backend = new MemoryCasBackend();
    backend.values.set(
      "rfstudio:collaboration-outbox:v1:project%3A1",
      canonicalStringify({
        format: "rfstudio.collaboration-outbox",
        version: 1,
        projectId: "project:1",
        generation: 4,
        pendingChecksum: checksum([pending]),
        pending: [pending],
      }),
    );
    const store = new JsonDurableOutboxStore(backend);
    const migrated = await store.load("project:1");
    expect(migrated).toMatchObject({ generation: 4, pending: [pending], journal: [] });

    const replaced = await store.replace("project:1", 4, []);
    expect(replaced).toMatchObject({ generation: 5, pending: [], journal: [] });
    expect([...backend.values.values()][0]).toContain('"version":3');
  });

  it("rejects a non-prefix append and validates every hash-chain link", async () => {
    const backend = new MemoryCasBackend();
    const store = new JsonDurableOutboxStore(backend);
    const initial = await store.load("project:1");
    const first = await store.appendJournalEntry(
      "project:1",
      initial.generation,
      [],
      initial.journalHead ?? "",
      resolution("resolution:1"),
    );
    await expect(
      store.appendJournalEntry(
        "project:1",
        first.generation,
        [],
        "forged-prefix",
        resolution("resolution:2"),
      ),
    ).rejects.toThrow("exact prefix");

    const [key, serialized] = [...backend.values.entries()][0] ?? [];
    if (!key || !serialized) throw new Error("expected durable fixture");
    backend.values.set(key, serialized.replace(first.journalHead ?? "", "tampered-chain-head"));
    await expect(store.load("project:1")).rejects.toThrow("hash chain checksum mismatch");
  });

  it("rolls journal segments into immutable checked archives without losing audit reads", async () => {
    const backend = new MemoryCasBackend();
    const store = new JsonDurableOutboxStore(backend, "rfstudio:collaboration-outbox:v1", {
      journalRolloverEntries: 2,
    });
    let snapshot = await store.load("project:1");
    snapshot = await store.appendJournalEntry(
      "project:1",
      snapshot.generation,
      [],
      snapshot.journalHead ?? "",
      resolution("resolution:1"),
    );
    snapshot = await store.appendJournalEntry(
      "project:1",
      snapshot.generation,
      [],
      snapshot.journalHead ?? "",
      resolution("resolution:2"),
    );
    snapshot = await store.appendJournalEntry(
      "project:1",
      snapshot.generation,
      [],
      snapshot.journalHead ?? "",
      {
        type: "conflict.resolution-reversed",
        reversalId: "reversal:1",
        resolutionId: "resolution:1",
        actorId: "user:1",
        occurredAt: "2026-07-14T20:03:00.000Z",
        projectRevisionBefore: 1,
        projectRevisionAfter: 1,
      },
    );

    expect([...backend.values.keys()].some((key) => key.includes(":journal:"))).toBe(true);
    const restarted = new JsonDurableOutboxStore(backend);
    await expect(restarted.load("project:1")).resolves.toMatchObject({
      journal: [
        expect.objectContaining({ resolutionId: "resolution:1" }),
        expect.objectContaining({ resolutionId: "resolution:2" }),
        expect.objectContaining({ reversalId: "reversal:1", resolutionId: "resolution:1" }),
      ],
    });
  });
});
