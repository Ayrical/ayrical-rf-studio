import type {
  EntityType,
  LifecycleState,
  ProjectCommand,
  ProjectState,
  Provenance,
  RfCalculationRecord,
  Scenario,
  ScenarioForkManifest,
} from "./domain.js";
import { MAX_SCENARIO_CLONE_COMMANDS } from "./domain.js";
import { HistoryConflictError } from "./history.js";
import { clonePmpEvaluations } from "./pmp-clone.js";
import { checksum, cloneJson, normalizeProjectState } from "./serialization.js";
import { assertEntity, assertProjectState } from "./validation.js";

const SCENARIO_STATES = ["draft", "in-review", "approved", "archived"] as const;
const RF_CALCULATION_STATUSES = ["blocked", "complete", "partial", "failed", "stale"] as const;
const LINK_LIFECYCLE_STATES: readonly LifecycleState[] = [
  "proposed",
  "quoted",
  "approved",
  "installed",
  "live",
  "retired",
];

export type ScenarioLifecycleState = (typeof SCENARIO_STATES)[number];
type RfCalculationStatus = RfCalculationRecord["status"];

export interface ScenarioCreateInput {
  id: string;
  name: string;
  description?: string;
}

export interface ScenarioUpdatePatch {
  name?: string;
  /** Null deliberately removes an existing description. */
  description?: string | null;
  state?: ScenarioLifecycleState;
}

export interface ScenarioCloneInput {
  sourceScenarioId: string;
  target: ScenarioCreateInput;
}

export interface ScenarioCloneIdMap {
  scenarioId: string;
  sites: Record<string, string>;
  devices: Record<string, string>;
  interfaces: Record<string, string>;
  ipPrefixes: Record<string, string>;
  ipAddresses: Record<string, string>;
  rfLinks: Record<string, string>;
}

export interface OmittedScenarioEvidence {
  entityType: "rfDesign" | "rfCalculation" | "attachment";
  entityId: string;
  reason: string;
}

export interface ScenarioClonePlan {
  commands: ProjectCommand[];
  idMap: ScenarioCloneIdMap;
  omittedEvidence: OmittedScenarioEvidence[];
}

export interface ScenarioProjection {
  /**
   * A valid project state containing only target-owned entities. Scenario metadata for the
   * target's complete base chain is retained solely to keep baseScenarioId references resolved.
   * No base entities are inherited or merged.
   */
  state: ProjectState;
  scenarioId: string;
  baseScenarioIds: string[];
}

export interface ScenarioEntityCounts {
  sites: number;
  devices: number;
  interfaces: number;
  ipPrefixes: number;
  ipAddresses: number;
  rfLinks: number;
  rfDesigns: number;
  rfCalculations: number;
  pmpEvaluations: number;
}

export interface ScenarioSummary {
  scenario: Scenario;
  baseScenarioIds: string[];
  sharedEquipmentCount: number;
  entityCounts: ScenarioEntityCounts;
  rfCalculationStatuses: Record<RfCalculationStatus, number>;
  rfLinkLifecycleStates: Record<LifecycleState, number>;
}

export interface ScenarioSummaryComparison {
  left: ScenarioSummary;
  right: ScenarioSummary;
  /** Right minus left. These are factual record-count differences, not engineering rankings. */
  entityCountDeltas: ScenarioEntityCounts;
  rfCalculationStatusDeltas: Record<RfCalculationStatus, number>;
  rfLinkLifecycleStateDeltas: Record<LifecycleState, number>;
}

const ALLOWED_TRANSITIONS: Record<ScenarioLifecycleState, readonly ScenarioLifecycleState[]> = {
  draft: ["in-review", "archived"],
  "in-review": ["draft", "approved", "archived"],
  approved: ["in-review", "archived"],
  archived: ["draft"],
};

function requiredScenario(state: ProjectState, scenarioId: string): Scenario {
  const scenario = state.scenarios.find(({ id }) => id === scenarioId);
  if (!scenario) throw new Error(`Scenario '${scenarioId}' was not found`);
  return scenario;
}

