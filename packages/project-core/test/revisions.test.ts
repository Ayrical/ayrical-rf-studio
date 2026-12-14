import { describe, expect, it } from "vitest";
import {
  assertProjectLedgerIntegrity,
  canonicalStringify,
  checksum,
  commitTransaction,
  compareProjectRevisions,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  HistoryConflictError,
  importProjectJson,
  listNamedRevisions,
  type NamedRevision,
  namedRevisionId,
  type ProjectLedger,
  type Provenance,
  planRestoreScenarioFromRevision,
  projectScenario,
  revertTransaction,
  transactionChainChecksum,
} from "../src/index.js";

const CREATED_AT = "2026-07-22T12:00:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:test",
  recordedAt: CREATED_AT,
};

function ledgerWithSite(): ProjectLedger {
  const state = createEmptyProject({
    projectId: "project:revisions",
    name: "Revision workflow",
    createdAt: CREATED_AT,
    actorId: provenance.actorId,
  });
  return commitTransaction(
    createProjectLedger(state),
    [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          id: "site:a",
          scenarioId: "baseline",
          name: "Original",
          location: { latitude: 40, longitude: -105 },
          tags: [],
          provenance,
        },
      },
    ],
    {
      transactionId: "transaction:add-site",
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: "2026-07-22T12:01:00.000Z",
      expectedRevision: 0,
      reason: "Add original site",
    },
  );
}

function mark(ledger: ProjectLedger, name = "Survey accepted"): ProjectLedger {
  return createNamedRevision(
    ledger,
    { name, description: "Field survey reviewed", scenarioId: "baseline" },
    {
      transactionId: `transaction:mark:${name}`,
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: "2026-07-22T12:02:00.000Z",
      expectedRevision: currentSnapshot(ledger).revision,
      reason: `Name revision ${name}`,
    },
  );
}

