import { describe, expect, it } from "vitest";
import {
  type ComparedScenarioRecord,
  commitTransaction,
  compareScenarioRecords,
  createEmptyProject,
  createProjectLedger,
  currentState,
  exportProjectJson,
  importProjectJson,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_SCHEMA_VERSION,
  type ProjectCommand,
  type ProjectState,
  type Provenance,
  planCloneScenario,
  planCloneScenarioFromState,
  planCreateScenario,
  type Scenario,
  type ScenarioRecordComparison,
} from "../src/index.js";

const NOW = "2026-08-11T12:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:compare-test", recordedAt: NOW };

let transactionCounter = 0;

function apply(state: ProjectState, commands: readonly ProjectCommand[]): ProjectState {
  transactionCounter += 1;
  return currentState(
    commitTransaction(createProjectLedger(state), commands, {
      transactionId: `transaction:compare:${transactionCounter}`,
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: 0,
      reason: "Scenario comparison fixture",
    }),
  );
}

/** Two sites, one radio each, and one link between them, all owned by `scenarioId`. */
function topologyCommands(scenarioId: string, suffix: string, names = ["Alpha", "Bravo"]) {
  const siteA = `site:${suffix}:a`;
  const siteB = `site:${suffix}:b`;
  const [nameA, nameB] = names;
  return [
    {
      type: "put-entity" as const,
      entityType: "site" as const,
      entity: {
        id: siteA,
        scenarioId,
        name: nameA as string,
        location: { latitude: 40, longitude: -105 },
        tags: [],
        provenance,
      },
    },
    {
      type: "put-entity" as const,
      entityType: "site" as const,
      entity: {
        id: siteB,
        scenarioId,
        name: nameB as string,
        location: { latitude: 40.1, longitude: -104.9 },
        tags: [],
        provenance,
      },
    },
    {
      type: "put-entity" as const,
      entityType: "device" as const,
      entity: {
        id: `device:${suffix}:a`,
        scenarioId,
        siteId: siteA,
        name: "Radio",
        role: "radio" as const,
        provenance,
      },
    },
    {
      type: "put-entity" as const,
      entityType: "rfLink" as const,
      entity: {
        id: `link:${suffix}`,
        scenarioId,
        name: "Alpha to Bravo",
        kind: "ptp" as const,
        endpointA: { siteId: siteA, antennaHeightM: 20 },
        endpointB: { siteId: siteB, antennaHeightM: 25 },
        frequencyMHz: 11_000,
        channelWidthMHz: 40,
        state: "proposed" as const,
        provenance,
      },
    },
  ];
}

function baselineProject(projectId = "project:compare"): ProjectState {
  const empty = createEmptyProject({
    projectId,
    name: "Comparison",
    createdAt: NOW,
    actorId: provenance.actorId,
  });
  return apply(empty, topologyCommands("baseline", "base"));
}

function clone(state: ProjectState, sourceScenarioId: string, id: string, name: string) {
  return apply(
    state,
    planCloneScenario(state, { sourceScenarioId, target: { id, name } }, provenance).commands,
  );
}

function entriesFor(
  comparison: ScenarioRecordComparison,
  recordType: ComparedScenarioRecord["recordType"],
): ComparedScenarioRecord[] {
  return comparison.records.filter((record) => record.recordType === recordType);
}

/**
 * The comparison must account for every record exactly once. This is the invariant that makes
 * "never silently overwrite a duplicate match key" checkable: if any record were dropped or
 * collapsed into another record's entry, the accounting below would not balance.
 */
function assertAccountsForEveryRecord(
  state: ProjectState,
  comparison: ScenarioRecordComparison,
  expectComplete = true,
) {
  if (expectComplete) expect(comparison.truncated).toBe(false);
  for (const record of comparison.records) {
    if (record.disposition === "ambiguous") expect(record.fields).toEqual([]);
  }
  const owned = (scenarioId: string) => [
    ...state.sites.filter((site) => site.scenarioId === scenarioId).map(({ id }) => id),
    ...state.devices.filter((device) => device.scenarioId === scenarioId).map(({ id }) => id),
    ...state.rfLinks.filter((link) => link.scenarioId === scenarioId).map(({ id }) => id),
  ];
  const reported = (side: "leftIds" | "rightIds") =>
    comparison.records.flatMap((record) => record[side]);
  for (const [side, scenarioId] of [
    ["leftIds", comparison.leftScenarioId],
    ["rightIds", comparison.rightScenarioId],
  ] as const) {
    const ids = reported(side);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(owned(scenarioId).sort());
  }
}

