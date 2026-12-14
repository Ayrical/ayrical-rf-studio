import {
  checksum,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  type ProjectEquipmentBinding,
  type ProjectState,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";
import { referencedScenarioState } from "../src/service-common.js";

const NOW = "2026-07-14T12:00:00.000Z";
const provenance = { method: "manual" as const, actorId: "owner", recordedAt: NOW };

function state(): ProjectState {
  return createEmptyProject({
    projectId: "project-1",
    name: "Scenario Test",
    createdAt: NOW,
    actorId: "owner",
  });
}

function equipment(id: string, displayName: string): ProjectEquipmentBinding {
  return {
    id,
    catalogPin: { schemaVersion: "1.0.0", recordType: "product", recordId: id, revision: 1 },
    catalogSnapshot: {
      schemaVersion: "1.0.0",
      recordType: "product",
      id,
      lifecycle: "draft",
      revision: 1,
      provenance: [{ id: `source:${id}`, type: "user-provided", title: "Test input" }],
      manufacturerId: `${id}-vendor`,
      model: displayName,
      productType: "radio",
    },
    displayName,
    provenance,
  };
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "scenario-agent",
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "project-1",
    ...overrides,
  };
}

function service(repository: InMemoryProjectRepository, overrides: Partial<ConnectionScope> = {}) {
  return new PlannerMcpService({ repository, scope: scope(overrides), now: () => NOW });
}

function envelope(revision: number, key: string, reason: string) {
  return { expected_revision: revision, idempotency_key: key, reason };
}