function assertUniqueScenarioIdentity(
  state: ProjectState,
  id: string,
  name: string,
  excludingId?: string,
): void {
  if (state.scenarios.some((scenario) => scenario.id === id && scenario.id !== excludingId))
    throw new HistoryConflictError(`Scenario '${id}' already exists`, "dependency");
  const normalizedName = name.trim().toLocaleLowerCase("en-US");
  if (
    state.scenarios.some(
      (scenario) =>
        scenario.id !== excludingId &&
        scenario.name.trim().toLocaleLowerCase("en-US") === normalizedName,
    )
  )
    throw new HistoryConflictError(`Scenario name '${name.trim()}' already exists`, "dependency");
}

/**
 * Resolves lineage metadata and rejects missing or cyclic baseScenarioId chains. baseScenarioId is
 * lineage only: callers must never interpret it as an overlay or implicit entity inheritance.
 */
export function scenarioLineage(state: ProjectState, scenarioId: string): Scenario[] {
  const lineage: Scenario[] = [];
  const visited = new Set<string>();
  let current = requiredScenario(state, scenarioId);
  while (true) {
    if (visited.has(current.id))
      throw new Error(`Scenario '${scenarioId}' has a cyclic baseScenarioId chain`);
    visited.add(current.id);
    lineage.push(current);
    if (!current.baseScenarioId) return lineage;
    const base = state.scenarios.find(({ id }) => id === current.baseScenarioId);
    if (!base)
      throw new Error(
        `Scenario '${current.id}' references missing base scenario '${current.baseScenarioId}'`,
      );
    current = base;
  }
}

function assertScenarioDomain(state: ProjectState, scenarioId?: string): void {
  assertProjectState(state);
  if (scenarioId) scenarioLineage(state, scenarioId);
  else for (const scenario of state.scenarios) scenarioLineage(state, scenario.id);
}

function createScenarioEntity(
  state: ProjectState,
  input: ScenarioCreateInput,
  provenance: Provenance,
  baseScenarioId?: string,
): Scenario {
  assertUniqueScenarioIdentity(state, input.id, input.name);
  const entity: Scenario = {
    id: input.id,
    name: input.name.trim(),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(baseScenarioId === undefined ? {} : { baseScenarioId }),
    state: "draft",
    provenance: cloneJson(provenance),
  };
  assertEntity("scenario", entity);
  return entity;
}

/** Creates an empty, materialized scenario. It intentionally cannot declare an implicit base. */
export function planCreateScenario(
  state: ProjectState,
  input: ScenarioCreateInput,
  provenance: Provenance,
): ProjectCommand[] {
  assertScenarioDomain(state);
  return [
    {
      type: "put-entity",
      entityType: "scenario",
      entity: createScenarioEntity(state, input, provenance),
    },
  ];
}

function patchKeys(patch: ScenarioUpdatePatch): void {
  const allowed = new Set(["name", "description", "state"]);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key))
      throw new Error(
        key === "baseScenarioId"
          ? "baseScenarioId is immutable lineage; use a materialized scenario clone"
          : `Unsupported scenario patch field '${key}'`,
      );
  }
  if (Object.keys(patch).length === 0) throw new Error("Scenario patch must contain a change");
}

export function planUpdateScenario(
  state: ProjectState,
  scenarioId: string,
  patch: ScenarioUpdatePatch,
  provenance: Provenance,
): ProjectCommand[] {
  assertScenarioDomain(state, scenarioId);
  patchKeys(patch);
  const before = requiredScenario(state, scenarioId);
  if (patch.name !== undefined)
    assertUniqueScenarioIdentity(state, before.id, patch.name, before.id);
  if (patch.state !== undefined && patch.state !== before.state) {
    if (!SCENARIO_STATES.includes(patch.state))
      throw new Error(`Scenario state '${String(patch.state)}' is not supported`);
    if (!ALLOWED_TRANSITIONS[before.state].includes(patch.state))
      throw new Error(
        `Scenario state cannot transition from '${before.state}' to '${patch.state}'`,
      );
    if (
      patch.state === "archived" &&
      !state.scenarios.some(({ id, state: candidateState }) =>
        id !== before.id ? candidateState !== "archived" : false,
      )
    )
      throw new Error("Cannot archive the project's last non-archived scenario");
  }
  const next: Scenario = cloneJson(before);
  if (patch.name !== undefined) next.name = patch.name.trim();
  if (patch.description === null) delete next.description;
  else if (patch.description !== undefined) next.description = patch.description;
  if (patch.state !== undefined) next.state = patch.state;
  const changed =
    next.name !== before.name ||
    next.description !== before.description ||
    next.state !== before.state;
  if (!changed) throw new Error("Scenario patch does not change the scenario");
  next.provenance = cloneJson(provenance);
  assertEntity("scenario", next);
  return [{ type: "put-entity", entityType: "scenario", entity: next }];
}

