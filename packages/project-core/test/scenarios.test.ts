import { describe, expect, it } from "vitest";
import {
  assertProjectState,
  collectProjectStateIssues,
  commitTransaction,
  compareScenarioSummaries,
  createEmptyProject,
  createProjectLedger,
  currentState,
  HistoryConflictError,
  type ProjectCommand,
  type ProjectState,
  type Provenance,
  planArchiveScenario,
  planCloneScenario,
  planCreateScenario,
  planUpdateScenario,
  projectScenario,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  revertTransaction,
  rfDependencyFingerprint,
  sha256Checksum,
  summarizeScenario,
} from "../src/index.js";

const NOW = "2026-07-14T20:00:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:scenario-test",
  recordedAt: NOW,
};
const cloneProvenance: Provenance = {
  method: "derived",
  actorId: "user:scenario-test",
  recordedAt: "2026-07-14T20:01:00.000Z",
  source: "scenario-clone:test",
};

function populatedState(): ProjectState {
  const state = createEmptyProject({
    projectId: "project:scenario-test",
    name: "Scenario workflow",
    createdAt: NOW,
    actorId: provenance.actorId,
  });
  state.sites.push(
    {
      id: "site:a",
      scenarioId: "baseline",
      name: "Alpha",
      location: { latitude: 40, longitude: -105 },
      tags: [],
      provenance,
    },
    {
      id: "site:b",
      scenarioId: "baseline",
      name: "Bravo",
      location: { latitude: 40.1, longitude: -104.9 },
      tags: [],
      provenance,
    },
  );
  state.devices.push(
    {
      id: "device:a",
      scenarioId: "baseline",
      siteId: "site:a",
      name: "Radio A",
      role: "radio",
      provenance,
    },
    {
      id: "device:b",
      scenarioId: "baseline",
      siteId: "site:b",
      name: "Radio B",
      role: "radio",
      provenance,
    },
  );
  state.interfaces.push(
    {
      id: "interface:a",
      deviceId: "device:a",
      name: "rf0",
      kind: "wireless",
      vlanIds: [100],
      provenance,
    },
    {
      id: "interface:b",
      deviceId: "device:b",
      name: "rf0",
      kind: "wireless",
      vlanIds: [100],
      provenance,
    },
  );
  state.ipPrefixes.push({
    id: "prefix:management",
    scenarioId: "baseline",
    cidr: "10.0.0.0/24",
    provenance,
  });
  state.ipAddresses.push(
    {
      id: "ip:a",
      address: "10.0.0.1",
      interfaceId: "interface:a",
      prefixId: "prefix:management",
      role: "management",
      provenance,
    },
    {
      id: "ip:b",
      address: "10.0.0.2",
      interfaceId: "interface:b",
      prefixId: "prefix:management",
      role: "management",
      provenance,
    },
  );
  state.rfLinks.push({
    id: "link:a-b",
    scenarioId: "baseline",
    name: "Alpha to Bravo",
    kind: "licensed-microwave",
    endpointA: {
      siteId: "site:a",
      deviceId: "device:a",
      interfaceId: "interface:a",
      antennaHeightM: 20,
    },
    endpointB: {
      siteId: "site:b",
      deviceId: "device:b",
      interfaceId: "interface:b",
      antennaHeightM: 25,
    },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
  });
  const dependencyFingerprint = rfDependencyFingerprint(state, "link:a-b");
  if (!dependencyFingerprint) throw new Error("fixture fingerprint unavailable");
  state.rfDesigns.push({
    id: "design:a-b",
    recordVersion: RF_DESIGN_RECORD_VERSION,
    revision: 1,
    scenarioId: "baseline",
    rfLinkId: "link:a-b",
    dependencyFingerprint,
    name: "Baseline design",
    status: "ready",
    endpointA: { radio: { deviceId: "device:a" }, antenna: { heightAglM: 20 } },
    endpointB: { radio: { deviceId: "device:b" }, antenna: { heightAglM: 25 } },
    path: { frequencyMHz: 11_000, channelWidthMHz: 40, distanceKm: 15 },
    requestedModels: ["free-space-path-loss"],
    missingInputs: [],
    references: [],
    provenance,
  });
  state.rfCalculations.push({
    id: "calculation:a-b",
    recordVersion: RF_CALCULATION_RECORD_VERSION,
    scenarioId: "baseline",
    rfLinkId: "link:a-b",
    designId: "design:a-b",
    designRevision: 1,
    dependencyFingerprint,
    model: { id: "free-space-path-loss", version: "1", implementation: "test" },
    status: "complete",
    inputs: { distanceMeters: 15_000, frequencyHz: 11_000_000_000 },
    inputChecksum: sha256Checksum({ distanceMeters: 15_000, frequencyHz: 11_000_000_000 }),
    outputs: { pathLossDb: 196.8 },
    missingInputs: [],
    warnings: [],
    references: [],
    calculatedAt: NOW,
    provenance,
  });
  assertProjectState(state);
  return state;
}

