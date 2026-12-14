import type {
  EntityType,
  ProjectEntity,
  ProjectEvent,
  ProjectState,
  Transaction,
} from "./domain.js";
import { cloneJson } from "./serialization.js";

interface TransactionEntityRecord {
  entityType: EntityType;
  entity: ProjectEntity;
}

export interface ProjectEventScenarioImpact {
  eventIndex: number;
  entityType: EntityType | "project";
  entityIds: string[];
  scenarioIds: string[];
}

export interface TransactionScenarioImpact {
  transaction: Transaction;
  events: ProjectEventScenarioImpact[];
  affectedScenarioIds: string[];
}

export type ScenarioMutationBlock =
  | "project-wide"
  | "outside-scenario"
  | "shared-equipment"
  | "unresolved";

export type StructuralScenarioMutationBlock = Exclude<ScenarioMutationBlock, "outside-scenario">;

export interface StructuralScenarioMutationBlockResult {
  event: ProjectEventScenarioImpact;
  mutationBlock: StructuralScenarioMutationBlock;
}

/**
 * A scenario-safe audit view. Integrity checksums are deliberately absent because they authenticate
 * the complete ledger transaction, not this event projection.
 */
export interface ScenarioTransactionView {
  view: "scenario-transaction";
  integrity: "redacted";
  scenarioId: string;
  id: string;
  actorId: string;
  actorType: Transaction["actorType"];
  occurredAt: string;
  expectedRevision?: number;
  reason?: string;
  revertsTransactionId?: string;
  baseRevision: number;
  committedRevision: number;
  events: ProjectEvent[];
}

export interface ScopedTransactionResult {
  view?: ScenarioTransactionView;
  mutationBlock?: ScenarioMutationBlock;
}

function eventEntityRecords(event: ProjectEvent): TransactionEntityRecord[] {
  if (event.type === "project.updated" || event.type === "revision.named") return [];
  const entities: ProjectEntity[] =
    event.type === "entity.deleted"
      ? [event.before]
      : event.before === undefined
        ? [event.after]
        : [event.before, event.after];
  return entities.map((entity) => ({ entityType: event.entityType, entity }));
}

function addToIndex(index: Map<string, Set<string>>, key: string, value: string): void {
  const values = index.get(key);
  if (values) values.add(value);
  else index.set(key, new Set([value]));
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function transactionOwnershipRecords(
  state: ProjectState,
  transaction: Transaction,
): TransactionEntityRecord[] {
  return [
    ...state.devices.map((entity) => ({ entityType: "device" as const, entity })),
    ...state.interfaces.map((entity) => ({ entityType: "interface" as const, entity })),
    ...transaction.events.flatMap(eventEntityRecords),
  ];
}

function ownershipIndexes(
  state: ProjectState,
  transaction: Transaction,
): {
  deviceScenarios: Map<string, Set<string>>;
  interfaceDevices: Map<string, Set<string>>;
} {
  const deviceScenarios = new Map<string, Set<string>>();
  const interfaceDevices = new Map<string, Set<string>>();
  for (const { entityType, entity } of transactionOwnershipRecords(state, transaction)) {
    if (entityType === "device" && "scenarioId" in entity)
      addToIndex(deviceScenarios, entity.id, entity.scenarioId);
    if (entityType === "interface" && "deviceId" in entity)
      addToIndex(interfaceDevices, entity.id, entity.deviceId);
  }
  return { deviceScenarios, interfaceDevices };
}

function scenariosForEntity(
  entityType: EntityType,
  entity: ProjectEntity,
  indexes: ReturnType<typeof ownershipIndexes>,
): string[] {
  if (entityType === "scenario") return [entity.id];
  if ("scenarioId" in entity) return [entity.scenarioId];
  if (entityType === "interface" && "deviceId" in entity)
    return sorted(indexes.deviceScenarios.get(entity.deviceId) ?? []);
  if (entityType === "ipAddress" && "interfaceId" in entity) {
    const deviceIds = indexes.interfaceDevices.get(entity.interfaceId) ?? [];
    return sorted(
      [...deviceIds].flatMap((deviceId) => [...(indexes.deviceScenarios.get(deviceId) ?? [])]),
    );
  }
  return [];
}

function equipmentReferenceRecords(
  state: ProjectState,
  transaction: Transaction,
): TransactionEntityRecord[] {
  return [
    ...state.devices.map((entity) => ({ entityType: "device" as const, entity })),
    ...state.rfLinks.map((entity) => ({ entityType: "rfLink" as const, entity })),
    ...(state.pmpEvaluations ?? []).map((entity) => ({
      entityType: "pmpEvaluation" as const,
      entity,
    })),
    ...state.rfDesigns.map((entity) => ({ entityType: "rfDesign" as const, entity })),
    ...transaction.events.flatMap(eventEntityRecords),
  ];
}

function equipmentScenarioIndex(
  state: ProjectState,
  transaction: Transaction,
): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const { entityType, entity } of equipmentReferenceRecords(state, transaction)) {
    if (!("scenarioId" in entity)) continue;
    const scenarioId = entity.scenarioId;
    if (entityType === "pmpEvaluation" && "inputs" in entity && "sector" in entity.inputs) {
      const record = entity as import("./pmp.js").PmpEvaluationRecord;
      for (const terminal of [
        record.inputs.sector.ap,
        ...record.inputs.subscribers.map((s) => s.terminal),
      ]) {
        if (terminal.antennaEquipmentId) addToIndex(index, terminal.antennaEquipmentId, scenarioId);
      }
    }
    if (entityType === "device" && "equipmentId" in entity && entity.equipmentId)
      addToIndex(index, entity.equipmentId, scenarioId);
    if (entityType === "rfLink" && "endpointA" in entity) {
      if ("antennaEquipmentId" in entity.endpointA && entity.endpointA.antennaEquipmentId)
        addToIndex(index, entity.endpointA.antennaEquipmentId, scenarioId);
      if ("antennaEquipmentId" in entity.endpointB && entity.endpointB.antennaEquipmentId)
        addToIndex(index, entity.endpointB.antennaEquipmentId, scenarioId);
    }
    if (
      entityType === "rfDesign" &&
      "endpointA" in entity &&
      "radio" in entity.endpointA &&
      "radio" in entity.endpointB
    ) {
      for (const equipmentId of [
        entity.endpointA.radio.equipmentId,
        entity.endpointA.antenna.equipmentId,
        entity.endpointB.radio.equipmentId,
        entity.endpointB.antenna.equipmentId,
      ]) {
        if (equipmentId) addToIndex(index, equipmentId, scenarioId);
      }
    }
  }
  return index;
}