export function planArchiveScenario(
  state: ProjectState,
  scenarioId: string,
  provenance: Provenance,
): ProjectCommand[] {
  return planUpdateScenario(state, scenarioId, { state: "archived" }, provenance);
}

function scenarioOwnedCollections(state: ProjectState, scenarioId: string) {
  const sites = state.sites.filter((entity) => entity.scenarioId === scenarioId);
  const devices = state.devices.filter((entity) => entity.scenarioId === scenarioId);
  const deviceIds = new Set(devices.map(({ id }) => id));
  const interfaces = state.interfaces.filter((entity) => deviceIds.has(entity.deviceId));
  const interfaceIds = new Set(interfaces.map(({ id }) => id));
  const ipPrefixes = state.ipPrefixes.filter((entity) => entity.scenarioId === scenarioId);
  const prefixIds = new Set(ipPrefixes.map(({ id }) => id));
  const ipAddresses = state.ipAddresses.filter((entity) => interfaceIds.has(entity.interfaceId));
  for (const address of ipAddresses) {
    if (address.prefixId && !prefixIds.has(address.prefixId))
      throw new Error(
        `IP address '${address.id}' crosses scenario ownership through prefix '${address.prefixId}'`,
      );
  }
  return {
    sites,
    devices,
    interfaces,
    ipPrefixes,
    ipAddresses,
    rfLinks: state.rfLinks.filter((entity) => entity.scenarioId === scenarioId),
    rfDesigns: state.rfDesigns.filter((entity) => entity.scenarioId === scenarioId),
    rfCalculations: state.rfCalculations.filter((entity) => entity.scenarioId === scenarioId),
    attachments: state.attachments?.filter((entity) => entity.scenarioId === scenarioId),
    pmpEvaluations: state.pmpEvaluations?.filter((entity) => entity.scenarioId === scenarioId),
  };
}

export function projectScenario(state: ProjectState, scenarioId: string): ScenarioProjection {
  assertScenarioDomain(state, scenarioId);
  const lineage = scenarioLineage(state, scenarioId);
  const owned = scenarioOwnedCollections(state, scenarioId);
  const projected = normalizeProjectState({
    schemaVersion: state.schemaVersion,
    project: cloneJson(state.project),
    scenarios: cloneJson(lineage),
    sites: cloneJson(owned.sites),
    equipment: cloneJson(state.equipment),
    devices: cloneJson(owned.devices),
    interfaces: cloneJson(owned.interfaces),
    ipPrefixes: cloneJson(owned.ipPrefixes),
    ipAddresses: cloneJson(owned.ipAddresses),
    rfLinks: cloneJson(owned.rfLinks),
    rfDesigns: cloneJson(owned.rfDesigns),
    rfCalculations: cloneJson(owned.rfCalculations),
    ...(owned.attachments === undefined ? {} : { attachments: cloneJson(owned.attachments) }),
    ...(owned.pmpEvaluations === undefined
      ? {}
      : { pmpEvaluations: cloneJson(owned.pmpEvaluations) }),
  });
  assertProjectState(projected);
  return {
    state: projected,
    scenarioId,
    baseScenarioIds: lineage.slice(1).map(({ id }) => id),
  };
}