function commit(state: ProjectState, commands: readonly ProjectCommand[]) {
  return commitTransaction(createProjectLedger(state), commands, {
    transactionId: "transaction:scenario-test",
    actorId: "user:scenario-test",
    actorType: "human",
    occurredAt: cloneProvenance.recordedAt,
    expectedRevision: 0,
    reason: "Test scenario workflow",
  });
}

describe("materialized scenario workflows", () => {
  it("creates an empty scenario without implying base inheritance", () => {
    const state = populatedState();
    const commands = planCreateScenario(
      state,
      { id: "scenario:empty", name: "Empty alternative" },
      provenance,
    );
    expect(commands).toEqual([
      expect.objectContaining({
        entityType: "scenario",
        entity: expect.not.objectContaining({ baseScenarioId: expect.anything() }),
      }),
    ]);
    const next = currentState(commit(state, commands));
    expect(projectScenario(next, "scenario:empty").state.sites).toEqual([]);
  });

  it("classifies duplicate scenario identity as a typed dependency conflict", () => {
    const state = populatedState();
    for (const scenario of [
      { id: "baseline", name: "Different name" },
      { id: "different-id", name: "Baseline" },
    ]) {
      expect(() => planCreateScenario(state, scenario, provenance)).toThrowError(
        expect.objectContaining({ name: "HistoryConflictError", kind: "dependency" }),
      );
      expect(() => planCreateScenario(state, scenario, provenance)).toThrow(HistoryConflictError);
    }
  });

  it("clones the complete topology graph, rewrites references, and reports RF evidence omission", () => {
    const state = populatedState();
    const plan = planCloneScenario(
      state,
      {
        sourceScenarioId: "baseline",
        target: { id: "scenario:alternate", name: "Alternate" },
      },
      cloneProvenance,
    );
    expect(plan.omittedEvidence).toEqual([
      expect.objectContaining({ entityType: "rfDesign", entityId: "design:a-b" }),
      expect.objectContaining({ entityType: "rfCalculation", entityId: "calculation:a-b" }),
    ]);
    expect(plan.idMap.sites["site:a"]).toMatch(/^scenario-clone:site:/u);

    const ledger = commit(state, plan.commands);
    const next = currentState(ledger);
    const alternate = projectScenario(next, "scenario:alternate");
    expect(alternate.baseScenarioIds).toEqual(["baseline"]);
    expect(alternate.state.scenarios).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "baseline" }),
        expect.objectContaining({ id: "scenario:alternate", baseScenarioId: "baseline" }),
      ]),
    );
    expect(alternate.state.sites).toHaveLength(2);
    expect(alternate.state.devices).toHaveLength(2);
    expect(alternate.state.interfaces).toHaveLength(2);
    expect(alternate.state.ipAddresses).toHaveLength(2);
    expect(alternate.state.rfLinks).toHaveLength(1);
    expect(alternate.state.rfDesigns).toEqual([]);
    expect(alternate.state.rfCalculations).toEqual([]);
    const clonedLink = alternate.state.rfLinks[0];
    expect(clonedLink).toMatchObject({
      scenarioId: "scenario:alternate",
      endpointA: {
        siteId: plan.idMap.sites["site:a"],
        deviceId: plan.idMap.devices["device:a"],
        interfaceId: plan.idMap.interfaces["interface:a"],
      },
    });
    expect(alternate.state.ipAddresses[0]?.prefixId).toBe(
      plan.idMap.ipPrefixes["prefix:management"],
    );
    expect(next.rfDesigns.map(({ id }) => id)).toEqual(["design:a-b"]);
    expect(next.rfCalculations.map(({ id }) => id)).toEqual(["calculation:a-b"]);

    const restored = revertTransaction(ledger, "transaction:scenario-test", {
      transactionId: "transaction:scenario-test:undo",
      actorId: "user:scenario-test",
      actorType: "human",
      occurredAt: "2026-07-14T20:02:00.000Z",
      expectedRevision: 1,
      reason: "Undo clone",
    });
    expect(currentState(restored)).toEqual(state);
  });

  it("uses deterministic IDs and rejects a collision instead of overwriting records", () => {
    const state = populatedState();
    const input = {
      sourceScenarioId: "baseline",
      target: { id: "scenario:alternate", name: "Alternate" },
    };
    const first = planCloneScenario(state, input, cloneProvenance);
    expect(planCloneScenario(state, input, cloneProvenance).idMap).toEqual(first.idMap);
    const sourceSite = state.sites[0];
    const collisionId = first.idMap.sites["site:a"];
    if (!sourceSite || !collisionId) throw new Error("Expected source site clone mapping");
    state.sites.push({
      ...sourceSite,
      id: collisionId,
      name: "Unrelated collision",
    });
    assertProjectState(state);
    expect(() => planCloneScenario(state, input, cloneProvenance)).toThrow("Materialized clone ID");
  });

  it("treats baseScenarioId as resolved lineage and rejects mutation or cycles", () => {
    const state = populatedState();
    expect(() =>
      planUpdateScenario(state, "baseline", { baseScenarioId: "missing" } as never, provenance),
    ).toThrow("immutable lineage");

    state.scenarios.push({
      id: "scenario:cycle",
      name: "Cycle",
      baseScenarioId: "baseline",
      state: "draft",
      provenance,
    });
    const baseline = state.scenarios[0];
    if (!baseline) throw new Error("Expected baseline scenario");
    state.scenarios[0] = { ...baseline, baseScenarioId: "scenario:cycle" };
    expect(collectProjectStateIssues(state)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: "participates in a cyclic baseScenarioId lineage" }),
      ]),
    );
  });

  it("validates a long resolved lineage without recursive or quadratic traversal", () => {
    const state = createEmptyProject({
      projectId: "project:long-lineage",
      name: "Long lineage",
      createdAt: NOW,
      actorId: provenance.actorId,
    });
    let baseScenarioId = "baseline";
    for (let index = 0; index < 2_000; index += 1) {
      const id = `scenario:lineage:${index}`;
      state.scenarios.push({
        id,
        name: `Lineage ${index}`,
        baseScenarioId,
        state: "archived",
        provenance,
      });
      baseScenarioId = id;
    }
    expect(collectProjectStateIssues(state)).toEqual([]);
  });

  it("rejects an IP address whose ownership crosses scenario boundaries", () => {
    const state = populatedState();
    state.scenarios.push({
      id: "scenario:other",
      name: "Other",
      state: "draft",
      provenance,
    });
    state.ipPrefixes.push({
      id: "prefix:other",
      scenarioId: "scenario:other",
      cidr: "192.0.2.0/24",
      provenance,
    });
    const address = state.ipAddresses[0];
    if (!address) throw new Error("Expected source IP address");
    state.ipAddresses[0] = { ...address, prefixId: "prefix:other" };
    expect(collectProjectStateIssues(state)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "state.ipAddresses[0].prefixId",
          message: "prefix belongs to another scenario than the interface device",
        }),
      ]),
    );
  });
});