describe("scenario record identity", () => {
  it("matches sibling clones through their common ancestor after both re-minted every ID", () => {
    // Two alternatives cloned from the same baseline share no entity IDs at all. Without ancestor
    // resolution an engineer comparing them would see every record as both added and removed.
    const withSiblings = clone(
      clone(baselineProject(), "baseline", "design-a", "Design A"),
      "baseline",
      "design-b",
      "Design B",
    );
    const comparison = compareScenarioRecords(withSiblings, "design-a", "design-b");
    expect(comparison.counts).toEqual({ matched: 4, added: 0, removed: 0, ambiguous: 0 });
    expect(comparison.records.every(({ identitySource }) => identitySource === "lineage")).toBe(
      true,
    );
    assertAccountsForEveryRecord(withSiblings, comparison);
  });

  it("matches a grandchild clone to the baseline it descends from", () => {
    // Clone IDs are minted from the immediate source, so a two-generation chain only resolves if
    // identity is walked all the way to the root instead of one step.
    const generations = clone(
      clone(baselineProject(), "baseline", "design-a", "Design A"),
      "design-a",
      "design-a2",
      "Design A2",
    );
    const comparison = compareScenarioRecords(generations, "baseline", "design-a2");
    expect(comparison.counts).toEqual({ matched: 4, added: 0, removed: 0, ambiguous: 0 });
    assertAccountsForEveryRecord(generations, comparison);
  });

  it("matches independently imported scenarios that share no lineage by natural key", () => {
    // Untagged imports produce unrelated IDs for the same physical sites. Lineage cannot help, so
    // the natural key has to carry the match or the comparison is useless for imported work.
    const base = baselineProject();
    const imported = apply(base, [
      ...planCreateScenario(base, { id: "imported", name: "Imported" }, provenance),
      ...topologyCommands("imported", "import"),
    ]);
    const comparison = compareScenarioRecords(imported, "baseline", "imported");
    expect(comparison.counts).toEqual({ matched: 4, added: 0, removed: 0, ambiguous: 0 });
    expect(comparison.records.every(({ identitySource }) => identitySource === "natural-key")).toBe(
      true,
    );
    assertAccountsForEveryRecord(imported, comparison);
  });

  it("reports duplicate names as ambiguous instead of choosing one of them", () => {
    // Two sites with the same name are legal. Matching by name would silently overwrite one of
    // them and hide a real record from the engineer, so both candidates must be surfaced.
    const base = baselineProject();
    const withDuplicate = apply(base, [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          id: "site:base:duplicate",
          scenarioId: "baseline",
          name: "Alpha",
          location: { latitude: 41, longitude: -106 },
          tags: [],
          provenance,
        },
      },
      ...planCreateScenario(base, { id: "imported", name: "Imported" }, provenance),
      ...topologyCommands("imported", "import"),
    ]);
    const comparison = compareScenarioRecords(withDuplicate, "baseline", "imported");
    const ambiguousSites = entriesFor(comparison, "site").filter(
      ({ disposition }) => disposition === "ambiguous",
    );
    expect(ambiguousSites).toHaveLength(1);
    expect(ambiguousSites[0]).toMatchObject({
      leftIds: expect.arrayContaining(["site:base:a", "site:base:duplicate"]),
      rightIds: ["site:import:a"],
      ambiguityReason: expect.stringContaining("natural key"),
    });
    assertAccountsForEveryRecord(withDuplicate, comparison);
  });

  it("refuses to identify records that hang off an ambiguous site", () => {
    // A device is only identifiable through its site. When the site is ambiguous, calling the
    // device added or removed would be a fabricated conclusion, so it is reported as ambiguous.
    const base = baselineProject();
    const withDuplicate = apply(base, [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          id: "site:base:duplicate",
          scenarioId: "baseline",
          name: "Alpha",
          location: { latitude: 41, longitude: -106 },
          tags: [],
          provenance,
        },
      },
      ...planCreateScenario(base, { id: "imported", name: "Imported" }, provenance),
      ...topologyCommands("imported", "import"),
    ]);
    const comparison = compareScenarioRecords(withDuplicate, "baseline", "imported");
    const devices = entriesFor(comparison, "device");
    expect(devices.every(({ disposition }) => disposition === "ambiguous")).toBe(true);
    expect(devices[0]?.ambiguityReason).toContain("site");
    assertAccountsForEveryRecord(withDuplicate, comparison);
  });

  it("keeps parallel links on one endpoint pair distinct instead of collapsing them", () => {
    // Two links between the same two sites (for example a licensed and an unlicensed path) are a
    // normal design. Keying links on the endpoint pair alone would report one and lose the other.
    const base = baselineProject();
    const parallel = (scenarioId: string, suffix: string) => ({
      type: "put-entity" as const,
      entityType: "rfLink" as const,
      entity: {
        id: `link:${suffix}:parallel`,
        scenarioId,
        name: "Alpha to Bravo backup",
        kind: "ptp" as const,
        endpointA: { siteId: `site:${suffix}:a`, antennaHeightM: 30 },
        endpointB: { siteId: `site:${suffix}:b`, antennaHeightM: 35 },
        frequencyMHz: 18_000,
        channelWidthMHz: 40,
        state: "proposed" as const,
        provenance,
      },
    });
    const withParallel = apply(base, [
      parallel("baseline", "base"),
      ...planCreateScenario(base, { id: "imported", name: "Imported" }, provenance),
      ...topologyCommands("imported", "import"),
      parallel("imported", "import"),
    ]);
    const comparison = compareScenarioRecords(withParallel, "baseline", "imported");
    const links = entriesFor(comparison, "rfLink");
    expect(links).toHaveLength(2);
    expect(links.every(({ disposition }) => disposition === "matched")).toBe(true);
    expect(links.map(({ leftIds }) => leftIds.length)).toEqual([1, 1]);
    assertAccountsForEveryRecord(withParallel, comparison);
  });

  it("reports records that exist on only one side as added or removed", () => {
    const withExtra = apply(clone(baselineProject(), "baseline", "design-a", "Design A"), [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          id: "site:base:new",
          scenarioId: "baseline",
          name: "Charlie",
          location: { latitude: 42, longitude: -107 },
          tags: [],
          provenance,
        },
      },
    ]);
    const comparison = compareScenarioRecords(withExtra, "baseline", "design-a");
    expect(comparison.counts).toMatchObject({ matched: 4, removed: 1, added: 0, ambiguous: 0 });
    expect(comparison.records.find(({ disposition }) => disposition === "removed")).toMatchObject({
      label: "Charlie",
      leftIds: ["site:base:new"],
      rightIds: [],
    });
    assertAccountsForEveryRecord(withExtra, comparison);
  });

  it("keeps composite natural keys unambiguous when names contain the key delimiter", () => {
    // Names are operator text and may contain any character, including whatever separator the key
    // encoding uses. Joining parts with a delimiter would let "site a + device b|dev" compose to
    // the same key as "site a|b + device dev" and report two unrelated records as one matched
    // pair — a silently wrong answer, which is worse than reporting them separately.
    const empty = createEmptyProject({
      projectId: "project:delimiter",
      name: "Delimiter",
      createdAt: NOW,
      actorId: provenance.actorId,
    });
    const site = (scenarioId: string, suffix: string, name: string, latitude: number) => ({
      type: "put-entity" as const,
      entityType: "site" as const,
      entity: {
        id: `site:${suffix}:${name}`,
        scenarioId,
        name,
        location: { latitude, longitude: -105 },
        tags: [],
        provenance,
      },
    });
    const sides = ["baseline", "imported"] as const;
    const commands = [
      ...planCreateScenario(empty, { id: "imported", name: "Imported" }, provenance),
      ...sides.flatMap((scenarioId, index) => [
        site(scenarioId, String(index), "a", 40),
        site(scenarioId, String(index), "a|b", 41),
        site(scenarioId, String(index), "b", 42),
        site(scenarioId, String(index), "b|c", 43),
      ]),
      {
        type: "put-entity" as const,
        entityType: "device" as const,
        entity: {
          id: "device:left",
          scenarioId: "baseline",
          siteId: "site:0:a",
          name: "b|dev",
          role: "radio" as const,
          provenance,
        },
      },
      {
        type: "put-entity" as const,
        entityType: "device" as const,
        entity: {
          id: "device:right",
          scenarioId: "imported",
          siteId: "site:1:a|b",
          name: "dev",
          role: "radio" as const,
          provenance,
        },
      },
      {
        type: "put-entity" as const,
        entityType: "rfLink" as const,
        entity: {
          id: "link:left",
          scenarioId: "baseline",
          name: "d",
          kind: "ptp" as const,
          endpointA: { siteId: "site:0:a", antennaHeightM: 20 },
          endpointB: { siteId: "site:0:b|c", antennaHeightM: 25 },
          frequencyMHz: 11_000,
          channelWidthMHz: 40,
          state: "proposed" as const,
          provenance,
        },
      },
      {
        type: "put-entity" as const,
        entityType: "rfLink" as const,
        entity: {
          id: "link:right",
          scenarioId: "imported",
          name: "c|d",
          kind: "ptp" as const,
          endpointA: { siteId: "site:1:a", antennaHeightM: 20 },
          endpointB: { siteId: "site:1:b", antennaHeightM: 25 },
          frequencyMHz: 11_000,
          channelWidthMHz: 40,
          state: "proposed" as const,
          provenance,
        },
      },
    ];
    const state = apply(empty, commands);

    const comparison = compareScenarioRecords(state, "baseline", "imported");
    // All four sites carry the same names on both sides and must still match.
    expect(
      entriesFor(comparison, "site").every(({ disposition }) => disposition === "matched"),
    ).toBe(true);
    for (const recordType of ["device", "rfLink"] as const) {
      const entries = entriesFor(comparison, recordType);
      expect(entries).toHaveLength(2);
      expect(entries.map(({ disposition }) => disposition).sort()).toEqual(["added", "removed"]);
    }
    assertAccountsForEveryRecord(state, comparison);
  });

  it("bounds the entry list without losing any record from the counts", () => {
    // A very large scenario pair must still answer. Truncation is explicit and the counts continue
    // to describe every record, so a caller can never mistake a bounded list for the whole story.
    const withSiblings = clone(
      clone(baselineProject(), "baseline", "design-a", "Design A"),
      "baseline",
      "design-b",
      "Design B",
    );
    const comparison = compareScenarioRecords(withSiblings, "design-a", "design-b", {
      maxRecords: 2,
    });
    expect(comparison.records).toHaveLength(2);
    expect(comparison.truncated).toBe(true);
    expect(comparison.totalRecordCount).toBe(4);
    expect(comparison.counts).toEqual({ matched: 4, added: 0, removed: 0, ambiguous: 0 });
    expect(comparison.limitation).toContain("bounded");

    const bulk = apply(
      baselineProject(),
      Array.from({ length: 30 }, (_, index) => ({
        type: "put-entity" as const,
        entityType: "site" as const,
        entity: {
          id: `site:bulk:${index}`,
          scenarioId: "baseline",
          name: `Bulk ${index}`,
          location: { latitude: 40 + index / 100, longitude: -105 },
          tags: [],
          provenance,
        },
      })),
    );
    const byBytes = compareScenarioRecords(
      clone(clone(bulk, "baseline", "bulk-a", "Bulk A"), "baseline", "bulk-b", "Bulk B"),
      "bulk-a",
      "bulk-b",
      { maxSerializedBytes: 1_024 },
    );
    expect(byBytes.truncated).toBe(true);
    expect(byBytes.records.length).toBeLessThan(byBytes.totalRecordCount);
    expect(byBytes.counts.matched).toBe(34);
    expect(() =>
      compareScenarioRecords(withSiblings, "design-a", "design-b", { maxRecords: 0 }),
    ).toThrow("maxRecords");
  });

  it("rejects comparing a scenario with itself", () => {
    expect(() => compareScenarioRecords(baselineProject(), "baseline", "baseline")).toThrow(
      "two different scenarios",
    );
  });
});

