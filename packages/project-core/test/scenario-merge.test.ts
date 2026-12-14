import { describe, expect, it } from "vitest";
import {
  assertProjectState,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  importProjectJson,
  type ProjectCommand,
  type ProjectLedger,
  type ProjectState,
  type Provenance,
  planCloneScenario,
  planCloneScenarioFromState,
  planMergeScenario,
  previewScenarioMerge,
  projectScenario,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  revertTransaction,
  rfDependencyFingerprint,
  sha256Checksum,
} from "../src/index.js";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing test fixture value");
  return value;
}

const NOW = "2026-07-14T20:00:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:scenario-test",
  recordedAt: NOW,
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

function write(ledger: ProjectLedger, commands: ProjectCommand[]) {
  return commitTransaction(ledger, commands, {
    transactionId: `tx:${ledger.transactions.length}`,
    actorId: provenance.actorId,
    actorType: "human",
    occurredAt: NOW,
    reason: "Review alternate design",
  });
}
function fixture() {
  const initial = createProjectLedger(populatedState());
  const plan = planCloneScenario(
    currentState(initial),
    { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
    provenance,
  );
  let ledger = write(initial, plan.commands);
  const source = required(currentState(ledger).scenarios.find((s) => s.id === "alternative"));
  ledger = write(ledger, [
    { type: "put-entity", entityType: "scenario", entity: { ...source, state: "approved" } },
  ]);
  return { ledger, ids: plan.idMap };
}
function apply(ledger: ProjectLedger) {
  const preview = previewScenarioMerge(ledger, "alternative", "baseline");
  return write(
    ledger,
    planMergeScenario(
      ledger,
      {
        sourceScenarioId: "alternative",
        targetScenarioId: "baseline",
        previewToken: preview.token,
      },
      provenance,
    ),
  );
}
describe("reviewed scenario merge", () => {
  it("rebinds edited topology to original identities, invalidates RF evidence, and undoes all effects", () => {
    let { ledger, ids } = fixture();
    const site = required(currentState(ledger).sites.find((s) => s.id === ids.sites["site:a"]));
    ledger = write(ledger, [
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...site, location: { ...site.location, latitude: 40.02 } },
      },
    ]);
    const before = currentState(ledger);
    const preview = previewScenarioMerge(ledger, "alternative", "baseline");
    expect(preview).toMatchObject({
      ready: true,
      conflicts: [],
      changes: [
        {
          action: "change",
          entityId: "site:a",
          fields: [{ path: "location.latitude", before: 40, after: 40.02 }],
        },
      ],
    });
    const merged = apply(ledger);
    expect(currentState(merged).sites.find((s) => s.id === "site:a")?.location.latitude).toBe(
      40.02,
    );
    expect(currentState(merged).rfCalculations[0]?.status).toBe("stale");
    expect(currentState(merged).rfDesigns[0]?.status).not.toBe("ready");
    expect(projectScenario(currentState(merged), "alternative")).toEqual(
      projectScenario(before, "alternative"),
    );
    const reverted = revertTransaction(merged, required(merged.transactions.at(-1)).id, {
      transactionId: "undo-merge",
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: NOW,
    });
    expect(currentState(reverted).sites).toEqual(before.sites);
    expect(currentState(reverted).rfCalculations).toEqual(before.rfCalculations);
    expect(currentState(reverted).rfDesigns).toEqual(before.rfDesigns);
  });
  it("adds sites, devices, interfaces, prefixes, addresses and links with consistent new foreign keys", () => {
    let { ledger, ids } = fixture();
    const state = currentState(ledger);
    ledger = write(ledger, [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          ...required(state.sites[0]),
          id: "new-site",
          scenarioId: "alternative",
          name: "New hill",
        },
      },
      {
        type: "put-entity",
        entityType: "device",
        entity: {
          ...required(state.devices[0]),
          id: "new-device",
          scenarioId: "alternative",
          siteId: "new-site",
        },
      },
      {
        type: "put-entity",
        entityType: "interface",
        entity: { ...required(state.interfaces[0]), id: "new-interface", deviceId: "new-device" },
      },
      {
        type: "put-entity",
        entityType: "ipPrefix",
        entity: {
          ...required(state.ipPrefixes[0]),
          id: "new-prefix",
          scenarioId: "alternative",
          cidr: "10.1.0.0/24",
        },
      },
      {
        type: "put-entity",
        entityType: "ipAddress",
        entity: {
          ...required(state.ipAddresses[0]),
          id: "new-address",
          interfaceId: "new-interface",
          prefixId: "new-prefix",
          address: "10.1.0.1",
        },
      },
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: {
          ...required(state.rfLinks[0]),
          id: "new-link",
          scenarioId: "alternative",
          name: "Hill backhaul",
          endpointA: {
            siteId: "new-site",
            deviceId: "new-device",
            interfaceId: "new-interface",
            antennaHeightM: 20,
          },
          endpointB: { siteId: required(ids.sites["site:a"]), antennaHeightM: 20 },
        },
      },
    ]);
    const preview = previewScenarioMerge(ledger, "alternative", "baseline");
    expect(preview.conflicts).toEqual([]);
    expect(preview.changes).toHaveLength(6);
    const merged = apply(importProjectJson(exportProjectJson(ledger)));
    const destination = projectScenario(currentState(merged), "baseline").state;
    const link = required(destination.rfLinks.find((l) => l.name === "Hill backhaul"));
    expect(link.endpointB.siteId).toBe("site:a");
    expect(destination.devices.find((d) => d.id === link.endpointA.deviceId)?.siteId).toBe(
      link.endpointA.siteId,
    );
    expect(destination.interfaces.find((i) => i.id === link.endpointA.interfaceId)?.deviceId).toBe(
      link.endpointA.deviceId,
    );
    expect(
      destination.ipAddresses.find((a) => a.interfaceId === link.endpointA.interfaceId)?.prefixId,
    ).toBe(destination.ipPrefixes.find((p) => p.cidr === "10.1.0.0/24")?.id);
  });
  it("removes a whole dependent topology chain without dangling references and preserves the alternative", () => {
    const state = populatedState();
    state.rfDesigns = [];
    state.rfCalculations = [];
    const plan = planCloneScenario(
      state,
      { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
      provenance,
    );
    let ledger = write(createProjectLedger(state), plan.commands);
    const source = required(currentState(ledger).scenarios.find((s) => s.id === "alternative"));
    const projected = projectScenario(currentState(ledger), "alternative").state;
    ledger = write(ledger, [
      ...(
        [
          ["rfLink", projected.rfLinks],
          ["ipAddress", projected.ipAddresses],
          ["interface", projected.interfaces],
          ["device", projected.devices],
          ["ipPrefix", projected.ipPrefixes],
          ["site", projected.sites],
        ] as const
      ).flatMap(([entityType, entities]) =>
        entities.map((e) => ({ type: "delete-entity" as const, entityType, entityId: e.id })),
      ),
      { type: "put-entity", entityType: "scenario", entity: { ...source, state: "approved" } },
    ]);
    expect(previewScenarioMerge(ledger, "alternative", "baseline").conflicts).toEqual([]);
    expect(projectScenario(currentState(apply(ledger)), "baseline").state.sites).toHaveLength(0);
  });
  it("blocks divergent destination edits, even when a different field changed, and stale preview tokens", () => {
    let { ledger, ids } = fixture();
    const site = required(currentState(ledger).sites.find((s) => s.id === ids.sites["site:a"]));
    ledger = write(ledger, [
      { type: "put-entity", entityType: "site", entity: { ...site, name: "Alternate name" } },
    ]);
    const preview = previewScenarioMerge(ledger, "alternative", "baseline");
    const destination = required(currentState(ledger).sites.find((s) => s.id === "site:a"));
    ledger = write(ledger, [
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...destination, notes: "Changed independently" },
      },
    ]);
    expect(previewScenarioMerge(ledger, "alternative", "baseline").conflicts[0]).toContain(
      "destination changed",
    );
    expect(() =>
      planMergeScenario(
        ledger,
        {
          sourceScenarioId: "alternative",
          targetScenarioId: "baseline",
          previewToken: preview.token,
        },
        provenance,
      ),
    ).toThrow("changed after this preview");
  });
  it("refuses removing links with durable destination RF evidence", () => {
    let { ledger, ids } = fixture();
    ledger = write(ledger, [
      { type: "delete-entity", entityType: "rfLink", entityId: required(ids.rfLinks["link:a-b"]) },
    ]);
    expect(previewScenarioMerge(ledger, "alternative", "baseline").conflicts[0]).toContain(
      "Retire this link",
    );
    expect(() => apply(ledger)).toThrow("recorded RF evidence");
  });
  it("requires approval and a provable clone transaction, including after portable round-trip", () => {
    let { ledger, ids } = fixture();
    const site = required(currentState(ledger).sites.find((s) => s.id === ids.sites["site:a"]));
    const source = required(currentState(ledger).scenarios.find((s) => s.id === "alternative"));
    ledger = write(ledger, [
      { type: "put-entity", entityType: "site", entity: { ...site, name: "New name" } },
      { type: "put-entity", entityType: "scenario", entity: { ...source, state: "draft" } },
    ]);
    expect(previewScenarioMerge(ledger, "alternative", "baseline").ready).toBe(false);
    expect(() => apply(ledger)).toThrow("Approve the alternative");
    const withoutHistory = createProjectLedger(currentState(ledger));
    expect(previewScenarioMerge(withoutHistory, "alternative", "baseline").conflicts[0]).toContain(
      "no verifiable fork",
    );
    expect(currentSnapshot(ledger).revision).toBe(3);
  });
  it("preserves independent edits to destination records untouched by the alternative", () => {
    let { ledger, ids } = fixture();
    const sourceSite = required(
      currentState(ledger).sites.find((s) => s.id === ids.sites["site:a"]),
    );
    const otherSite = required(currentState(ledger).sites.find((s) => s.id === "site:b"));
    ledger = write(ledger, [
      { type: "put-entity", entityType: "site", entity: { ...sourceSite, name: "Reviewed hill" } },
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...otherSite, notes: "Keep this independent update" },
      },
    ]);
    expect(previewScenarioMerge(ledger, "alternative", "baseline").ready).toBe(true);
    expect(currentState(apply(ledger)).sites.find((s) => s.id === "site:b")?.notes).toBe(
      "Keep this independent update",
    );
  });
  it("proves legacy ordinary clones without a manifest from their retained creation transaction", () => {
    const state = populatedState();
    const plan = planCloneScenario(
      state,
      { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
      provenance,
    );
    const command = plan.commands[0];
    if (command?.type !== "put-entity" || command.entityType !== "scenario")
      throw new Error("Missing clone scenario");
    delete (command.entity as { forkManifest?: unknown }).forkManifest;
    let ledger = write(createProjectLedger(state), plan.commands);
    const source = required(currentState(ledger).scenarios.find((s) => s.id === "alternative"));
    const site = required(
      currentState(ledger).sites.find((s) => s.id === plan.idMap.sites["site:a"]),
    );
    ledger = write(ledger, [
      { type: "put-entity", entityType: "scenario", entity: { ...source, state: "approved" } },
      { type: "put-entity", entityType: "site", entity: { ...site, name: "Legacy alternative" } },
    ]);
    expect(
      previewScenarioMerge(importProjectJson(exportProjectJson(ledger)), "alternative", "baseline")
        .ready,
    ).toBe(true);
  });
  it("rejects historical restores whose source differs from the destination at creation", () => {
    const historical = populatedState();
    const current = populatedState();
    required(current.sites[0]).name = "Newer source";
    const plan = planCloneScenarioFromState(
      current,
      historical,
      {
        sourceScenarioId: "baseline",
        target: { id: "alternative", name: "Restored historical work" },
      },
      provenance,
    );
    const ledger = write(createProjectLedger(current), plan.commands);
    expect(previewScenarioMerge(ledger, "alternative", "baseline").conflicts[0]).toContain(
      "does not prove an exact fork",
    );
  });
  it("reviews against the current clone incarnation after undo and reusing its scenario ID", () => {
    const initial = createProjectLedger(populatedState());
    const firstClone = planCloneScenario(
      currentState(initial),
      { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
      provenance,
    );
    let ledger = write(initial, firstClone.commands);
    ledger = revertTransaction(ledger, required(ledger.transactions.at(-1)).id, {
      transactionId: "undo-first-clone",
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: NOW,
    });
    const original = required(currentState(ledger).sites.find((s) => s.id === "site:a"));
    ledger = write(ledger, [
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...original, location: { ...original.location, latitude: 41 } },
      },
    ]);
    const currentClone = planCloneScenario(
      currentState(ledger),
      { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
      provenance,
    );
    ledger = write(ledger, currentClone.commands);
    const state = currentState(ledger);
    const source = required(state.scenarios.find((s) => s.id === "alternative"));
    const a = required(state.sites.find((s) => s.id === currentClone.idMap.sites["site:a"]));
    const b = required(state.sites.find((s) => s.id === currentClone.idMap.sites["site:b"]));
    ledger = write(ledger, [
      { type: "put-entity", entityType: "scenario", entity: { ...source, state: "approved" } },
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...a, location: { ...a.location, latitude: 40 } },
      },
      { type: "put-entity", entityType: "site", entity: { ...b, name: "Reviewed Bravo" } },
    ]);
    const preview = previewScenarioMerge(ledger, "alternative", "baseline");
    expect(preview.ready).toBe(true);
    expect(preview.changes.map((change) => change.entityId)).toEqual(["site:a", "site:b"]);
    expect(preview.changes[0]?.fields).toEqual([
      { path: "location.latitude", before: 41, after: 40 },
    ]);
    const merged = currentState(apply(ledger));
    expect(merged.sites.find((site) => site.id === "site:a")?.location.latitude).toBe(40);
    expect(merged.sites.find((site) => site.id === "site:b")?.name).toBe("Reviewed Bravo");
  });
  it.each([
    "toString",
    "__proto__",
    "constructor",
  ])("treats valid prototype-like ID %s as a new identity and rewrites its references", (id) => {
    let { ledger } = fixture();
    ledger = write(ledger, [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          id,
          scenarioId: "alternative",
          name: "New hill",
          location: { latitude: 40.2, longitude: -105 },
          tags: [],
          provenance,
        },
      },
      {
        type: "put-entity",
        entityType: "device",
        entity: {
          id: `device-for-${id}`,
          scenarioId: "alternative",
          name: "Hill radio",
          siteId: id,
          role: "radio",
          provenance,
        },
      },
    ]);
    const roundTripped = importProjectJson(exportProjectJson(ledger));
    const preview = previewScenarioMerge(roundTripped, "alternative", "baseline");
    expect(preview.conflicts).toEqual([]);
    expect(preview.ready).toBe(true);
    expect(preview.changes).toHaveLength(2);
    expect(
      preview.changes.every(
        (change) =>
          typeof change.entityId === "string" && change.entityId.startsWith("scenario-merge:"),
      ),
    ).toBe(true);
    const destination = projectScenario(currentState(apply(roundTripped)), "baseline").state;
    const site = required(destination.sites.find((site) => site.name === "New hill"));
    expect(destination.devices.find((device) => device.name === "Hill radio")?.siteId).toBe(
      site.id,
    );
    expect(site.id).not.toBe(id);
  });
});