/** Exact scenario graph plus only shared equipment referenced by that graph. */
export function referencedScenarioState(state: ProjectState, scenarioId: string): ProjectState {
  const projected = projectScenario(state, scenarioId).state;
  const equipmentIds = new Set<string>();
  for (const device of projected.devices) {
    if (device.equipmentId) equipmentIds.add(device.equipmentId);
  }
  for (const link of projected.rfLinks) {
    if (link.endpointA.antennaEquipmentId) equipmentIds.add(link.endpointA.antennaEquipmentId);
    if (link.endpointB.antennaEquipmentId) equipmentIds.add(link.endpointB.antennaEquipmentId);
  }
  for (const record of projected.pmpEvaluations ?? []) {
    for (const terminal of [
      record.inputs.sector.ap,
      ...record.inputs.subscribers.map((s) => s.terminal),
    ]) {
      if (terminal.antennaEquipmentId) equipmentIds.add(terminal.antennaEquipmentId);
    }
  }
  for (const design of projected.rfDesigns) {
    for (const equipmentId of [
      design.endpointA.radio.equipmentId,
      design.endpointA.antenna.equipmentId,
      design.endpointB.radio.equipmentId,
      design.endpointB.antenna.equipmentId,
    ]) {
      if (equipmentId) equipmentIds.add(equipmentId);
    }
  }
  return {
    ...projected,
    equipment: projected.equipment.filter(({ id }) => equipmentIds.has(id)),
  };
}

type CloneCollection = keyof Omit<ScenarioCloneIdMap, "scenarioId">;

const CLONE_ENTITY_TYPES: Record<CloneCollection, EntityType> = {
  sites: "site",
  devices: "device",
  interfaces: "interface",
  ipPrefixes: "ipPrefix",
  ipAddresses: "ipAddress",
  rfLinks: "rfLink",
};

export function scenarioCloneEntityId(
  targetScenarioId: string,
  entityType: EntityType,
  sourceId: string,
): string {
  const digest = checksum([
    "scenario-materialized-clone-v1",
    targetScenarioId,
    entityType,
    sourceId,
  ]);
  return `scenario-clone:${entityType}:${digest.slice("fnv1a64:".length)}`;
}

function mapCloneIds(
  state: ProjectState,
  targetScenarioId: string,
  collections: ReturnType<typeof scenarioOwnedCollections>,
): ScenarioCloneIdMap {
  const emptyMap = (): Record<string, string> => Object.create(null) as Record<string, string>;
  const idMap: ScenarioCloneIdMap = {
    scenarioId: targetScenarioId,
    sites: emptyMap(),
    devices: emptyMap(),
    interfaces: emptyMap(),
    ipPrefixes: emptyMap(),
    ipAddresses: emptyMap(),
    rfLinks: emptyMap(),
  };
  for (const collectionName of Object.keys(CLONE_ENTITY_TYPES) as CloneCollection[]) {
    const entityType = CLONE_ENTITY_TYPES[collectionName];
    const existingIds = new Set(
      entityType === "site"
        ? state.sites.map(({ id }) => id)
        : entityType === "device"
          ? state.devices.map(({ id }) => id)
          : entityType === "interface"
            ? state.interfaces.map(({ id }) => id)
            : entityType === "ipPrefix"
              ? state.ipPrefixes.map(({ id }) => id)
              : entityType === "ipAddress"
                ? state.ipAddresses.map(({ id }) => id)
                : state.rfLinks.map(({ id }) => id),
    );
    const generatedIds = new Set<string>();
    const records = collections[collectionName];
    for (const record of records) {
      const generated = scenarioCloneEntityId(targetScenarioId, entityType, record.id);
      if (existingIds.has(generated))
        throw new Error(`Materialized clone ID '${generated}' already exists`);
      if (generatedIds.has(generated))
        throw new Error(`Materialized clone ID collision for ${entityType} '${record.id}'`);
      generatedIds.add(generated);
      idMap[collectionName][record.id] = generated;
    }
  }
  return idMap;
}

/**
 * Inverts a clone ID map into the persisted source-identity record.
 *
 * Clone IDs are a one-way checksum of the source ID, so once the source scenario leaves the
 * project state nothing can recompute the mapping. Recording it at clone time is the only way a
 * later comparison can tell that a restored scenario and its siblings describe the same records.
 */
function forkManifestFromIdMap(sourceScenarioId: string, idMap: ScenarioCloneIdMap) {
  const invert = (mapping: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(mapping).map(([sourceId, cloneId]) => [cloneId, sourceId]));
  return {
    sourceScenarioId,
    sites: invert(idMap.sites),
    devices: invert(idMap.devices),
    interfaces: invert(idMap.interfaces),
    ipPrefixes: invert(idMap.ipPrefixes),
    ipAddresses: invert(idMap.ipAddresses),
    rfLinks: invert(idMap.rfLinks),
  } satisfies ScenarioForkManifest;
}

