import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  type ProjectCommand,
  type ProjectLedger,
  type Provenance,
  revertTransaction,
  type Site,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  actorKindOf,
  buildHistoryRows,
  describeUndoRedoLabels,
  summarizeImpacts,
} from "./historyView";

const NOW = "2026-07-18T12:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:local", recordedAt: NOW };

function siteCommand(id: string, name: string): ProjectCommand {
  const site: Site = {
    id,
    scenarioId: "baseline",
    name,
    location: { latitude: 39, longitude: -105 },
    tags: [],
    provenance,
  };
  return { type: "put-entity", entityType: "site", entity: site };
}

function base(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:hv",
      name: "History view",
      createdAt: NOW,
      actorId: "user:local",
    }),
  );
}

describe("buildHistoryRows", () => {
  it("classifies actors as human, agent, or import and summarizes entity impact", () => {
    let ledger = commitTransaction(base(), [siteCommand("site:a", "Alpha")], {
      transactionId: "tx:human",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Add site Alpha",
    });
    ledger = commitTransaction(ledger, [siteCommand("site:b", "Bravo")], {
      transactionId: "tx:agent",
      actorId: "agent:mcp",
      actorType: "agent",
      occurredAt: NOW,
      reason: "Agent added site Bravo",
    });
    ledger = commitTransaction(ledger, [siteCommand("site:c", "Charlie")], {
      transactionId: "transaction:sites-import:1",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Import sites.csv",
    });

    const rows = buildHistoryRows(ledger, { nowMs: Date.parse(NOW) });
    // Newest first, so the reviewer sees the latest activity at the top.
    expect(rows.map((row) => row.actorKind)).toEqual(["import", "agent", "human"]);
    expect(rows[2]?.entitySummary).toBe("1 site");
  });

  it("filters to a single actor kind so agent review is one click", () => {
    let ledger = commitTransaction(base(), [siteCommand("site:a", "Alpha")], {
      transactionId: "tx:human",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Add site Alpha",
    });
    ledger = commitTransaction(ledger, [siteCommand("site:b", "Bravo")], {
      transactionId: "tx:agent",
      actorId: "agent:mcp",
      actorType: "agent",
      occurredAt: NOW,
      reason: "Agent added site Bravo",
    });

    const agentRows = buildHistoryRows(ledger, { nowMs: Date.parse(NOW), filter: "agent" });
    expect(agentRows).toHaveLength(1);
    expect(agentRows[0]?.entry.id).toBe("tx:agent");
  });

  it("marks a reverted transaction as undone and locks it from a second revert", () => {
    const added = commitTransaction(base(), [siteCommand("site:a", "Alpha")], {
      transactionId: "tx:add",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Add site Alpha",
    });
    const reverted = revertTransaction(added, "tx:add", {
      transactionId: "tx:revert",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Revert: Add site Alpha",
    });

    const rows = buildHistoryRows(reverted, { nowMs: Date.parse(NOW) });
    const original = rows.find((row) => row.entry.id === "tx:add");
    expect(original?.cursor).toBe("undone");
    expect(original?.canRevert).toBe(false);
    const compensating = rows.find((row) => row.entry.id === "tx:revert");
    expect(compensating?.isRevert).toBe(true);
    expect(compensating?.revertsReason).toBe("Add site Alpha");
  });

  it("returns to active when a revert is itself reverted (redo)", () => {
    const added = commitTransaction(base(), [siteCommand("site:a", "Alpha")], {
      transactionId: "tx:add",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Add site Alpha",
    });
    const undone = revertTransaction(added, "tx:add", {
      transactionId: "tx:undo",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Undo",
    });
    const redone = revertTransaction(undone, "tx:undo", {
      transactionId: "tx:redo",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Redo",
    });

    const rows = buildHistoryRows(redone, { nowMs: Date.parse(NOW) });
    expect(rows.find((row) => row.entry.id === "tx:add")?.cursor).toBe("active");
  });
});

describe("actorKindOf and summarizeImpacts", () => {
  it("reads import intent from the transaction id or reason", () => {
    expect(
      actorKindOf({
        id: "transaction:sites-import:9",
        actorId: "user:local",
        actorType: "human",
        occurredAt: NOW,
        baseRevision: 0,
        committedRevision: 1,
        eventCount: 1,
        impacts: [],
        modelRuns: [],
      }),
    ).toBe("import");
  });

  it("pluralizes and orders the impact summary", () => {
    expect(
      summarizeImpacts([
        { entityType: "site", created: 3, updated: 0, deleted: 0 },
        { entityType: "rfLink", created: 1, updated: 0, deleted: 0 },
      ]),
    ).toBe("3 sites · 1 link");
  });
});

describe("describeUndoRedoLabels", () => {
  it("names the next undoable transaction the way the ledger reason reads", () => {
    const ledger = commitTransaction(base(), [siteCommand("site:a", "Alpha")], {
      transactionId: "tx:add",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      reason: "Add site Alpha",
    });
    expect(describeUndoRedoLabels(ledger).undoLabel).toBe("Add site Alpha");
  });
});