/** Resolves every transaction event to its canonical scenario ownership at the supplied state. */
export function analyzeTransactionScenarioImpact(
  state: ProjectState,
  transaction: Transaction,
): TransactionScenarioImpact {
  const indexes = ownershipIndexes(state, transaction);
  const equipmentScenarios = equipmentScenarioIndex(state, transaction);
  const events = transaction.events.map((event, eventIndex): ProjectEventScenarioImpact => {
    if (event.type === "revision.named") {
      return {
        eventIndex,
        entityType: "project",
        entityIds: [event.revision.id],
        scenarioIds: event.revision.scenarioId === undefined ? [] : [event.revision.scenarioId],
      };
    }
    if (event.type === "project.updated") {
      return { eventIndex, entityType: "project", entityIds: [event.after.id], scenarioIds: [] };
    }
    const records = eventEntityRecords(event);
    const entityIds = sorted(records.map(({ entity }) => entity.id));
    const scenarioIds =
      event.entityType === "equipment"
        ? sorted(entityIds.flatMap((entityId) => [...(equipmentScenarios.get(entityId) ?? [])]))
        : sorted(
            records.flatMap(({ entityType, entity }) =>
              scenariosForEntity(entityType, entity, indexes),
            ),
          );
    return { eventIndex, entityType: event.entityType, entityIds, scenarioIds };
  });
  return {
    transaction,
    events,
    affectedScenarioIds: sorted(events.flatMap(({ scenarioIds }) => scenarioIds)),
  };
}

/** Finds an event that cannot be contained within any single writable scenario. */
export function structuralScenarioMutationBlock(
  events: readonly ProjectEventScenarioImpact[],
): StructuralScenarioMutationBlockResult | undefined {
  for (const event of events) {
    if (event.entityType === "project") return { event, mutationBlock: "project-wide" };
    if (event.scenarioIds.length === 0) return { event, mutationBlock: "unresolved" };
    if (event.entityType === "equipment" && event.scenarioIds.length > 1) {
      return { event, mutationBlock: "shared-equipment" };
    }
  }
  return undefined;
}

function mutationBlockForScenario(
  events: readonly ProjectEventScenarioImpact[],
  scenarioId: string,
): ScenarioMutationBlock | undefined {
  for (const event of events) {
    const structuralBlock = structuralScenarioMutationBlock([event]);
    if (structuralBlock) return structuralBlock.mutationBlock;
    if (!event.scenarioIds.includes(scenarioId)) return "outside-scenario";
    if (event.entityType !== "equipment" && event.scenarioIds.some((id) => id !== scenarioId))
      return "outside-scenario";
  }
  return undefined;
}

/** Builds the redacted audit view and mutation decision from the same canonical impact model. */
export function scopeTransactionToScenario(
  impact: TransactionScenarioImpact,
  scenarioId: string,
): ScopedTransactionResult {
  const mutationBlock = mutationBlockForScenario(impact.events, scenarioId);
  const mutationResult = mutationBlock === undefined ? {} : { mutationBlock };
  const visibleEventIndexes = new Set(
    impact.events.flatMap((event) => {
      const visible =
        event.entityType === "equipment"
          ? event.scenarioIds.includes(scenarioId)
          : event.scenarioIds.length === 1 && event.scenarioIds[0] === scenarioId;
      return visible ? [event.eventIndex] : [];
    }),
  );
  const transaction = impact.transaction;
  const events = transaction.events.filter((_, index) => visibleEventIndexes.has(index));
  if (events.length === 0) return mutationResult;
  const fullyVisible = events.length === transaction.events.length;
  return {
    view: {
      view: "scenario-transaction",
      integrity: "redacted",
      scenarioId,
      id: transaction.id,
      actorId: transaction.actorId,
      actorType: transaction.actorType,
      occurredAt: transaction.occurredAt,
      ...(transaction.expectedRevision === undefined
        ? {}
        : { expectedRevision: transaction.expectedRevision }),
      ...(fullyVisible && transaction.reason !== undefined ? { reason: transaction.reason } : {}),
      ...(fullyVisible && transaction.revertsTransactionId !== undefined
        ? { revertsTransactionId: transaction.revertsTransactionId }
        : {}),
      baseRevision: transaction.baseRevision,
      committedRevision: transaction.committedRevision,
      events: cloneJson(events),
    },
    ...mutationResult,
  };
}