function mapped(mapping: Record<string, string>, id: string, label: string): string {
  const result = mapping[id];
  if (!result) throw new Error(`Cannot materialize clone: ${label} '${id}' is outside the source`);
  return result;
}

function cloneProvenance(provenance: Provenance): Provenance {
  return cloneJson(provenance);
}

export function planCloneScenarioFromState(
  currentState: ProjectState,
  sourceState: ProjectState,
  input: ScenarioCloneInput,
  provenance: Provenance,
): ScenarioClonePlan {
  assertScenarioDomain(currentState);
  assertScenarioDomain(sourceState, input.sourceScenarioId);
  if (currentState.project.id !== sourceState.project.id)
    throw new Error("A scenario can be restored only within the same project identity");
  if (input.sourceScenarioId === input.target.id)
    throw new Error("A scenario cannot be cloned onto itself");
  const source = requiredScenario(sourceState, input.sourceScenarioId);
  const retainedLineage = currentState.scenarios.some(({ id }) => id === source.id)
    ? source.id
    : undefined;
  const scenario = createScenarioEntity(currentState, input.target, provenance, retainedLineage);
  const owned = scenarioOwnedCollections(sourceState, source.id);
  const idMap = mapCloneIds(currentState, scenario.id, owned);
  // Persist identity for ordinary clones too; merge and later review must not guess IDs.
  scenario.forkManifest = forkManifestFromIdMap(source.id, idMap);
  assertEntity("scenario", scenario);
  const commands: ProjectCommand[] = [
    { type: "put-entity", entityType: "scenario", entity: scenario },
  ];

  for (const entity of owned.sites)
    commands.push({
      type: "put-entity",
      entityType: "site",
      entity: {
        ...cloneJson(entity),
        id: mapped(idMap.sites, entity.id, "site"),
        scenarioId: scenario.id,
        provenance: cloneProvenance(provenance),
      },
    });
  for (const entity of owned.devices)
    commands.push({
      type: "put-entity",
      entityType: "device",
      entity: {
        ...cloneJson(entity),
        id: mapped(idMap.devices, entity.id, "device"),
        scenarioId: scenario.id,
        siteId: mapped(idMap.sites, entity.siteId, "site"),
        provenance: cloneProvenance(provenance),
      },
    });
  for (const entity of owned.interfaces)
    commands.push({
      type: "put-entity",
      entityType: "interface",
      entity: {
        ...cloneJson(entity),
        id: mapped(idMap.interfaces, entity.id, "interface"),
        deviceId: mapped(idMap.devices, entity.deviceId, "device"),
        provenance: cloneProvenance(provenance),
      },
    });
  for (const entity of owned.ipPrefixes)
    commands.push({
      type: "put-entity",
      entityType: "ipPrefix",
      entity: {
        ...cloneJson(entity),
        id: mapped(idMap.ipPrefixes, entity.id, "IP prefix"),
        scenarioId: scenario.id,
        provenance: cloneProvenance(provenance),
      },
    });
  for (const entity of owned.ipAddresses)
    commands.push({
      type: "put-entity",
      entityType: "ipAddress",
      entity: {
        ...cloneJson(entity),
        id: mapped(idMap.ipAddresses, entity.id, "IP address"),
        interfaceId: mapped(idMap.interfaces, entity.interfaceId, "interface"),
        ...(entity.prefixId
          ? { prefixId: mapped(idMap.ipPrefixes, entity.prefixId, "IP prefix") }
          : {}),
        provenance: cloneProvenance(provenance),
      },
    });
  for (const entity of owned.rfLinks) {
    const endpoint = (value: typeof entity.endpointA) => ({
      ...cloneJson(value),
      siteId: mapped(idMap.sites, value.siteId, "RF endpoint site"),
      ...(value.deviceId
        ? { deviceId: mapped(idMap.devices, value.deviceId, "RF endpoint device") }
        : {}),
      ...(value.interfaceId
        ? { interfaceId: mapped(idMap.interfaces, value.interfaceId, "RF endpoint interface") }
        : {}),
    });
    commands.push({
      type: "put-entity",
      entityType: "rfLink",
      entity: {
        ...cloneJson(entity),
        id: mapped(idMap.rfLinks, entity.id, "RF link"),
        scenarioId: scenario.id,
        endpointA: endpoint(entity.endpointA),
        endpointB: endpoint(entity.endpointB),
        provenance: cloneProvenance(provenance),
      },
    });
  }

  commands.push(
    ...clonePmpEvaluations(
      currentState,
      sourceState,
      owned.pmpEvaluations ?? [],
      idMap,
      commands,
      provenance,
    ),
  );

  if (commands.length > MAX_SCENARIO_CLONE_COMMANDS)
    throw new Error(
      `Scenario clone requires ${commands.length} commands; limit is ${MAX_SCENARIO_CLONE_COMMANDS}`,
    );

  const omittedEvidence: OmittedScenarioEvidence[] = [
    ...(owned.attachments ?? []).map(({ id }) => ({
      entityType: "attachment" as const,
      entityId: id,
      reason:
        "Attachment metadata and bytes remain with the source scenario; review and attach documents explicitly to the cloned targets.",
    })),
    ...owned.rfDesigns.map(({ id }) => ({
      entityType: "rfDesign" as const,
      entityId: id,
      reason:
        "Exact RF design evidence is retained in the source scenario and must be reviewed or recreated for rebound topology IDs.",
    })),
    ...owned.rfCalculations.map(({ id }) => ({
      entityType: "rfCalculation" as const,
      entityId: id,
      reason:
        "Calculation inputs and checksums identify source design/link IDs; recalculate in the cloned scenario.",
    })),
  ];
  return { commands, idMap, omittedEvidence };
}

