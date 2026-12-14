import { describe, expect, it } from "vitest";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  type ProjectLedger,
  type Provenance,
  type RfCalculationRecord,
  revertTransaction,
  type Site,
  selectTransactionHistory,
} from "../src/index.js";

const NOW = "2026-07-18T12:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:local", recordedAt: NOW };

function site(id: string, name: string): Site {
  return {
    id,
    scenarioId: "baseline",
    name,
    location: { latitude: 39, longitude: -105 },
    tags: [],
    provenance,
  };
}

function seeded(): ProjectLedger {
  const state = createEmptyProject({
    projectId: "project:history-view",
    name: "History view",
    createdAt: NOW,
    actorId: "user:local",
  });
  return createProjectLedger(state);
}

describe("selectTransactionHistory", () => {
  it("counts per-entity created/updated/deleted so a viewer sees a transaction's real scope", () => {
    const withSite = commitTransaction(
      seeded(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "Alpha") }],
      {
        transactionId: "tx:add-a",
        actorId: "user:local",
        actorType: "human",
        occurredAt: NOW,
        reason: "Add site Alpha",
      },
    );

    const [entry] = selectTransactionHistory(withSite);
    expect(entry?.reason).toBe("Add site Alpha");
    expect(entry?.impacts).toContainEqual({
      entityType: "site",
      created: 1,
      updated: 0,
      deleted: 0,
    });
  });

  it("links a reverted transaction to its compensating transaction in both directions", () => {
    const added = commitTransaction(
      seeded(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "Alpha") }],
      {
        transactionId: "tx:add-a",
        actorId: "user:local",
        actorType: "human",
        occurredAt: NOW,
        reason: "Add site Alpha",
      },
    );
    const reverted = revertTransaction(added, "tx:add-a", {
      transactionId: "tx:revert-a",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Revert: Add site Alpha",
    });

    const history = selectTransactionHistory(reverted);
    const original = history.find(({ id }) => id === "tx:add-a");
    const compensating = history.find(({ id }) => id === "tx:revert-a");
    // The audit view must make the undo relationship legible from either row, so a viewer can see
    // that "Add site Alpha" was undone and which entry did it.
    expect(original?.revertedByTransactionId).toBe("tx:revert-a");
    expect(compensating?.revertsTransactionId).toBe("tx:add-a");
    expect(compensating?.impacts).toContainEqual({
      entityType: "site",
      created: 0,
      updated: 0,
      deleted: 1,
    });
  });

  it("surfaces model identity and attempt status for durable RF calculation runs", () => {
    // Wave-2 made terrain/ITM runs ledger transactions; the history panel must render the model
    // and whether the attempt was recorded or failed, not just "1 calculation".
    const calculation = {
      id: "rf-calculation:itm:1",
      rfLinkId: "link:ab",
      status: "failed",
      model: {
        id: "ntia-itm-point-to-point",
        version: "1.2.2+sha-abcdef",
        implementation: "@ayrical-rf/terrain-core native",
      },
    } as RfCalculationRecord;
    const ledger = {
      format: "rfstudio.project.portable",
      formatVersion: 1,
      transactions: [
        {
          id: "tx:itm",
          commandChecksum: "x",
          chainChecksum: "y",
          actorId: "user:local",
          actorType: "human",
          occurredAt: NOW,
          baseRevision: 0,
          committedRevision: 1,
          events: [{ type: "entity.upserted", entityType: "rfCalculation", after: calculation }],
        },
      ],
      snapshots: [],
    } as unknown as ProjectLedger;

    const [entry] = selectTransactionHistory(ledger);
    expect(entry?.modelRuns).toEqual([
      {
        calculationId: "rf-calculation:itm:1",
        rfLinkId: "link:ab",
        modelId: "ntia-itm-point-to-point",
        modelVersion: "1.2.2+sha-abcdef",
        status: "failed",
      },
    ]);
  });
});
