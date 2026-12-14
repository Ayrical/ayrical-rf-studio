import { describe, expect, it } from "vitest";
import {
  analyzeTransactionScenarioImpact,
  commitTransaction,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentState,
  type ProjectEquipmentBinding,
  type Provenance,
  scopeTransactionToScenario,
} from "../src/index.js";

const NOW = "2026-07-17T21:30:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "owner", recordedAt: NOW };

function projectWithPrivateScenario() {
  const state = createEmptyProject({
    projectId: "history-scope",
    name: "History scope",
    createdAt: NOW,
    actorId: "owner",
  });
  state.scenarios.push({ id: "private", name: "Private", state: "draft", provenance });
  return state;
}

function equipment(id: string): ProjectEquipmentBinding {
  return {
    id,
    catalogPin: {
      schemaVersion: "1.0.0",
      recordType: "product",
      recordId: `product:${id}`,
      revision: 1,
    },
    displayName: "Shared radio",
    provenance,
  };
}

describe("transaction scenario projection", () => {
  it("shows a scenario marker only in its named scenario while keeping it immutable", () => {
    const base = createProjectLedger(projectWithPrivateScenario());
    const marked = createNamedRevision(
      base,
      { name: "Baseline review", scenarioId: "baseline" },
      {
        transactionId: "marker:baseline",
        actorId: "owner",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
      },
    );
    const transaction = marked.transactions[0];
    if (!transaction) throw new Error("Expected marker transaction");

    const impact = analyzeTransactionScenarioImpact(currentState(marked), transaction);
    expect(impact.affectedScenarioIds).toEqual(["baseline"]);
    expect(scopeTransactionToScenario(impact, "baseline")).toMatchObject({
      mutationBlock: "project-wide",
      view: {
        scenarioId: "baseline",
        events: [{ type: "revision.named", revision: { name: "Baseline review" } }],
      },
    });
    expect(scopeTransactionToScenario(impact, "private")).toEqual({
      mutationBlock: "project-wide",
    });
  });

  it("builds an explicit redacted view and one canonical cross-scenario mutation decision", () => {
    const initial = projectWithPrivateScenario();
    const ledger = commitTransaction(
      createProjectLedger(initial),
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            id: "visible-site",
            scenarioId: "baseline",
            name: "Visible",
            location: { latitude: 40, longitude: -90 },
            tags: [],
            provenance,
          },
        },
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            id: "private-site",
            scenarioId: "private",
            name: "Private",
            location: { latitude: 41, longitude: -91 },
            tags: [],
            provenance,
          },
        },
      ],
      {
        transactionId: "mixed",
        actorId: "owner",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
        reason: "Contains private customer data",
      },
    );
    const transaction = ledger.transactions[0];
    if (!transaction) throw new Error("Expected committed transaction");

    const scoped = scopeTransactionToScenario(
      analyzeTransactionScenarioImpact(currentState(ledger), transaction),
      "baseline",
    );

    expect(scoped.mutationBlock).toBe("outside-scenario");
    expect(scoped.view).toMatchObject({
      view: "scenario-transaction",
      integrity: "redacted",
      scenarioId: "baseline",
      id: "mixed",
      events: [{ entityType: "site", after: { id: "visible-site" } }],
    });
    expect(scoped.view).not.toHaveProperty("commandChecksum");
    expect(scoped.view).not.toHaveProperty("chainChecksum");
    expect(scoped.view).not.toHaveProperty("reason");
    expect(JSON.stringify(scoped.view)).not.toContain("private-site");
  });

  it("shows shared equipment to each referencing scenario but blocks scoped mutation", () => {
    const initial = projectWithPrivateScenario();
    initial.equipment.push(equipment("radio"));
    initial.sites.push(
      {
        id: "visible-site",
        scenarioId: "baseline",
        name: "Visible",
        location: { latitude: 40, longitude: -90 },
        tags: [],
        provenance,
      },
      {
        id: "private-site",
        scenarioId: "private",
        name: "Private",
        location: { latitude: 41, longitude: -91 },
        tags: [],
        provenance,
      },
    );
    initial.devices.push(
      {
        id: "visible-device",
        scenarioId: "baseline",
        siteId: "visible-site",
        name: "Visible radio",
        role: "radio",
        equipmentId: "radio",
        provenance,
      },
      {
        id: "private-device",
        scenarioId: "private",
        siteId: "private-site",
        name: "Private radio",
        role: "radio",
        equipmentId: "radio",
        provenance,
      },
    );
    const ledger = commitTransaction(
      createProjectLedger(initial),
      [
        {
          type: "put-entity",
          entityType: "equipment",
          entity: { ...equipment("radio"), displayName: "Shared radio revision two" },
        },
      ],
      {
        transactionId: "shared-equipment",
        actorId: "owner",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
      },
    );
    const transaction = ledger.transactions[0];
    if (!transaction) throw new Error("Expected committed transaction");

    const impact = analyzeTransactionScenarioImpact(currentState(ledger), transaction);
    expect(impact.affectedScenarioIds).toEqual(["baseline", "private"]);
    expect(scopeTransactionToScenario(impact, "baseline")).toMatchObject({
      mutationBlock: "shared-equipment",
      view: { events: [{ entityType: "equipment" }] },
    });
  });

  it("retains equipment ownership from before-records when the same transaction unassigns it", () => {
    const initial = projectWithPrivateScenario();
    initial.equipment.push(equipment("retired-radio"));
    initial.sites.push({
      id: "site",
      scenarioId: "baseline",
      name: "Site",
      location: { latitude: 40, longitude: -90 },
      tags: [],
      provenance,
    });
    initial.devices.push({
      id: "device",
      scenarioId: "baseline",
      siteId: "site",
      name: "Radio",
      role: "radio",
      equipmentId: "retired-radio",
      provenance,
    });
    const ledger = commitTransaction(
      createProjectLedger(initial),
      [
        {
          type: "put-entity",
          entityType: "equipment",
          entity: { ...equipment("retired-radio"), displayName: "Retired radio" },
        },
        {
          type: "put-entity",
          entityType: "device",
          entity: {
            id: "device",
            scenarioId: "baseline",
            siteId: "site",
            name: "Radio without catalog binding",
            role: "radio",
            provenance,
          },
        },
      ],
      {
        transactionId: "unassign-equipment",
        actorId: "owner",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
      },
    );
    const transaction = ledger.transactions[0];
    if (!transaction) throw new Error("Expected committed transaction");

    const impact = analyzeTransactionScenarioImpact(currentState(ledger), transaction);
    expect(impact.events[0]).toMatchObject({
      entityType: "equipment",
      scenarioIds: ["baseline"],
    });
    expect(scopeTransactionToScenario(impact, "baseline").view?.events).toHaveLength(2);
  });
});