export function planCloneScenario(
  state: ProjectState,
  input: ScenarioCloneInput,
  provenance: Provenance,
): ScenarioClonePlan {
  return planCloneScenarioFromState(state, state, input, provenance);
}

function zeroRecord<const T extends readonly string[]>(keys: T): Record<T[number], number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<T[number], number>;
}

export function summarizeScenario(state: ProjectState, scenarioId: string): ScenarioSummary {
  const projection = projectScenario(state, scenarioId);
  const owned = scenarioOwnedCollections(projection.state, scenarioId);
  const rfCalculationStatuses = zeroRecord(RF_CALCULATION_STATUSES);
  for (const calculation of owned.rfCalculations) rfCalculationStatuses[calculation.status] += 1;
  const rfLinkLifecycleStates = zeroRecord(LINK_LIFECYCLE_STATES);
  for (const link of owned.rfLinks) rfLinkLifecycleStates[link.state] += 1;
  return {
    scenario: cloneJson(requiredScenario(projection.state, scenarioId)),
    baseScenarioIds: projection.baseScenarioIds,
    sharedEquipmentCount: projection.state.equipment.length,
    entityCounts: {
      sites: owned.sites.length,
      devices: owned.devices.length,
      interfaces: owned.interfaces.length,
      ipPrefixes: owned.ipPrefixes.length,
      ipAddresses: owned.ipAddresses.length,
      rfLinks: owned.rfLinks.length,
      rfDesigns: owned.rfDesigns.length,
      rfCalculations: owned.rfCalculations.length,
      pmpEvaluations: owned.pmpEvaluations?.length ?? 0,
    },
    rfCalculationStatuses,
    rfLinkLifecycleStates,
  };
}

function difference<T extends object>(left: T, right: T): T {
  const leftRecord = left as Record<string, number>;
  const rightRecord = right as Record<string, number>;
  return Object.fromEntries(
    Object.keys(leftRecord).map((key) => [key, (rightRecord[key] ?? 0) - (leftRecord[key] ?? 0)]),
  ) as T;
}

export function compareScenarioSummaries(
  state: ProjectState,
  leftScenarioId: string,
  rightScenarioId: string,
): ScenarioSummaryComparison {
  if (leftScenarioId === rightScenarioId)
    throw new Error("Scenario comparison requires two different scenarios");
  const left = summarizeScenario(state, leftScenarioId);
  const right = summarizeScenario(state, rightScenarioId);
  return {
    left,
    right,
    entityCountDeltas: difference(left.entityCounts, right.entityCounts),
    rfCalculationStatusDeltas: difference(left.rfCalculationStatuses, right.rfCalculationStatuses),
    rfLinkLifecycleStateDeltas: difference(left.rfLinkLifecycleStates, right.rfLinkLifecycleStates),
  };
}
