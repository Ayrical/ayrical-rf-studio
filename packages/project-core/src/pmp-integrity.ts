import type { ProjectLedger, ProjectState } from "./domain.js";
import type { PmpEvaluationInput, PmpEvaluationRecord } from "./pmp.js";
import { sha256Checksum } from "./rf-integrity.js";

export function pmpSubscriberSetDigest(input: PmpEvaluationInput): string {
  return sha256Checksum({
    subscribers: [...input.subscribers].sort((a, b) => a.id.localeCompare(b.id)),
    associations: [...input.associations].sort((a, b) =>
      a.subscriberId.localeCompare(b.subscriberId),
    ),
  });
}

/** Missing live dependencies produce no fingerprint; callers must fail closed. */
export function pmpDependencyFingerprint(
  state: ProjectState,
  scenarioId: string,
  input: PmpEvaluationInput,
): string | undefined {
  if (!state.scenarios.some(({ id }) => id === scenarioId)) return undefined;
  const terminals = [input.sector.ap, ...input.subscribers.map((s) => s.terminal)];
  const dependencies = [];
  for (const terminal of terminals) {
    const site = state.sites.find(({ id }) => id === terminal.siteId);
    if (!site || site.scenarioId !== scenarioId) return undefined;
    const device = terminal.deviceId
      ? state.devices.find(({ id }) => id === terminal.deviceId)
      : null;
    if (
      terminal.deviceId &&
      (!device || device.siteId !== site.id || device.scenarioId !== scenarioId)
    )
      return undefined;
    const antenna = terminal.antennaEquipmentId
      ? state.equipment.find(({ id }) => id === terminal.antennaEquipmentId)
      : null;
    if (terminal.antennaEquipmentId && !antenna) return undefined;
    const radio = device?.equipmentId
      ? state.equipment.find(({ id }) => id === device.equipmentId)
      : null;
    if (device?.equipmentId && !radio) return undefined;
    dependencies.push({
      siteId: site.id,
      location: site.location,
      groundElevationM: site.groundElevationM ?? null,
      device,
      antenna,
      radio,
    });
  }
  return sha256Checksum({ scenarioId, dependencies });
}

export function pmpEvaluationIsCurrent(state: ProjectState, record: PmpEvaluationRecord): boolean {
  return (
    record.status === "complete" &&
    pmpDependencyFingerprint(state, record.scenarioId, record.inputs) ===
      record.dependencyFingerprint
  );
}

/** Identity and evidence are immutable; only current/stale classification may advance. */
export function pmpImmutableChecksum(record: PmpEvaluationRecord): string {
  const { status: _status, ...evidence } = record;
  return sha256Checksum(evidence);
}

/** Includes deleted records: undo removes a current view, not an immutable scientific identity. */
export function retainedPmpIdentities(ledger: ProjectLedger): Map<string, string> {
  const identities = new Map<string, string>();
  const remember = (record: PmpEvaluationRecord) => {
    const fingerprint = pmpImmutableChecksum(record);
    const prior = identities.get(record.id);
    if (prior !== undefined && prior !== fingerprint)
      throw new Error(`PMP evaluation '${record.id}' reuses an immutable retained identity`);
    identities.set(record.id, fingerprint);
  };
  for (const record of ledger.snapshots[0]?.state.pmpEvaluations ?? []) remember(record);
  for (const transaction of ledger.transactions)
    for (const event of transaction.events) {
      if (
        (event.type === "entity.upserted" || event.type === "entity.deleted") &&
        event.entityType === "pmpEvaluation"
      ) {
        if (event.before) remember(event.before as PmpEvaluationRecord);
        if (event.type === "entity.upserted") remember(event.after as PmpEvaluationRecord);
      }
    }
  return identities;
}