/** Restores `sourceScenarioId` from `sourceState` into a project that no longer contains it. */
function restoreInto(current: ProjectState, sourceState: ProjectState, id: string, name: string) {
  return apply(
    current,
    planCloneScenarioFromState(
      current,
      sourceState,
      { sourceScenarioId: "baseline", target: { id, name } },
      provenance,
    ).commands,
  );
}

function withoutForkManifests(state: ProjectState): ProjectState {
  return {
    ...state,
    scenarios: state.scenarios.map(({ forkManifest: _forkManifest, ...scenario }) => scenario),
  };
}

describe("fork manifests for scenarios whose source is gone", () => {
  const archivedSource = () => baselineProject("project:restore");
  const liveProject = () =>
    createEmptyProject({
      projectId: "project:restore",
      name: "Comparison",
      createdAt: NOW,
      actorId: provenance.actorId,
      scenarioId: "live",
    });

  it("persists clone identity for ordinary and restored alternatives", () => {
    // Both forms retain explicit identity; ordinary clones additionally retain baseScenarioId.
    const ordinary = clone(baselineProject(), "baseline", "design-a", "Design A");
    expect(ordinary.scenarios.find(({ id }) => id === "design-a")).toHaveProperty("forkManifest");

    const restored = restoreInto(liveProject(), archivedSource(), "restored-a", "Restored A");
    const scenario = restored.scenarios.find(({ id }) => id === "restored-a") as Scenario;
    expect(scenario.baseScenarioId).toBeUndefined();
    expect(scenario.forkManifest?.sourceScenarioId).toBe("baseline");
    expect(Object.values(scenario.forkManifest?.sites ?? {})).toEqual(
      expect.arrayContaining(["site:base:a", "site:base:b"]),
    );
  });

  it("matches two restores of a deleted scenario even after one of them was renamed", () => {
    // Renaming breaks the natural key, and the source scenario no longer exists to recompute clone
    // IDs from. The recorded manifest is the only remaining evidence that these are one record.
    const source = archivedSource();
    const both = restoreInto(
      restoreInto(liveProject(), source, "restored-a", "Restored A"),
      source,
      "restored-b",
      "Restored B",
    );
    const renamedSite = both.sites.find(
      (site) => site.scenarioId === "restored-b" && site.name === "Alpha",
    );
    if (!renamedSite) throw new Error("Expected a restored site to rename");
    const renamed = apply(both, [
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...renamedSite, name: "Alpha (relocated)" },
      },
    ]);

    const comparison = compareScenarioRecords(renamed, "restored-a", "restored-b");
    const site = entriesFor(comparison, "site").find(({ label }) => label === "Alpha");
    expect(site).toMatchObject({ disposition: "matched", identitySource: "lineage" });
    assertAccountsForEveryRecord(renamed, comparison);

    const withoutManifests = compareScenarioRecords(
      withoutForkManifests(renamed),
      "restored-a",
      "restored-b",
    );
    expect(withoutManifests.counts.matched).toBeLessThan(comparison.counts.matched);
  });
});

