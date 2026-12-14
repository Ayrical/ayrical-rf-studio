import type { ProjectCommand, ProjectState, Provenance } from "./domain.js";
import { applyRecordedEvent } from "./history.js";
import type { PmpEvaluationRecord } from "./pmp.js";
import { pmpDependencyFingerprint, pmpSubscriberSetDigest } from "./pmp-integrity.js";
import { sha256Checksum } from "./rf-integrity.js";
import type { ScenarioCloneIdMap } from "./scenarios.js";
import { canonicalEqual, checksum, cloneJson } from "./serialization.js";

/** Rebinds local snapshot identities explicitly; numerical outputs are preserved, never rerun. */
export function clonePmpEvaluations(
  state: ProjectState,
  sourceState: ProjectState,
  records: PmpEvaluationRecord[],
  ids: ScenarioCloneIdMap,
  topologyCommands: ProjectCommand[],
  provenance: Provenance,
): ProjectCommand[] {
  if (records.length === 0) return [];
  let target = cloneJson(state);
  for (const command of topologyCommands) {
    if (command.type !== "put-entity") throw new Error("PMP clone expects topology upserts");
    target = applyRecordedEvent(target, {
      type: "entity.upserted",
      entityType: command.entityType,
      after: command.entity,
    });
  }
  return records.map((original): ProjectCommand => {
    const record = cloneJson(original);
    const equipmentIds = new Set<string>();
    for (const terminal of [
      original.inputs.sector.ap,
      ...original.inputs.subscribers.map((s) => s.terminal),
    ]) {
      if (terminal.antennaEquipmentId) equipmentIds.add(terminal.antennaEquipmentId);
      const radioId = sourceState.devices.find(({ id }) => id === terminal.deviceId)?.equipmentId;
      if (radioId) equipmentIds.add(radioId);
    }
    if (
      [...equipmentIds].some(
        (id) =>
          !canonicalEqual(
            sourceState.equipment.find((e) => e.id === id),
            state.equipment.find((e) => e.id === id),
          ),
      )
    )
      record.status = "stale";

    const identity = (id: string) =>
      `pmp-clone:${checksum([ids.scenarioId, original.id, id]).slice(8)}`;
    const map = (values: Record<string, string>, id: string): string => {
      const mapped = values[id];
      if (!mapped) throw new Error(`PMP clone reference '${id}' is outside the source scenario`);
      return mapped;
    };
    record.id = identity(original.id);
    if (target.pmpEvaluations?.some(({ id }) => id === record.id))
      throw new Error("PMP clone identity collision");
    record.scenarioId = ids.scenarioId;
    for (const terminal of [
      record.inputs.sector.ap,
      ...record.inputs.subscribers.map((s) => s.terminal),
    ]) {
      terminal.siteId = map(ids.sites, terminal.siteId);
      if (terminal.deviceId) terminal.deviceId = map(ids.devices, terminal.deviceId);
    }
    record.inputs.sector.id = identity(record.inputs.sector.id);
    for (const subscriber of record.inputs.subscribers) subscriber.id = identity(subscriber.id);
    for (const association of record.inputs.associations) {
      association.sectorId = record.inputs.sector.id;
      association.subscriberId = identity(association.subscriberId);
    }
    for (const emitter of record.inputs.interference.emitters)
      for (const power of emitter.receivedPowerDbmBySubscriber)
        power.subscriberId = identity(power.subscriberId);
    for (const result of record.outputs.subscribers)
      result.subscriberId = identity(result.subscriberId);
    record.inputs.interference.id = identity(record.inputs.interference.id);
    record.inputs.capacity.id = identity(record.inputs.capacity.id);
    record.inputs.subscribers.sort((a, b) => a.id.localeCompare(b.id));
    record.inputs.associations.sort((a, b) => a.subscriberId.localeCompare(b.subscriberId));
    record.outputs.subscribers.sort((a, b) => a.subscriberId.localeCompare(b.subscriberId));
    record.outputs.subscriberSetDigest = pmpSubscriberSetDigest(record.inputs);
    record.inputChecksum = sha256Checksum(record.inputs);
    record.outputChecksum = sha256Checksum(record.outputs);
    const fingerprint = pmpDependencyFingerprint(target, record.scenarioId, record.inputs);
    if (!fingerprint) throw new Error("PMP clone dependencies cannot be resolved");
    record.dependencyFingerprint = fingerprint;
    record.provenance = {
      ...provenance,
      source: `PMP clone of ${original.id}; input ${original.inputChecksum}; output ${original.outputChecksum}`,
      method: "derived",
    };
    return { type: "put-entity", entityType: "pmpEvaluation", entity: record };
  });
}