describe("immutable named revisions", () => {
  it("records an exact marker through the ordinary revision-advancing audit stream", () => {
    const before = ledgerWithSite();
    const after = mark(before);
    const revisions = listNamedRevisions(after);

    expect(currentSnapshot(after).revision).toBe(currentSnapshot(before).revision + 1);
    expect(currentState(after)).toEqual(currentState(before));
    expect(revisions).toEqual([
      expect.objectContaining({
        name: "Survey accepted",
        projectRevision: 1,
        scenarioId: "baseline",
        actorId: "user:test",
      }),
    ]);
    expect(after.transactions.at(-1)?.events).toEqual([
      { type: "revision.named", revision: revisions[0] },
    ]);
    expect(exportProjectJson(importProjectJson(exportProjectJson(after)))).toBe(
      exportProjectJson(after),
    );
  });

  it("uses deterministic content IDs and rejects duplicate names under Unicode normalization", () => {
    const ledger = ledgerWithSite();
    const first = mark(ledger, "Field Ready");
    const revision = listNamedRevisions(first)[0];
    if (!revision) throw new Error("Expected named revision");
    const { id: _id, ...payload } = revision;
    expect(revision.id).toBe(namedRevisionId(payload));
    let conflict: unknown;
    try {
      createNamedRevision(
        first,
        { name: "Ｆｉｅｌｄ Ｒｅａｄｙ" },
        {
          transactionId: "transaction:duplicate-name",
          actorId: provenance.actorId,
          actorType: "human",
          occurredAt: "2026-07-22T12:03:00.000Z",
          expectedRevision: 2,
        },
      );
    } catch (error) {
      conflict = error;
    }
    expect(conflict).toBeInstanceOf(HistoryConflictError);
    expect(conflict).toMatchObject({ kind: "dependency" });
  });

  it("returns an exact marker retry without advancing history", () => {
    const base = ledgerWithSite();
    const metadata = {
      transactionId: "transaction:idempotent-marker",
      actorId: provenance.actorId,
      actorType: "human" as const,
      occurredAt: "2026-07-22T12:02:00.000Z",
      expectedRevision: 1,
    };
    const once = createNamedRevision(
      base,
      { name: "Retry safe", scenarioId: "baseline" },
      metadata,
    );
    const twice = createNamedRevision(
      once,
      { name: "Retry safe", scenarioId: "baseline" },
      metadata,
    );

    expect(twice).toEqual(once);
    expect(twice.transactions).toHaveLength(2);
  });

  it("diffs exact revisions without copying large entity payloads into the result", () => {
    const named = mark(ledgerWithSite());
    const site = currentState(named).sites[0];
    if (!site) throw new Error("Expected site fixture");
    const changed = commitTransaction(
      named,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...site, name: "Relocated", location: { latitude: 41, longitude: -104 } },
        },
      ],
      {
        transactionId: "transaction:relocate",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: "2026-07-22T12:03:00.000Z",
        expectedRevision: 2,
      },
    );
    const marker = listNamedRevisions(changed)[0];
    if (!marker) throw new Error("Expected named revision");
    const diff = compareProjectRevisions(
      changed,
      marker.projectRevision,
      currentSnapshot(changed).revision,
      { scenarioId: "baseline" },
    );

    expect(diff.counts.updated).toBe(1);
    expect(diff.changes).toEqual([
      expect.objectContaining({
        entityType: "site",
        entityId: "site:a",
        kind: "updated",
        changedPaths: ["/name", "/location/latitude", "/location/longitude"],
      }),
    ]);
    expect(canonicalStringify(diff)).not.toContain("Relocated");
  });

  it("bounds serialized output and redacts equipment unrelated to the selected scenario", () => {
    const state = createEmptyProject({
      projectId: "project:bounded-diff",
      name: "Bounded diff",
      createdAt: CREATED_AT,
      actorId: provenance.actorId,
    });
    const manySites = commitTransaction(
      createProjectLedger(state),
      Array.from({ length: 20 }, (_, index) => ({
        type: "put-entity" as const,
        entityType: "site" as const,
        entity: {
          id: `site:${index}`,
          scenarioId: "baseline",
          name: `Site ${index}`,
          location: { latitude: 40 + index / 100, longitude: -105 },
          tags: [],
          provenance,
        },
      })),
      {
        transactionId: "transaction:many-sites",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: "2026-07-22T12:03:00.000Z",
        expectedRevision: 0,
      },
    );
    const bounded = compareProjectRevisions(manySites, 0, 1, { maxSerializedBytes: 1_024 });
    expect(bounded.truncated).toBe(true);
    expect(bounded.counts.created).toBe(20);
    expect(new TextEncoder().encode(JSON.stringify(bounded)).byteLength).toBeLessThanOrEqual(1_024);

    const withUnusedEquipment = commitTransaction(
      manySites,
      [
        {
          type: "put-entity",
          entityType: "equipment",
          entity: {
            id: "equipment:unrelated",
            catalogPin: {
              schemaVersion: "1.0.0",
              recordType: "product",
              recordId: "catalog:unrelated",
              revision: 1,
            },
            displayName: "Unrelated equipment",
            provenance,
          },
        },
      ],
      {
        transactionId: "transaction:unused-equipment",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: "2026-07-22T12:04:00.000Z",
        expectedRevision: 1,
      },
    );
    expect(compareProjectRevisions(withUnusedEquipment, 1, 2).counts.created).toBe(1);
    expect(
      compareProjectRevisions(withUnusedEquipment, 1, 2, { scenarioId: "baseline" }).changes,
    ).toEqual([]);
  });

  it("restores historical scenario work as a new materialized scenario", () => {
    const named = mark(ledgerWithSite());
    const site = currentState(named).sites[0];
    if (!site) throw new Error("Expected site fixture");
    const changed = commitTransaction(
      named,
      [{ type: "put-entity", entityType: "site", entity: { ...site, name: "Current edit" } }],
      {
        transactionId: "transaction:edit-current",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: "2026-07-22T12:03:00.000Z",
        expectedRevision: 2,
      },
    );
    const marker = listNamedRevisions(changed)[0];
    if (!marker) throw new Error("Expected named revision");
    const plan = planRestoreScenarioFromRevision(
      changed,
      {
        revisionId: marker.id,
        target: { id: "scenario:restored", name: "Restored survey" },
      },
      { ...provenance, recordedAt: "2026-07-22T12:04:00.000Z" },
    );
    const restored = commitTransaction(changed, plan.commands, {
      transactionId: "transaction:restore-scenario",
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: "2026-07-22T12:04:00.000Z",
      expectedRevision: 3,
      reason: "Restore survey as scenario",
    });

    expect(projectScenario(currentState(restored), "baseline").state.sites[0]?.name).toBe(
      "Current edit",
    );
    expect(projectScenario(currentState(restored), "scenario:restored").state.sites[0]?.name).toBe(
      "Original",
    );
    expect(plan.namedRevision.id).toBe(marker.id);
  });

  it("never treats a marker as revertible project state", () => {
    const ledger = mark(ledgerWithSite());
    const markerTransaction = ledger.transactions.at(-1);
    if (!markerTransaction) throw new Error("Expected marker transaction");
    expect(() =>
      revertTransaction(ledger, markerTransaction.id, {
        transactionId: "transaction:revert-marker",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: "2026-07-22T12:03:00.000Z",
        expectedRevision: 2,
      }),
    ).toThrow("immutable");
  });
});

