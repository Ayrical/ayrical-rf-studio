/**
 * Copy-on-write for equipment bindings that more than one scenario depends on.
 *
 * A project equipment binding is a single shared record, but scenarios are meant to be independent
 * experiments. Editing a binding in place therefore silently rewrites the inputs of every other
 * scenario that references it — the failure this module exists to prevent. When an experiment edits
 * a shared binding, it gets its own binding under a new deterministic ID and only its own devices
 * and RF links are repointed at it. Every other scenario keeps byte-identical inputs.
 *
 * RF design and calculation records are deliberately NOT repointed: they are durable evidence of
 * the binding that was actually used at capture time, so rewriting them would falsify an audited
 * record. They keep referencing the original binding.
 */

import type {
  ProjectCommand,
  ProjectEquipmentBinding,
  ProjectState,
  Provenance,
} from "./domain.js";
import { HistoryConflictError } from "./history.js";
import { checksum, cloneJson } from "./serialization.js";
import { assertEntity } from "./validation.js";

export interface ScenarioEquipmentRebindPlan {
  commands: ProjectCommand[];
  /** The new scenario-owned binding ID that the acting scenario's records now reference. */
  equipmentId: string;
  sourceEquipmentId: string;
  scenarioId: string;
  repointedDeviceIds: string[];
  repointedRfLinkIds: string[];
}

/**
 * The scenarios that depend on one equipment binding, through live topology or recorded RF
 * evidence. Any scenario listed here would observe an in-place edit of that binding.
 */
export function scenariosReferencingEquipment(state: ProjectState, equipmentId: string): string[] {
  const scenarioIds = new Set<string>();
  for (const device of state.devices)
    if (device.equipmentId === equipmentId) scenarioIds.add(device.scenarioId);
  for (const link of state.rfLinks) {
    if (
      link.endpointA.antennaEquipmentId === equipmentId ||
      link.endpointB.antennaEquipmentId === equipmentId
    )
      scenarioIds.add(link.scenarioId);
  }
  for (const design of state.rfDesigns) {
    const referenced = [design.endpointA, design.endpointB].some(
      ({ radio, antenna }) =>
        radio.equipmentId === equipmentId || antenna.equipmentId === equipmentId,
    );
    if (referenced) scenarioIds.add(design.scenarioId);
  }
  for (const record of state.pmpEvaluations ?? []) {
    if (
      [record.inputs.sector.ap, ...record.inputs.subscribers.map((s) => s.terminal)].some(
        (t) => t.antennaEquipmentId === equipmentId,
      )
    )
      scenarioIds.add(record.scenarioId);
  }
  return [...scenarioIds].sort((left, right) => left.localeCompare(right));
}

/** Deterministic ID for the scenario-owned copy of a shared binding, so retries stay stable. */
export function scenarioEquipmentBindingId(scenarioId: string, sourceEquipmentId: string): string {
  const digest = checksum(["scenario-equipment-copy-v1", scenarioId, sourceEquipmentId]);
  return `scenario-equipment:${digest.slice("fnv1a64:".length)}`;
}

/**
 * Plans the copy-on-write edit of a shared binding for one scenario.
 *
 * `equipment` is the already-patched binding content, still carrying the shared source ID; this
 * plan gives it the scenario-owned ID and repoints the acting scenario's devices and RF link
 * endpoints. The shared binding itself is never part of the returned commands.
 */
export function planRebindScenarioEquipment(
  state: ProjectState,
  input: { scenarioId: string; equipment: ProjectEquipmentBinding },
  provenance: Provenance,
): ScenarioEquipmentRebindPlan {
  const sourceEquipmentId = input.equipment.id;
  const scenario = state.scenarios.find(({ id }) => id === input.scenarioId);
  if (!scenario) throw new Error(`Scenario '${input.scenarioId}' was not found`);
  if (!state.equipment.some(({ id }) => id === sourceEquipmentId))
    throw new Error(`Equipment '${sourceEquipmentId}' was not found`);
  const equipmentId = scenarioEquipmentBindingId(input.scenarioId, sourceEquipmentId);
  if (state.equipment.some(({ id }) => id === equipmentId))
    throw new HistoryConflictError(
      `Scenario-owned equipment binding '${equipmentId}' already exists`,
      "dependency",
    );

  const equipment: ProjectEquipmentBinding = { ...cloneJson(input.equipment), id: equipmentId };
  assertEntity("equipment", equipment);
  const commands: ProjectCommand[] = [
    { type: "put-entity", entityType: "equipment", entity: equipment },
  ];

  const repointedDeviceIds: string[] = [];
  for (const device of state.devices) {
    if (device.scenarioId !== input.scenarioId || device.equipmentId !== sourceEquipmentId)
      continue;
    repointedDeviceIds.push(device.id);
    commands.push({
      type: "put-entity",
      entityType: "device",
      entity: { ...cloneJson(device), equipmentId, provenance: cloneJson(provenance) },
    });
  }

  const repointedRfLinkIds: string[] = [];
  for (const link of state.rfLinks) {
    if (link.scenarioId !== input.scenarioId) continue;
    const usesA = link.endpointA.antennaEquipmentId === sourceEquipmentId;
    const usesB = link.endpointB.antennaEquipmentId === sourceEquipmentId;
    if (!usesA && !usesB) continue;
    repointedRfLinkIds.push(link.id);
    const next = cloneJson(link);
    if (usesA) next.endpointA.antennaEquipmentId = equipmentId;
    if (usesB) next.endpointB.antennaEquipmentId = equipmentId;
    next.provenance = cloneJson(provenance);
    commands.push({ type: "put-entity", entityType: "rfLink", entity: next });
  }

  if (repointedDeviceIds.length === 0 && repointedRfLinkIds.length === 0)
    throw new HistoryConflictError(
      `Scenario '${input.scenarioId}' has no records bound to equipment '${sourceEquipmentId}' to repoint`,
      "dependency",
    );
  return {
    commands,
    equipmentId,
    sourceEquipmentId,
    scenarioId: input.scenarioId,
    repointedDeviceIds,
    repointedRfLinkIds,
  };
}
