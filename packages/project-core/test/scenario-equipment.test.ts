import { describe, expect, it } from "vitest";
import {
  assertProjectState,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type ProjectEquipmentBinding,
  type ProjectState,
  type Provenance,
  planCreateScenario,
  planRebindScenarioEquipment,
  scenarioEquipmentBindingId,
  scenariosReferencingEquipment,
} from "../src/index.js";

const NOW = "2026-08-11T12:00:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:equipment-test",
  recordedAt: NOW,
};

function binding(id: string, displayName: string): ProjectEquipmentBinding {
  return {
    id,
    catalogPin: { schemaVersion: "1.0.0", recordType: "product", recordId: id, revision: 1 },
    displayName,
    provenance,
  };
}

/** Two draft scenarios whose devices and link endpoints both reference one shared binding. */
function sharedState(): ProjectState {
  const state = createEmptyProject({
    projectId: "project:shared-equipment",
    name: "Shared equipment",
    createdAt: NOW,
    actorId: provenance.actorId,
  });
  state.scenarios.push(
    ...planCreateScenario(state, { id: "experiment", name: "Experiment" }, provenance).map(
      (command) => (command as { entity: ProjectState["scenarios"][number] }).entity,
    ),
  );
  state.equipment.push(binding("shared-radio", "Shared radio"));
  for (const scenarioId of ["baseline", "experiment"]) {
    state.sites.push(
      {
        id: `site:${scenarioId}`,
        scenarioId,
        name: "Tower",
        location: { latitude: 40, longitude: -105 },
        tags: [],
        provenance,
      },
      {
        id: `site:${scenarioId}:far`,
        scenarioId,
        name: "Far tower",
        location: { latitude: 40.2, longitude: -105.2 },
        tags: [],
        provenance,
      },
    );
    state.devices.push({
      id: `device:${scenarioId}`,
      scenarioId,
      siteId: `site:${scenarioId}`,
      name: "Radio",
      role: "radio",
      equipmentId: "shared-radio",
      provenance,
    });
    state.rfLinks.push({
      id: `link:${scenarioId}`,
      scenarioId,
      name: "Tower to Tower",
      kind: "ptp",
      endpointA: {
        siteId: `site:${scenarioId}`,
        antennaEquipmentId: "shared-radio",
        antennaHeightM: 20,
      },
      endpointB: { siteId: `site:${scenarioId}:far`, antennaHeightM: 25 },
      frequencyMHz: 11_000,
      channelWidthMHz: 40,
      state: "proposed",
      provenance,
    });
  }
  assertProjectState(state);
  return state;
}

describe("shared equipment copy-on-write", () => {
  it("lists every scenario that would observe an in-place edit", () => {
    // The refusal and the copy both hinge on this count, so it must include every reference kind.
    expect(scenariosReferencingEquipment(sharedState(), "shared-radio")).toEqual([
      "baseline",
      "experiment",
    ]);
    expect(scenariosReferencingEquipment(sharedState(), "absent-radio")).toEqual([]);
  });

  it("repoints only the acting scenario and leaves the shared binding untouched", () => {
    // This is the isolation guarantee: a draft experiment must never change the inputs another
    // scenario already depends on, so the shared record itself is not part of the plan.
    const state = sharedState();
    const plan = planRebindScenarioEquipment(
      state,
      {
        scenarioId: "experiment",
        equipment: {
          ...binding("shared-radio", "Experimental radio"),
          configuration: { productId: "shared-radio", topology: "2+0-xpic" },
        },
      },
      provenance,
    );
    expect(plan.equipmentId).toBe(scenarioEquipmentBindingId("experiment", "shared-radio"));
    expect(plan.repointedDeviceIds).toEqual(["device:experiment"]);
    expect(plan.repointedRfLinkIds).toEqual(["link:experiment"]);
    expect(
      plan.commands.some(
        (command) => command.type === "put-entity" && command.entity.id === "shared-radio",
      ),
    ).toBe(false);

    const next = currentState(
      commitTransaction(createProjectLedger(state), plan.commands, {
        transactionId: "transaction:rebind",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
        reason: "Copy the shared binding for the experiment",
      }),
    );
    expect(next.equipment.find(({ id }) => id === "shared-radio")).toEqual(
      state.equipment.find(({ id }) => id === "shared-radio"),
    );
    expect(next.equipment.find(({ id }) => id === plan.equipmentId)?.displayName).toBe(
      "Experimental radio",
    );
    expect(next.equipment.find(({ id }) => id === plan.equipmentId)?.configuration).toEqual({
      productId: "shared-radio",
      topology: "2+0-xpic",
    });
    expect(next.equipment.find(({ id }) => id === "shared-radio")?.configuration).toBeUndefined();
    expect(next.devices.find(({ id }) => id === "device:baseline")?.equipmentId).toBe(
      "shared-radio",
    );
    expect(next.devices.find(({ id }) => id === "device:experiment")?.equipmentId).toBe(
      plan.equipmentId,
    );
    expect(
      next.rfLinks.find(({ id }) => id === "link:baseline")?.endpointA.antennaEquipmentId,
    ).toBe("shared-radio");
    expect(
      next.rfLinks.find(({ id }) => id === "link:experiment")?.endpointA.antennaEquipmentId,
    ).toBe(plan.equipmentId);
  });

  it("mints a stable ID so a retried copy cannot fork twice", () => {
    const state = sharedState();
    const first = planRebindScenarioEquipment(
      state,
      { scenarioId: "experiment", equipment: binding("shared-radio", "Experimental radio") },
      provenance,
    );
    const second = planRebindScenarioEquipment(
      state,
      { scenarioId: "experiment", equipment: binding("shared-radio", "Experimental radio") },
      provenance,
    );
    expect(second.equipmentId).toBe(first.equipmentId);
    expect(second.commands).toEqual(first.commands);
  });

  it("refuses to copy for a scenario with nothing bound to the record", () => {
    // Without a record to repoint the copy would be an orphan binding and the caller's edit would
    // silently apply to nothing.
    const state = sharedState();
    state.devices = state.devices.filter(({ scenarioId }) => scenarioId !== "experiment");
    state.rfLinks = state.rfLinks.filter(({ scenarioId }) => scenarioId !== "experiment");
    expect(() =>
      planRebindScenarioEquipment(
        state,
        { scenarioId: "experiment", equipment: binding("shared-radio", "Experimental radio") },
        provenance,
      ),
    ).toThrow("no records bound");
  });
});