describe("audited MCP scenario lifecycle", () => {
  it("materializes a reversible clone and returns stable metadata on retry after source edits", async () => {
    const initial = state();
    initial.sites.push({
      id: "source-site",
      scenarioId: "baseline",
      name: "Source site",
      location: { latitude: 40, longitude: -90 },
      tags: [],
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    const request = {
      ...envelope(0, "clone-stable", "Create an isolated design alternative"),
      clone: {
        sourceScenarioId: "baseline",
        target: { id: "design-a", name: "Design A" },
      },
    };
    const first = await api.cloneScenario(request);
    expect(first).toMatchObject({
      committed_revision: 1,
      idempotent_replay: false,
      materialized_clone: {
        inheritance: "none",
        id_map: { scenarioId: "design-a", sites: { "source-site": expect.any(String) } },
      },
    });
    await api.createSite({
      ...envelope(1, "later-source-edit", "Add source-only site after the clone"),
      site: {
        id: "later-site",
        scenarioId: "baseline",
        name: "Later source site",
        location: { latitude: 41, longitude: -91 },
        tags: [],
      },
    });
    const replay = await api.cloneScenario(request);
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.materialized_clone).toEqual(first.materialized_clone);
    expect(
      currentState(await repository.load()).sites.filter(
        ({ scenarioId }) => scenarioId === "design-a",
      ),
    ).toHaveLength(1);
    await api.revertTransaction({
      ...envelope(2, "undo-clone", "Remove the materialized alternative"),
      transaction_id: first.transaction.id,
    });
    expect(currentState(await repository.load()).scenarios.map(({ id }) => id)).toEqual([
      "baseline",
    ]);
  });

  it("compares records by identity and reports duplicates as ambiguous over the service seam", async () => {
    // Count deltas alone cannot answer "is this the same tower?". The record section must carry
    // the identity decision, and it must never resolve a duplicate name by picking a winner.
    const initial = state();
    initial.sites.push(
      {
        id: "baseline-tower",
        scenarioId: "baseline",
        name: "Tower",
        location: { latitude: 40, longitude: -90 },
        tags: [],
        provenance,
      },
      {
        id: "baseline-tower-duplicate",
        scenarioId: "baseline",
        name: "Tower",
        location: { latitude: 41, longitude: -91 },
        tags: [],
        provenance,
      },
    );
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    await api.createScenario({
      ...envelope(0, "imported-scenario", "Record an independently imported alternative"),
      scenario: { id: "imported", name: "Imported" },
    });
    await api.createSite({
      ...envelope(1, "imported-site", "Add the imported tower"),
      site: {
        id: "imported-tower",
        scenarioId: "imported",
        name: "Tower",
        location: { latitude: 40, longitude: -90 },
        tags: [],
      },
    });

    const compared = (await api.compareScenarios({
      left_scenario_id: "baseline",
      right_scenario_id: "imported",
    })) as {
      records: {
        counts: Record<string, number>;
        records: Array<{ disposition: string; leftIds: string[]; rightIds: string[] }>;
      };
    };
    expect(compared.records.counts).toMatchObject({ ambiguous: 1, matched: 0 });
    expect(compared.records.records[0]).toMatchObject({
      disposition: "ambiguous",
      leftIds: expect.arrayContaining(["baseline-tower", "baseline-tower-duplicate"]),
      rightIds: ["imported-tower"],
    });

    const cloned = await api.cloneScenario({
      ...envelope(2, "clone-for-compare", "Materialize an alternative to compare"),
      clone: { sourceScenarioId: "baseline", target: { id: "design-a", name: "Design A" } },
    });
    expect(cloned.committed_revision).toBe(3);
    const lineage = (await api.compareScenarios({
      left_scenario_id: "baseline",
      right_scenario_id: "design-a",
    })) as {
      records: { counts: Record<string, number>; records: Array<{ identitySource: string }> };
    };
    expect(lineage.records.counts).toMatchObject({ matched: 2, ambiguous: 0 });
    expect(
      lineage.records.records.every(({ identitySource }) => identitySource === "lineage"),
    ).toBe(true);
  });

  it("rejects implicit base semantics and preserves lifecycle transition rules", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(state()));
    const api = service(repository);
    await expect(
      api.createScenario({
        ...envelope(0, "bad-base", "Try unresolved inheritance"),
        scenario: {
          id: "implicit",
          name: "Implicit",
          baseScenarioId: "baseline",
        } as never,
      }),
    ).rejects.toThrow("immutable lineage");
    expect(currentSnapshot(await repository.load()).revision).toBe(0);

    await api.createScenario({
      ...envelope(0, "create-design", "Create empty design"),
      scenario: { id: "design", name: "Design" },
    });
    await api.updateScenario({
      ...envelope(1, "review-design", "Send design for review"),
      scenario_id: "design",
      patch: { state: "in-review" },
    });
    const archived = await api.archiveScenario({
      ...envelope(2, "archive-design", "Retain completed alternative as read-only"),
      scenario_id: "design",
    });
    await expect(
      api.updateScenario({
        ...envelope(3, "rename-archived", "Rename archived design"),
        scenario_id: "design",
        patch: { name: "Changed" },
      }),
    ).rejects.toThrow("archived and read-only");
    await api.revertTransaction({
      ...envelope(3, "undo-archive", "Restore the scenario lifecycle"),
      transaction_id: archived.transaction.id,
    });
    expect(
      currentState(await repository.load()).scenarios.find(({ id }) => id === "design")?.state,
    ).toBe("in-review");
  });

  it("blocks archived topology, import, RF, and referenced-equipment mutations for unscoped agents", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(state()));
    const api = service(repository);
    await api.createEquipmentDraft({
      ...envelope(0, "equipment", "Create shared draft"),
      equipment: {
        id: "radio-1",
        manufacturer: "User supplied",
        model: "Radio",
        kind: "radio",
        sources: [{ id: "source", type: "user-provided", title: "Uploaded source" }],
        specifications: {},
      },
    });
    const createdSite = await api.createSite({
      ...envelope(1, "site", "Create archived-scenario site"),
      site: {
        id: "site-1",
        scenarioId: "baseline",
        name: "Tower",
        location: { latitude: 40, longitude: -90 },
        tags: [],
      },
    });
    await api.createDevice({
      ...envelope(2, "device", "Reference shared equipment"),
      device: {
        id: "device-1",
        scenarioId: "baseline",
        siteId: "site-1",
        name: "Radio",
        role: "radio",
        equipmentId: "radio-1",
      },
    });
    await api.createScenario({
      ...envelope(3, "other", "Keep one active scenario"),
      scenario: { id: "active", name: "Active" },
    });
    const archived = await api.archiveScenario({
      ...envelope(4, "archive-baseline", "Freeze installed baseline"),
      scenario_id: "baseline",
    });
    await expect(
      api.updateSite({
        ...envelope(5, "blocked-site", "Attempt archived topology edit"),
        site_id: "site-1",
        patch: { name: "Changed" },
      }),
    ).rejects.toThrow("archived and read-only");
    await expect(
      api.updateEquipmentDraft({
        ...envelope(5, "blocked-equipment", "Attempt archived catalog dependency edit"),
        equipment_id: "radio-1",
        patch: { model: "Changed" },
      }),
    ).rejects.toThrow("referenced by an archived scenario");
    await expect(
      api.applyImport({
        ...envelope(5, "blocked-import", "Attempt archived import"),
        format: "csv",
        source: { encoding: "utf8", content: "name,latitude,longitude\nNew,40,-90\n" },
        mapping: { kind: "site", name: "name", latitude: "latitude", longitude: "longitude" },
        application: { kind: "site" },
        scenario_ref: "baseline",
      }),
    ).rejects.toThrow("archived and read-only");
    await expect(
      api.createRfLink({
        ...envelope(5, "blocked-rf", "Attempt archived RF edit"),
        rf_link: {
          id: "link",
          scenarioId: "baseline",
          name: "Blocked link",
          kind: "ptp",
          endpointA: { siteId: "site-1", antennaHeightM: 10 },
          endpointB: { siteId: "site-1", antennaHeightM: 10 },
          frequencyMHz: 11_000,
          channelWidthMHz: 40,
          state: "proposed",
        },
      }),
    ).rejects.toThrow("archived and read-only");
    await expect(
      api.revertTransaction({
        ...envelope(5, "blocked-revert", "Attempt to remove archived topology"),
        transaction_id: createdSite.transaction.id,
      }),
    ).rejects.toThrow("affects archived scenario 'baseline'");
    await api.revertTransaction({
      ...envelope(5, "restore-baseline", "Reverse archive transaction"),
      transaction_id: archived.transaction.id,
    });
    expect(
      currentState(await repository.load()).scenarios.find(({ id }) => id === "baseline")?.state,
    ).toBe("draft");
  });

  it("prevents whole-package scenario lifecycle bypass", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(state()));
    const api = service(repository);
    const imported = state();
    const baseline = imported.scenarios[0];
    if (!baseline) throw new Error("Fixture baseline is missing");
    imported.scenarios[0] = { ...baseline, name: "Bypassed rename" };
    await expect(
      api.importProjectPackage({
        ...envelope(0, "package-bypass", "Attempt scenario change through package"),
        content: exportProjectJson(createProjectLedger(imported)),
      }),
    ).rejects.toThrow("use the audited scenario lifecycle tools");
  });

  it("rejects package diffs that touch a disabled entity feature group", async () => {
    const initial = state();
    initial.equipment.push(equipment("catalog-only", "Catalog record"));
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const imported = structuredClone(initial);
    imported.equipment = [];
    const importsOnly = service(repository, {
      features: new Set(["imports", "projects", "topology", "rf", "history"]),
    });

    await expect(
      importsOnly.importProjectPackage({
        ...envelope(0, "imports-only-delete", "Must not delete catalog data through import"),
        content: exportProjectJson(createProjectLedger(imported)),
      }),
    ).rejects.toThrow("Feature group 'catalog' is disabled");
    expect(currentState(await repository.load()).equipment).toHaveLength(1);
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("rejects reverting a transaction from outside the connection scenario", async () => {
    const initial = state();
    initial.scenarios.push({
      id: "design-b",
      name: "Design B",
      state: "draft",
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const unscoped = service(repository);
    const baselineSite = await unscoped.createSite({
      ...envelope(0, "baseline-site", "Create baseline-only topology"),
      site: {
        id: "baseline-site",
        scenarioId: "baseline",
        name: "Baseline site",
        location: { latitude: 40, longitude: -90 },
        tags: [],
      },
    });
    const designScoped = service(repository, { scenarioRef: "design-b" });

    await expect(
      designScoped.revertTransaction({
        ...envelope(1, "cross-scenario-revert", "Must not remove baseline topology"),
        transaction_id: baselineSite.transaction.id,
      }),
    ).rejects.toThrow("scoped to scenario 'design-b', not 'baseline'");
    expect(currentState(await repository.load()).sites.map(({ id }) => id)).toEqual([
      "baseline-site",
    ]);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
  });

  it("rejects scenario-scoped reversal of equipment shared with another customer scenario", async () => {
    const initial = state();
    initial.scenarios.push({
      id: "private-customer",
      name: "Private customer",
      state: "draft",
      provenance,
    });
    initial.sites.push(
      {
        id: "baseline-site",
        scenarioId: "baseline",
        name: "Baseline site",
        location: { latitude: 40, longitude: -90 },
        tags: [],
        provenance,
      },
      {
        id: "private-site",
        scenarioId: "private-customer",
        name: "Private site",
        location: { latitude: 41, longitude: -91 },
        tags: [],
        provenance,
      },
    );
    initial.equipment.push(equipment("shared-radio", "Shared radio"));
    initial.devices.push({
      id: "baseline-device",
      scenarioId: "baseline",
      siteId: "baseline-site",
      name: "Baseline radio",
      role: "radio",
      equipmentId: "shared-radio",
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    const changed = await api.updateEquipmentDraft({
      ...envelope(0, "shared-equipment-update", "Update catalog data used by one scenario"),
      equipment_id: "shared-radio",
      patch: { model: "Shared radio revision 2" },
    });
    // The other customer starts depending on the record only after the edit was committed, so the
    // reversal — not the edit — is what would reach into their scenario.
    await api.createDevice({
      ...envelope(1, "private-device", "Reuse the catalog record in the other scenario"),
      device: {
        id: "private-device",
        scenarioId: "private-customer",
        siteId: "private-site",
        name: "Private radio",
        role: "radio",
        equipmentId: "shared-radio",
      },
    });
    const baselineScoped = service(repository, { scenarioRef: "baseline" });

    await expect(
      baselineScoped.revertTransaction({
        ...envelope(2, "shared-equipment-revert", "Must not affect another customer scenario"),
        transaction_id: changed.transaction.id,
      }),
    ).rejects.toThrow("shared equipment referenced outside this scenario");
    expect(
      currentState(await repository.load()).equipment.find(({ id }) => id === "shared-radio")
        ?.displayName,
    ).toContain("Shared radio revision 2");
    expect(currentSnapshot(await repository.load()).revision).toBe(2);
  });

  it("warns when a project-scoped equipment reversal reaches a scenario added after the edit", async () => {
    const initial = state();
    initial.sites.push({
      id: "baseline-site",
      scenarioId: "baseline",
      name: "Baseline site",
      location: { latitude: 40, longitude: -90 },
      tags: [],
      provenance,
    });
    initial.equipment.push(equipment("shared-radio", "Shared radio revision 1"));
    initial.devices.push({
      id: "baseline-device",
      scenarioId: "baseline",
      siteId: "baseline-site",
      name: "Baseline radio",
      role: "radio",
      equipmentId: "shared-radio",
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    const changed = await api.updateEquipmentDraft({
      ...envelope(0, "equipment-before-clone", "Update the baseline radio binding"),
      equipment_id: "shared-radio",
      patch: { model: "Shared radio revision 2" },
    });
    await api.cloneScenario({
      ...envelope(1, "clone-after-equipment-edit", "Try the edited radio in an experiment"),
      clone: {
        sourceScenarioId: "baseline",
        target: { id: "experiment", name: "Experiment" },
      },
    });

    const revertRequest = {
      ...envelope(2, "revert-shared-equipment", "Restore the original radio binding"),
      transaction_id: changed.transaction.id,
    };
    const reverted = await api.revertTransaction(revertRequest);

    expect(reverted.committed_revision).toBe(3);
    expect(reverted.warnings).toEqual([
      'shared-equipment-reverted:{"equipment_id":"shared-radio","collateral_scenario_ids":["experiment"]}',
    ]);
    const restored = currentState(await repository.load());
    expect(restored.equipment).toContainEqual(equipment("shared-radio", "Shared radio revision 1"));
    expect(
      restored.devices
        .filter(({ scenarioId }) => scenarioId === "baseline" || scenarioId === "experiment")
        .map(({ equipmentId }) => equipmentId),
    ).toEqual(["shared-radio", "shared-radio"]);
    expect(currentSnapshot(await repository.load()).revision).toBe(3);
    const replay = await api.revertTransaction(revertRequest);
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.warnings).toEqual(reverted.warnings);
    expect(currentSnapshot(await repository.load()).revision).toBe(3);
  });

  it("keeps an equipment reversal warning-free when no new scenario references the binding", async () => {
    const initial = state();
    initial.sites.push({
      id: "baseline-site",
      scenarioId: "baseline",
      name: "Baseline site",
      location: { latitude: 40, longitude: -90 },
      tags: [],
      provenance,
    });
    initial.equipment.push(equipment("baseline-radio", "Baseline radio revision 1"));
    initial.devices.push({
      id: "baseline-device",
      scenarioId: "baseline",
      siteId: "baseline-site",
      name: "Baseline radio",
      role: "radio",
      equipmentId: "baseline-radio",
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    const changed = await api.updateEquipmentDraft({
      ...envelope(0, "unshared-equipment-update", "Update one scenario's radio binding"),
      equipment_id: "baseline-radio",
      patch: { model: "Baseline radio revision 2" },
    });

    const reverted = await api.revertTransaction({
      ...envelope(1, "unshared-equipment-revert", "Restore one scenario's radio binding"),
      transaction_id: changed.transaction.id,
    });

    expect(reverted.warnings).toEqual([]);
    expect(currentSnapshot(await repository.load()).revision).toBe(2);
  });

  it("allows whole-package edits to equipment unrelated to an archived scenario", async () => {
    const initial = state();
    initial.equipment.push(equipment("unrelated-radio", "Original"));
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    await api.createScenario({
      ...envelope(0, "active-scenario", "Keep a writable alternative"),
      scenario: { id: "active", name: "Active" },
    });
    await api.archiveScenario({
      ...envelope(1, "archive-baseline", "Freeze the baseline"),
      scenario_id: "baseline",
    });
    const imported = structuredClone(currentState(await repository.load()));
    const equipmentBinding = imported.equipment.find(({ id }) => id === "unrelated-radio");
    if (!equipmentBinding) throw new Error("Fixture equipment is missing");
    equipmentBinding.displayName = "Updated";
    const result = await api.importProjectPackage({
      ...envelope(2, "update-unrelated", "Update unrelated shared catalog data"),
      content: exportProjectJson(createProjectLedger(imported)),
    });
    expect(result.committed_revision).toBe(3);
    expect(
      currentState(await repository.load()).equipment.find(({ id }) => id === "unrelated-radio")
        ?.displayName,
    ).toBe("Updated");
  });
});

/**
 * A binding that two scenarios reference is a shared dependency. Editing it in place is the
 * failure this suite exists to prevent: a draft experiment would silently rewrite the recorded
 * inputs of another engineer's scenario, including one that is already archived.
 */
describe("shared equipment dependency isolation", () => {
  function sharedEquipmentState(): ProjectState {
    const initial = state();
    initial.scenarios.push({
      id: "experiment",
      name: "Experiment",
      state: "draft",
      provenance,
    });
    initial.equipment.push(equipment("shared-radio", "Shared radio"));
    for (const scenarioId of ["baseline", "experiment"]) {
      initial.sites.push({
        id: `${scenarioId}-site`,
        scenarioId,
        name: "Tower",
        location: { latitude: 40, longitude: -90 },
        tags: [],
        provenance,
      });
      initial.devices.push({
        id: `${scenarioId}-device`,
        scenarioId,
        siteId: `${scenarioId}-site`,
        name: "Radio",
        role: "radio",
        equipmentId: "shared-radio",
        provenance,
      });
    }
    return initial;
  }

  it("refuses an in-place edit of a binding two scenarios depend on", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(sharedEquipmentState()));
    await expect(
      service(repository).updateEquipmentDraft({
        ...envelope(0, "shared-edit", "Try to retune the shared radio"),
        equipment_id: "shared-radio",
        patch: { model: "Retuned radio" },
      }),
    ).rejects.toThrow("shared dependency of scenarios");
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("copies a configuration edit into the named scenario and leaves the other unchanged", async () => {
    // Procurement choices are scenario inputs. Editing a shared binding in place would silently
    // change what another scenario orders.
    const repository = new InMemoryProjectRepository(createProjectLedger(sharedEquipmentState()));
    const before = currentState(await repository.load());
    const result = await service(repository).updateEquipmentDraft({
      ...envelope(0, "experiment-edit", "Configure procurement for the experiment only"),
      equipment_id: "shared-radio",
      patch: { configuration: { productId: "shared-radio", topology: "1+0" } },
      scenario_ref: "experiment",
    });
    expect(result.copy_on_write).toMatchObject({
      source_equipment_id: "shared-radio",
      scenario_ref: "experiment",
      repointed_device_ids: ["experiment-device"],
      repointed_rf_link_ids: [],
    });
    const copiedId = result.copy_on_write?.equipment_id as string;
    expect(copiedId).not.toBe("shared-radio");

    const after = currentState(await repository.load());
    expect(after.equipment.find(({ id }) => id === "shared-radio")).toEqual(
      before.equipment.find(({ id }) => id === "shared-radio"),
    );
    expect(after.devices.find(({ id }) => id === "baseline-device")).toEqual(
      before.devices.find(({ id }) => id === "baseline-device"),
    );
    expect(after.devices.find(({ id }) => id === "experiment-device")?.equipmentId).toBe(copiedId);
    expect(after.equipment.find(({ id }) => id === copiedId)?.configuration).toEqual({
      productId: "shared-radio",
      topology: "1+0",
    });
    expect(after.equipment.find(({ id }) => id === "shared-radio")?.configuration).toBeUndefined();

    // A retry must report the same binding instead of forking a second copy.
    const replay = await service(repository).updateEquipmentDraft({
      ...envelope(1, "experiment-edit", "Configure procurement for the experiment only"),
      equipment_id: "shared-radio",
      patch: { configuration: { productId: "shared-radio", topology: "1+0" } },
      scenario_ref: "experiment",
    });
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.copy_on_write).toEqual(result.copy_on_write);
  });

  it("copies without an input field when the connection is already scoped to the scenario", async () => {
    // Enforcement lives in the shared service seam, so scope and input reach the same behaviour.
    const repository = new InMemoryProjectRepository(createProjectLedger(sharedEquipmentState()));
    const result = await service(repository, { scenarioRef: "experiment" }).updateEquipmentDraft({
      ...envelope(0, "scoped-edit", "Retune the radio inside the scoped connection"),
      equipment_id: "shared-radio",
      patch: { model: "Retuned radio" },
    });
    expect(result.copy_on_write).toMatchObject({ scenario_ref: "experiment" });
    expect(
      currentState(await repository.load()).devices.find(({ id }) => id === "baseline-device")
        ?.equipmentId,
    ).toBe("shared-radio");
  });

  it("copies for a draft scenario even when an archived scenario shares the binding", async () => {
    // The copy never touches the archived scenario's binding, so freezing one scenario must not
    // block unrelated experiments the way an in-place edit has to.
    const initial = sharedEquipmentState();
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    await api.archiveScenario({
      ...envelope(0, "archive-baseline", "Freeze the delivered baseline"),
      scenario_id: "baseline",
    });
    const result = await api.updateEquipmentDraft({
      ...envelope(1, "experiment-edit", "Retune the radio for the experiment only"),
      equipment_id: "shared-radio",
      patch: { model: "Retuned radio" },
      scenario_ref: "experiment",
    });
    expect(result.copy_on_write?.scenario_ref).toBe("experiment");
    expect(
      currentState(await repository.load()).equipment.find(({ id }) => id === "shared-radio")
        ?.displayName,
    ).toBe("Shared radio");
  });

  it("still refuses when the named scenario is the archived one", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(sharedEquipmentState()));
    const api = service(repository);
    await api.archiveScenario({
      ...envelope(0, "archive-baseline", "Freeze the delivered baseline"),
      scenario_id: "baseline",
    });
    await expect(
      api.updateEquipmentDraft({
        ...envelope(1, "archived-edit", "Attempt to retune a frozen scenario's radio"),
        equipment_id: "shared-radio",
        patch: { model: "Retuned radio" },
        scenario_ref: "baseline",
      }),
    ).rejects.toThrow("archived and read-only");
  });

  it("keeps editing a binding only one scenario depends on in place", async () => {
    const initial = sharedEquipmentState();
    initial.devices = initial.devices.filter(({ scenarioId }) => scenarioId !== "experiment");
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const result = await service(repository).updateEquipmentDraft({
      ...envelope(0, "sole-owner-edit", "Retune the radio the baseline owns alone"),
      equipment_id: "shared-radio",
      patch: { model: "Retuned radio" },
    });
    expect(result.copy_on_write).toBeUndefined();
    const after = currentState(await repository.load());
    expect(after.equipment).toHaveLength(1);
    expect(after.equipment[0]?.displayName).toContain("Retuned radio");

    // The connection's own scenario is an implicit scenario_ref, and it does reference the record,
    // so a scoped edit of a sole dependency must stay an ordinary in-place edit.
    const scoped = await service(repository, { scenarioRef: "baseline" }).updateEquipmentDraft({
      ...envelope(1, "scoped-sole-owner-edit", "Retune it again from the owning scenario"),
      equipment_id: "shared-radio",
      patch: { model: "Retuned radio mark two" },
    });
    expect(scoped.copy_on_write).toBeUndefined();
    expect(currentState(await repository.load()).equipment).toHaveLength(1);
  });

  it("refuses a named scenario that does not reference a binding only one scenario uses", async () => {
    // The dangerous case is the quiet one: naming scenario B while the record belongs to A must
    // not fall through to an in-place edit of A's inputs just because A is its only dependent.
    const initial = sharedEquipmentState();
    initial.devices = initial.devices.filter(({ scenarioId }) => scenarioId !== "experiment");
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    await expect(
      service(repository).updateEquipmentDraft({
        ...envelope(0, "wrong-scenario-edit", "Retune a radio the named scenario does not use"),
        equipment_id: "shared-radio",
        patch: { model: "Retuned radio" },
        scenario_ref: "experiment",
      }),
    ).rejects.toThrow("does not reference equipment");
    const after = currentState(await repository.load());
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
    expect(after.equipment.find(({ id }) => id === "shared-radio")?.displayName).toBe(
      "Shared radio",
    );
  });

  it("refuses a named scenario for a binding no scenario references yet", async () => {
    const initial = sharedEquipmentState();
    initial.devices = [];
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    await expect(
      service(repository).updateEquipmentDraft({
        ...envelope(0, "unreferenced-edit", "Retune an unassigned radio for one scenario"),
        equipment_id: "shared-radio",
        patch: { model: "Retuned radio" },
        scenario_ref: "experiment",
      }),
    ).rejects.toThrow("no scenario references this record");
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("refuses a copy for a scenario that does not reference the binding", async () => {
    const initial = sharedEquipmentState();
    initial.scenarios.push({
      id: "unrelated",
      name: "Unrelated",
      state: "draft",
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    await expect(
      service(repository).updateEquipmentDraft({
        ...envelope(0, "unrelated-edit", "Attempt an edit from an unrelated scenario"),
        equipment_id: "shared-radio",
        patch: { model: "Retuned radio" },
        scenario_ref: "unrelated",
      }),
    ).rejects.toThrow("does not reference equipment");
  });
});

describe("scenario-scoped MCP disclosure boundaries", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => Promise.all(cleanup.splice(0).map((close) => close())));

  it("redacts project reads, emits a history-free scenario export, and omits unusable tools", async () => {
    const initial = state();
    initial.scenarios.push({
      id: "private",
      name: "Private alternative",
      state: "draft",
      provenance,
    });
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
        id: "secret-site",
        scenarioId: "private",
        name: "Secret customer site",
        location: { latitude: 41, longitude: -91 },
        tags: [],
        provenance,
      },
    );
    initial.equipment.push(
      equipment("visible-radio", "Visible model"),
      equipment("secret-radio", "Secret equipment model"),
    );
    initial.devices.push(
      {
        id: "visible-device",
        scenarioId: "baseline",
        siteId: "visible-site",
        name: "Visible radio",
        role: "radio",
        equipmentId: "visible-radio",
        provenance,
      },
      {
        id: "secret-device",
        scenarioId: "private",
        siteId: "secret-site",
        name: "Secret radio",
        role: "radio",
        equipmentId: "secret-radio",
        provenance,
      },
    );
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const unscoped = service(repository);
    const visibleTransaction = await unscoped.updateSite({
      ...envelope(0, "visible-history", "Update the visible scenario"),
      site_id: "visible-site",
      patch: { name: "Visible updated" },
    });
    const privateTransaction = await unscoped.updateSite({
      ...envelope(1, "private-history", "Update the private scenario"),
      site_id: "secret-site",
      patch: { name: "Secret customer site updated" },
    });
    const scoped = scope({ scenarioRef: "baseline", readOnly: true });
    const api = service(repository, { scenarioRef: "baseline", readOnly: true });
    const project = await api.getProject();
    expect(project).toMatchObject({
      scenarios: [{ id: "baseline" }],
      entity_counts: { scenario: 1, site: 1, device: 1, equipment: 1 },
    });
    const scenarioChecksum = checksum(
      referencedScenarioState(currentState(await repository.load()), "baseline"),
    );
    expect(project.checksum).toBe(scenarioChecksum);
    const listedEquipment = await api.listEquipment();
    expect(listedEquipment).toMatchObject({
      count: 1,
      equipment: [{ id: "visible-radio", displayName: "Visible model" }],
    });
    await expect(api.getEquipment({ equipment_id: "secret-radio" })).rejects.toThrow(
      "was not found in this scope",
    );
    const history = await api.listTransactions({});
    expect(history).toMatchObject({
      total: 1,
      transactions: [{ id: visibleTransaction.transaction.id }],
    });
    expect(JSON.stringify(history)).not.toContain(privateTransaction.transaction.id);
    expect(JSON.stringify(history)).not.toContain("Secret customer site");
    await expect(
      api.getTransaction({ transaction_id: privateTransaction.transaction.id }),
    ).rejects.toThrow("was not found in this scope");
    await expect(
      api.getTransaction({ transaction_id: visibleTransaction.transaction.id }),
    ).resolves.toMatchObject({
      transaction: {
        view: "scenario-transaction",
        integrity: "redacted",
        scenarioId: "baseline",
        events: [{ entityType: "site", after: { id: "visible-site", scenarioId: "baseline" } }],
      },
    });
    const scopedVisibleTransaction = await api.getTransaction({
      transaction_id: visibleTransaction.transaction.id,
    });
    expect(scopedVisibleTransaction.transaction).not.toHaveProperty("commandChecksum");
    expect(scopedVisibleTransaction.transaction).not.toHaveProperty("chainChecksum");
    const exported = await api.exportProjectPackage({});
    expect(exported).toMatchObject({
      export_scope: "scenario-snapshot",
      scenario_ref: "baseline",
      history_included: false,
    });
    expect(String(exported.content)).not.toContain("Secret customer site");
    expect(String(exported.content)).not.toContain("Secret equipment model");
    expect(String(exported.content)).toContain("Visible model");
    expect(JSON.parse(String(exported.content))).toMatchObject({
      scenarioChecksum,
      historyIncluded: false,
    });
    expect(String(exported.content)).not.toContain("sourceChecksum");
    const compactExport = await api.exportProjectPackage({
      response_mode: "validated-manifest",
    });
    expect(compactExport).toMatchObject({
      content_included: false,
      sha256: exported.sha256,
      byte_length: exported.byte_length,
      round_trip_validation: {
        status: "verified",
        parser: "json/scenario-snapshot-v1",
        json_parse: true,
        content_identity: true,
        portable_integrity: true,
        deterministic_round_trip: true,
        reopened_state_checksum: scenarioChecksum,
      },
    });
    expect(compactExport).not.toHaveProperty("content");
    await expect(api.getScenario({ scenario_id: "private" })).rejects.toThrow(
      "scoped to scenario 'baseline'",
    );

    const server = createPlannerMcpServer({ repository, scope: scoped, now: () => NOW });
    const client = new Client({ name: "scenario-contract", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const registeredTools = (await client.listTools()).tools;
    const tools = registeredTools.map(({ name }) => name);
    expect(tools).toContain("get_scenario");
    expect(tools).not.toContain("compare_scenarios");
    expect(tools).toContain("list_transactions");
    expect(tools).toContain("get_transaction");
    expect(tools).not.toContain("revert_transaction");
    expect(tools).not.toContain("create_scenario");
    expect(
      JSON.stringify(registeredTools.find(({ name }) => name === "get_transaction")?.outputSchema),
    ).toContain("scenario-transaction");

    const writableServer = createPlannerMcpServer({
      repository,
      scope: scope({ scenarioRef: "baseline" }),
      now: () => NOW,
    });
    const writableClient = new Client({ name: "writable-scenario-contract", version: "1.0.0" });
    const [writableClientTransport, writableServerTransport] = InMemoryTransport.createLinkedPair();
    await writableServer.connect(writableServerTransport);
    await writableClient.connect(writableClientTransport);
    cleanup.push(async () => {
      await writableClient.close();
      await writableServer.close();
    });
    const writableTools = (await writableClient.listTools()).tools.map(({ name }) => name);
    expect(writableTools).toContain("update_scenario");
    expect(writableTools).toContain("archive_scenario");
    expect(writableTools).not.toContain("compare_scenarios");
    expect(writableTools).not.toContain("create_scenario");
    expect(writableTools).not.toContain("clone_scenario");
    expect(writableTools).toContain("revert_transaction");
  }, 15_000);

  it("paginates a bounded newest-first projection across a longer mixed-scenario history", async () => {
    const initial = state();
    initial.scenarios.push({ id: "private", name: "Private", state: "draft", provenance });
    initial.sites.push(
      {
        id: "visible-site",
        scenarioId: "baseline",
        name: "Visible 0",
        location: { latitude: 40, longitude: -90 },
        tags: [],
        provenance,
      },
      {
        id: "private-site",
        scenarioId: "private",
        name: "Private 0",
        location: { latitude: 41, longitude: -91 },
        tags: [],
        provenance,
      },
    );
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const unscoped = service(repository);
    const visibleTransactionIds: string[] = [];
    const privateTransactionIds: string[] = [];
    for (let index = 1; index <= 24; index += 1) {
      const visible = index % 2 === 1;
      const changed = await unscoped.updateSite({
        ...envelope(
          index - 1,
          `history-${index}`,
          visible ? "Update visible history" : "Update private history",
        ),
        site_id: visible ? "visible-site" : "private-site",
        patch: { name: `${visible ? "Visible" : "Private"} ${index}` },
      });
      (visible ? visibleTransactionIds : privateTransactionIds).push(changed.transaction.id);
    }

    const page = await service(repository, {
      scenarioRef: "baseline",
      readOnly: true,
    }).listTransactions({ offset: 3, limit: 4 });
    expect(page).toMatchObject({
      offset: 3,
      limit: 4,
      total: visibleTransactionIds.length,
      transactions: visibleTransactionIds
        .toReversed()
        .slice(3, 7)
        .map((id) => ({ id })),
    });
    expect(page.transactions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          view: "scenario-transaction",
          integrity: "redacted",
          scenarioId: "baseline",
        }),
      ]),
    );
    expect(JSON.stringify(page)).not.toContain("commandChecksum");
    expect(JSON.stringify(page)).not.toContain("chainChecksum");
    expect(JSON.stringify(page)).not.toContain(privateTransactionIds[0]);
  });
});

describe("reviewed scenario merge service", () => {
  it("requires the exact preview and explicit review, rejects scoped apply, and returns a reversible idempotent transaction", async () => {
    const initial = state();
    initial.sites.push({
      id: "merge-site",
      scenarioId: "baseline",
      name: "Original hill",
      location: { latitude: 40, longitude: -90 },
      tags: [],
      provenance,
    });
    const repository = new InMemoryProjectRepository(createProjectLedger(initial));
    const api = service(repository);
    const cloned = await api.cloneScenario({
      ...envelope(0, "merge-clone", "Try a different tower"),
      clone: { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
    });
    await api.updateSite({
      ...envelope(1, "merge-edit", "Raise the proposed tower"),
      site_id: cloned.materialized_clone.id_map.sites["merge-site"] as string,
      patch: { structureHeightM: 30 },
    });
    await api.updateScenario({
      ...envelope(2, "merge-review", "Ready for human review"),
      scenario_id: "alternative",
      patch: { state: "in-review" },
    });
    await api.updateScenario({
      ...envelope(3, "merge-approve", "Reviewed proposed tower"),
      scenario_id: "alternative",
      patch: { state: "approved" },
    });
    const result = await api.previewScenarioMerge({
      source_scenario_id: "alternative",
      target_scenario_id: "baseline",
    });
    const preview = result.preview as { token: string; ready: boolean };
    expect(preview.ready).toBe(true);
    const request = {
      ...envelope(4, "merge-apply", "Apply the human-reviewed alternative"),
      source_scenario_id: "alternative",
      target_scenario_id: "baseline",
      preview_token: preview.token,
      confirm_reviewed: true as const,
    };
    const before = exportProjectJson(await repository.load());
    await expect(
      service(repository, { scenarioMode: "branch" }).mergeScenario(request),
    ).rejects.toThrow("unscoped connection");
    await expect(
      service(repository, { scenarioRef: "alternative" }).mergeScenario(request),
    ).rejects.toThrow("unscoped connection");
    await expect(
      api.mergeScenario({ ...request, confirm_reviewed: false as unknown as true }),
    ).rejects.toThrow("Explicit confirmation");
    await expect(
      api.mergeScenario({ ...request, preview_token: "not-the-reviewed-token" }),
    ).rejects.toThrow("changed after this preview");
    expect(exportProjectJson(await repository.load())).toBe(before);
    const applied = await api.mergeScenario(request);
    expect(
      currentState(await repository.load()).sites.find((s) => s.id === "merge-site")
        ?.structureHeightM,
    ).toBe(30);
    expect((await api.mergeScenario(request)).idempotent_replay).toBe(true);
    await api.revertTransaction(applied.reversal.arguments);
    expect(
      currentState(await repository.load()).sites.find((s) => s.id === "merge-site")
        ?.structureHeightM,
    ).toBeUndefined();
  });
});