describe("fork manifest forward migration", () => {
  const legacyLedger = (schemaVersion: number, formatVersion: number) => {
    const state = createEmptyProject({
      projectId: "project:legacy-manifest",
      name: "Legacy",
      createdAt: NOW,
      actorId: provenance.actorId,
    });
    const ledger = createProjectLedger(state);
    if (schemaVersion === PROJECT_SCHEMA_VERSION) return ledger;
    return {
      ...ledger,
      format: PORTABLE_FORMAT,
      formatVersion,
      snapshots: ledger.snapshots.map((snapshot) => ({
        ...snapshot,
        state: { ...snapshot.state, schemaVersion, equipment: [] },
      })),
    };
  };

  it("loads schema-one, schema-two, and manifest-free schema-three ledgers unchanged", () => {
    // The manifest is an optional additive field: every project written before it existed must
    // still load without a schema version bump or a rewrite of historical snapshots.
    for (const [schemaVersion, formatVersion] of [
      [1, 2],
      [2, 3],
      [PROJECT_SCHEMA_VERSION, PORTABLE_FORMAT_VERSION],
    ] as const) {
      const imported = importProjectJson(
        JSON.stringify(legacyLedger(schemaVersion, formatVersion)),
      );
      const state = currentState(imported);
      expect(state.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
      expect(state.scenarios.every((scenario) => scenario.forkManifest === undefined)).toBe(true);
    }
  });

  it("round-trips a persisted manifest through export and import", () => {
    const restored = restoreInto(
      createEmptyProject({
        projectId: "project:restore",
        name: "Comparison",
        createdAt: NOW,
        actorId: provenance.actorId,
        scenarioId: "live",
      }),
      baselineProject("project:restore"),
      "restored-a",
      "Restored A",
    );
    const ledger = createProjectLedger(restored);
    const reimported = currentState(importProjectJson(exportProjectJson(ledger)));
    expect(reimported.scenarios.find(({ id }) => id === "restored-a")?.forkManifest).toEqual(
      restored.scenarios.find(({ id }) => id === "restored-a")?.forkManifest,
    );
  });
});

describe("stored scenario field differences", () => {
  it("exposes operational fields that view-only comparison used to hide", () => {
    let state = clone(baselineProject(), "baseline", "alternative", "Alternative");
    const site = state.sites.find((record) => record.scenarioId === "alternative");
    const device = state.devices.find((record) => record.scenarioId === "alternative");
    const link = state.rfLinks.find((record) => record.scenarioId === "alternative");
    if (!site || !device || !link) throw new Error("Missing clone fixture");
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          ...site,
          address: "1 Ridge Road",
          notes: "Survey required",
          tags: ["survey-pending"],
        },
      },
      {
        type: "put-entity",
        entityType: "device",
        entity: { ...device, firmwareVersion: "2.0", assetTag: "RAD-1", notes: "Install spare" },
      },
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: {
          ...link,
          endpointA: {
            ...link.endpointA,
            antennaHeightM: 32,
            azimuthDeg: 125,
            mechanicalTiltDeg: -2,
          },
          txPowerDbm: 18,
          targetAvailabilityPercent: 99.99,
          polarization: "vertical",
        },
      },
    ]);
    const comparison = compareScenarioRecords(state, "baseline", "alternative");
    expect(
      entriesFor(comparison, "site").flatMap((record) => record.fields.map((field) => field.path)),
    ).toEqual(["address", "notes", "tags"]);
    expect(entriesFor(comparison, "device")[0]?.fields.map((field) => field.path)).toEqual([
      "assetTag",
      "firmwareVersion",
      "notes",
    ]);
    expect(entriesFor(comparison, "rfLink")[0]?.fields).toEqual([
      { path: "endpointA.antennaHeightM", before: 20, after: 32 },
      { path: "endpointA.azimuthDeg", before: null, after: 125 },
      { path: "endpointA.mechanicalTiltDeg", before: null, after: -2 },
      { path: "polarization", before: null, after: "vertical" },
      { path: "targetAvailabilityPercent", before: null, after: 99.99 },
      { path: "txPowerDbm", before: null, after: 18 },
    ]);
  });

  it("normalizes cloned topology references through multiple generations without hiding a real endpoint reassignment", () => {
    let state = baselineProject();
    const link = state.rfLinks[0];
    if (!link) throw new Error("Missing link");
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "interface",
        entity: {
          id: "radio-port",
          deviceId: "device:base:a",
          name: "Wireless",
          kind: "wireless",
          vlanIds: [],
          provenance,
        },
      },
      {
        type: "put-entity",
        entityType: "interface",
        entity: {
          id: "spare-port",
          deviceId: "device:base:a",
          name: "Wireless",
          kind: "wireless",
          vlanIds: [],
          provenance,
        },
      },
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: {
          ...link,
          endpointA: { ...link.endpointA, deviceId: "device:base:a", interfaceId: "radio-port" },
        },
      },
    ]);
    state = clone(
      clone(clone(state, "baseline", "a", "A"), "baseline", "b", "B"),
      "a",
      "grandchild",
      "Grandchild",
    );
    expect(
      compareScenarioRecords(state, "grandchild", "b").records.every(
        (record) => record.fields.length === 0,
      ),
    ).toBe(true);
    const changed = state.rfLinks.find((record) => record.scenarioId === "grandchild");
    const scenario = state.scenarios.find((record) => record.id === "grandchild");
    const a = state.scenarios.find((record) => record.id === "a");
    const aSpare = Object.entries(a?.forkManifest?.interfaces ?? {}).find(
      ([, id]) => id === "spare-port",
    )?.[0];
    const spare = Object.entries(scenario?.forkManifest?.interfaces ?? {}).find(
      ([, id]) => id === aSpare,
    )?.[0];
    if (!changed || !spare) throw new Error("Missing cloned port");
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: { ...changed, endpointA: { ...changed.endpointA, interfaceId: spare } },
      },
    ]);
    const fields = entriesFor(compareScenarioRecords(state, "b", "grandchild"), "rfLink")[0]
      ?.fields;
    expect(fields).toEqual([
      {
        path: "endpointA.interfaceId",
        before: state.rfLinks.find((record) => record.scenarioId === "b")?.endpointA.interfaceId,
        after: spare,
      },
    ]);
  });

  it("keeps content and references separate when different entity types share the same ID", () => {
    let state = baselineProject();
    const site = state.sites[0];
    const device = state.devices[0];
    const link = state.rfLinks[0];
    if (!site || !device || !link) throw new Error("Missing fixture");
    state = apply(state, [
      { type: "delete-entity", entityType: "device", entityId: device.id },
      { type: "delete-entity", entityType: "rfLink", entityId: link.id },
      { type: "put-entity", entityType: "device", entity: { ...device, id: site.id } },
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: { ...link, id: site.id, endpointA: { ...link.endpointA, deviceId: site.id } },
      },
    ]);
    state = clone(state, "baseline", "alternative", "Alternative");
    expect(
      compareScenarioRecords(state, "baseline", "alternative").records.every(
        (record) => record.fields.length === 0,
      ),
    ).toBe(true);
    const alternativeSite = state.sites.find((record) => record.scenarioId === "alternative");
    const alternativeDevice = state.devices.find((record) => record.scenarioId === "alternative");
    const alternativeLink = state.rfLinks.find((record) => record.scenarioId === "alternative");
    if (!alternativeSite || !alternativeDevice || !alternativeLink)
      throw new Error("Missing clone");
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "site",
        entity: { ...alternativeSite, notes: "Survey the site" },
      },
      {
        type: "put-entity",
        entityType: "device",
        entity: { ...alternativeDevice, firmwareVersion: "2.0" },
      },
      { type: "put-entity", entityType: "rfLink", entity: { ...alternativeLink, txPowerDbm: 12 } },
    ]);
    const comparison = compareScenarioRecords(state, "baseline", "alternative");
    expect(entriesFor(comparison, "site").flatMap((record) => record.fields)).toEqual([
      { path: "notes", before: null, after: "Survey the site" },
    ]);
    expect(entriesFor(comparison, "device")[0]?.fields).toEqual([
      { path: "firmwareVersion", before: null, after: "2.0" },
    ]);
    expect(entriesFor(comparison, "rfLink")[0]?.fields).toEqual([
      { path: "txPowerDbm", before: null, after: 12 },
    ]);
  });

  it("normalizes unique equivalent ports without hiding different kinds or duplicate names", () => {
    let state = baselineProject();
    state = apply(state, [
      ...planCreateScenario(state, { id: "other", name: "Other" }, provenance),
      ...topologyCommands("other", "other"),
    ]);
    const base = state.rfLinks.find((record) => record.scenarioId === "baseline");
    const other = state.rfLinks.find((record) => record.scenarioId === "other");
    if (!base || !other) throw new Error("Missing links");
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "interface",
        entity: {
          id: "left-port",
          deviceId: "device:base:a",
          name: "Wireless",
          kind: "wireless",
          vlanIds: [],
          provenance,
        },
      },
      {
        type: "put-entity",
        entityType: "interface",
        entity: {
          id: "right-port",
          deviceId: "device:other:a",
          name: "Wireless",
          kind: "wireless",
          vlanIds: [],
          provenance,
        },
      },
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: {
          ...base,
          endpointA: { ...base.endpointA, deviceId: "device:base:a", interfaceId: "left-port" },
        },
      },
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: {
          ...other,
          endpointA: { ...other.endpointA, deviceId: "device:other:a", interfaceId: "right-port" },
        },
      },
    ]);
    expect(
      compareScenarioRecords(state, "baseline", "other").records.every(
        (record) => record.fields.length === 0,
      ),
    ).toBe(true);
    const rightPort = state.interfaces.find((record) => record.id === "right-port");
    if (!rightPort) throw new Error("Missing right port");
    const differentKind = apply(state, [
      {
        type: "put-entity",
        entityType: "interface",
        entity: { ...rightPort, kind: "ethernet" },
      },
    ]);
    expect(
      entriesFor(compareScenarioRecords(differentKind, "baseline", "other"), "rfLink")[0]?.fields,
    ).toEqual([{ path: "endpointA.interfaceId", before: "left-port", after: "right-port" }]);
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "interface",
        entity: {
          id: "duplicate-right-port",
          deviceId: "device:other:a",
          name: "Wireless",
          kind: "wireless",
          vlanIds: [],
          provenance,
        },
      },
    ]);
    expect(
      entriesFor(compareScenarioRecords(state, "baseline", "other"), "rfLink")[0]?.fields,
    ).toEqual([{ path: "endpointA.interfaceId", before: "left-port", after: "right-port" }]);
  });

  it("retains directional endpoint swaps rather than sorting away a real reassignment", () => {
    let state = clone(baselineProject(), "baseline", "alternative", "Alternative");
    const link = state.rfLinks.find((record) => record.scenarioId === "alternative");
    if (!link) throw new Error("Missing link");
    state = apply(state, [
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: { ...link, endpointA: link.endpointB, endpointB: link.endpointA },
      },
    ]);
    const fields = entriesFor(compareScenarioRecords(state, "baseline", "alternative"), "rfLink")[0]
      ?.fields;
    expect(fields?.map((field) => field.path)).toEqual([
      "endpointA.antennaHeightM",
      "endpointA.siteId",
      "endpointB.antennaHeightM",
      "endpointB.siteId",
    ]);
    expect(fields?.find((field) => field.path === "endpointA.siteId")).toEqual({
      path: "endpointA.siteId",
      before: "site:base:a",
      after: link.endpointB.siteId,
    });
  });

  it("includes field payloads in response bounds", () => {
    let state = clone(baselineProject(), "baseline", "alternative", "Alternative");
    const site = state.sites.find((record) => record.scenarioId === "alternative");
    if (!site) throw new Error("Missing site");
    state = apply(state, [
      { type: "put-entity", entityType: "site", entity: { ...site, notes: "x".repeat(3000) } },
    ]);
    const bounded = compareScenarioRecords(state, "baseline", "alternative", {
      maxSerializedBytes: 1024,
    });
    expect(bounded.truncated).toBe(true);
    expect(bounded.counts.matched).toBe(4);
    expect(JSON.stringify(bounded.records).length).toBeLessThan(1024);
    expect(
      compareScenarioRecords(state, "baseline", "alternative").records.flatMap(
        (record) => record.fields,
      ),
    ).toContainEqual({ path: "notes", before: null, after: "x".repeat(3000) });
  });
});