describe("scenario lifecycle and honest summaries", () => {
  it("enforces lifecycle transitions and archives through a reversible put plan", () => {
    const state = populatedState();
    const created = currentState(
      commit(
        state,
        planCreateScenario(state, { id: "scenario:alternate", name: "Alternate" }, provenance),
      ),
    );
    expect(() =>
      planUpdateScenario(created, "baseline", { state: "approved" }, provenance),
    ).toThrow("cannot transition");
    const inReview = currentState(
      commit(created, planUpdateScenario(created, "baseline", { state: "in-review" }, provenance)),
    );
    const approved = currentState(
      commit(inReview, planUpdateScenario(inReview, "baseline", { state: "approved" }, provenance)),
    );
    const archive = planArchiveScenario(approved, "baseline", provenance);
    expect(archive).toEqual([
      expect.objectContaining({
        entityType: "scenario",
        entity: expect.objectContaining({ id: "baseline", state: "archived" }),
      }),
    ]);
    const archivedLedger = commit(approved, archive);
    const restored = revertTransaction(archivedLedger, "transaction:scenario-test", {
      transactionId: "transaction:scenario-test:restore-archive",
      actorId: "user:scenario-test",
      actorType: "human",
      occurredAt: "2026-07-14T20:03:00.000Z",
      expectedRevision: 1,
      reason: "Restore archived scenario",
    });
    expect(currentState(restored)).toEqual(approved);
    expect(() => planArchiveScenario(populatedState(), "baseline", provenance)).toThrow(
      "last non-archived",
    );
  });

  it("compares only durable record counts and status facts", () => {
    const state = populatedState();
    const plan = planCloneScenario(
      state,
      {
        sourceScenarioId: "baseline",
        target: { id: "scenario:alternate", name: "Alternate" },
      },
      cloneProvenance,
    );
    const next = currentState(commit(state, plan.commands));
    const baseline = summarizeScenario(next, "baseline");
    expect(baseline.entityCounts).toMatchObject({
      sites: 2,
      rfLinks: 1,
      rfDesigns: 1,
      rfCalculations: 1,
    });
    expect(baseline.rfCalculationStatuses.complete).toBe(1);
    expect(baseline.rfLinkLifecycleStates.proposed).toBe(1);

    const comparison = compareScenarioSummaries(next, "baseline", "scenario:alternate");
    expect(comparison.entityCountDeltas).toMatchObject({
      sites: 0,
      devices: 0,
      rfLinks: 0,
      rfDesigns: -1,
      rfCalculations: -1,
    });
    expect(comparison.rfCalculationStatusDeltas.complete).toBe(-1);
    expect(comparison).not.toHaveProperty("recommendedScenarioId");
  });
});