describe("named revision integrity and migration", () => {
  function rechainForgedMarker(
    ledger: ProjectLedger,
    mutate: (revision: NamedRevision) => void,
  ): ProjectLedger {
    const forged = structuredClone(ledger);
    const transaction = forged.transactions.at(-1);
    const event = transaction?.events[0];
    if (!transaction || event?.type !== "revision.named") throw new Error("Expected marker");
    mutate(event.revision);
    const { id: _id, ...payload } = event.revision;
    event.revision.id = namedRevisionId(payload);
    transaction.commandChecksum = checksum({ type: "name-revision", revision: event.revision });
    const priorChecksum =
      forged.transactions.at(-2)?.chainChecksum ?? forged.snapshots[0]?.checksum;
    if (!priorChecksum) throw new Error("Expected preceding checksum");
    const { chainChecksum: _chain, ...transactionPayload } = transaction;
    transaction.chainChecksum = transactionChainChecksum(priorChecksum, transactionPayload);
    return forged;
  }

  it("rejects markers forged to another revision, actor, state, scenario, or prior marker", () => {
    const valid = mark(ledgerWithSite());
    for (const mutation of [
      (revision: NamedRevision) => {
        revision.projectRevision = 0;
      },
      (revision: NamedRevision) => {
        revision.actorId = "attacker";
      },
      (revision: NamedRevision) => {
        revision.stateChecksum = "fnv1a64:0000000000000000";
      },
      (revision: NamedRevision) => {
        revision.scenarioChecksum = "fnv1a64:0000000000000000";
      },
      (revision: NamedRevision) => {
        revision.previousMarkerId = "revision:sha256:deadbeef";
      },
    ]) {
      expect(() => assertProjectLedgerIntegrity(rechainForgedMarker(valid, mutation))).toThrow();
    }
  });

  it("preserves version-five checksums so migration rejects corruption instead of healing it", () => {
    const current = ledgerWithSite();
    const versionFive = structuredClone(current) as unknown as Record<string, unknown>;
    versionFive.formatVersion = 5;
    expect(() => importProjectJson(JSON.stringify(versionFive))).not.toThrow();

    const corruptedSnapshot = structuredClone(versionFive) as {
      snapshots: Array<{ state: { project: { name: string } } }>;
    };
    const head = corruptedSnapshot.snapshots.at(-1);
    if (!head) throw new Error("Expected head snapshot");
    head.state.project.name = "corrupted without checksum update";
    expect(() => importProjectJson(JSON.stringify(corruptedSnapshot))).toThrow();

    const corruptedTransaction = structuredClone(versionFive) as {
      transactions: Array<{ actorId: string }>;
    };
    const transaction = corruptedTransaction.transactions[0];
    if (!transaction) throw new Error("Expected transaction");
    transaction.actorId = "attacker";
    expect(() => importProjectJson(JSON.stringify(corruptedTransaction))).toThrow();
  });
});
