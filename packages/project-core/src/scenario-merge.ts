import type {
  EntityType,
  JsonValue,
  ProjectCommand,
  ProjectEntity,
  ProjectLedger,
  ProjectState,
  Provenance,
  Scenario,
  ScenarioForkManifest,
} from "./domain.js";
import { MAX_SCENARIO_CLONE_COMMANDS } from "./domain.js";
import {
  commitTransaction,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  stateAtRevision,
} from "./history.js";
import { type ScenarioFieldChange, scenarioFieldChanges } from "./scenario-fields.js";
import { planCloneScenario, projectScenario } from "./scenarios.js";
import { canonicalStringify, checksum, cloneJson } from "./serialization.js";

const COLLECTIONS = {
  sites: "site",
  devices: "device",
  interfaces: "interface",
  ipPrefixes: "ipPrefix",
  ipAddresses: "ipAddress",
  rfLinks: "rfLink",
} as const;
type Collection = keyof typeof COLLECTIONS;
type RecordValue = Record<string, JsonValue>;
export type ScenarioMergeField = ScenarioFieldChange;
export interface ScenarioMergeChange {
  entityType: EntityType;
  entityId: string;
  label: string;
  action: "add" | "change" | "remove";
  fields: ScenarioMergeField[];
}
export interface ScenarioMergePreview {
  sourceScenarioId: string;
  targetScenarioId: string;
  sourceName: string;
  targetName: string;
  revision: number;
  token: string;
  changes: ScenarioMergeChange[];
  conflicts: string[];
  ready: boolean;
  evidencePolicy: string;
}

function content(entity: ProjectEntity | undefined): RecordValue | undefined {
  if (!entity) return undefined;
  const {
    id: _id,
    provenance: _provenance,
    scenarioId: _scenario,
    ...rest
  } = entity as unknown as RecordValue;
  return rest;
}
function same(a: unknown, b: unknown): boolean {
  return canonicalStringify(a ?? null) === canonicalStringify(b ?? null);
}
function label(entity: ProjectEntity): string {
  const value = entity as unknown as RecordValue;
  return String(value.name ?? value.cidr ?? value.address ?? "Unnamed record");
}
function remap(
  entity: ProjectEntity,
  collection: Collection,
  manifest: ScenarioForkManifest,
  targetId: string,
): ProjectEntity {
  const value = cloneJson(entity) as unknown as RecordValue;
  const map = (key: Collection, id: JsonValue | undefined): JsonValue | undefined => {
    if (typeof id !== "string") return id;
    const mapped = Object.hasOwn(manifest[key], id) ? manifest[key][id] : undefined;
    if (typeof mapped !== "string")
      throw new Error(
        "A topology reference has no safe destination mapping. Review the alternative's connections.",
      );
    return mapped;
  };
  value.id = map(collection, value.id) as string;
  if ("scenarioId" in value) value.scenarioId = targetId;
  if (collection === "devices") value.siteId = map("sites", value.siteId) as string;
  if (collection === "interfaces") value.deviceId = map("devices", value.deviceId) as string;
  if (collection === "ipAddresses") {
    value.interfaceId = map("interfaces", value.interfaceId) as string;
    if (value.prefixId) value.prefixId = map("ipPrefixes", value.prefixId) as string;
  }
  if (collection === "rfLinks")
    for (const key of ["endpointA", "endpointB"]) {
      const endpoint = value[key] as RecordValue;
      endpoint.siteId = map("sites", endpoint.siteId) as string;
      if (endpoint.deviceId) endpoint.deviceId = map("devices", endpoint.deviceId) as string;
      if (endpoint.interfaceId)
        endpoint.interfaceId = map("interfaces", endpoint.interfaceId) as string;
    }
  return value as unknown as ProjectEntity;
}

function verifiedForkManifest(
  fork: ProjectState,
  created: ProjectState,
  source: Scenario,
  target: Scenario,
  provenance: Provenance,
): ScenarioForkManifest {
  const original = created.scenarios.find(({ id }) => id === source.id);
  if (!original) throw new Error("The recorded alternative is missing.");
  const expected = planCloneScenario(
    fork,
    { sourceScenarioId: target.id, target: { id: source.id, name: original.name } },
    provenance,
  );
  const manifest = {
    sourceScenarioId: target.id,
    ...Object.fromEntries(
      Object.keys(COLLECTIONS).map((key) => [
        key,
        Object.assign(
          Object.create(null) as Record<string, string>,
          Object.fromEntries(
            Object.entries(expected.idMap[key as Collection]).map(([a, b]) => [b, a]),
          ),
        ),
      ]),
    ),
  } as ScenarioForkManifest;
  if (original.baseScenarioId !== target.id)
    throw new Error("Recorded fork target does not match the selected destination.");
  if (original?.forkManifest && !same(original.forkManifest, manifest))
    throw new Error("Fork identity differs from the recorded clone.");
  if (source.forkManifest && !same(source.forkManifest, manifest))
    throw new Error("Fork identity changed after cloning.");
  const born = projectScenario(created, source.id).state;
  const base = projectScenario(fork, target.id).state;
  for (const key of Object.keys(COLLECTIONS) as Collection[]) {
    if (born[key].length !== base[key].length)
      throw new Error("The creation transaction is not an exact materialized clone.");
    const baseById = new Map(base[key].map((entity) => [entity.id, entity]));
    for (const entity of born[key]) {
      const mapped = remap(entity, key, manifest, target.id);
      if (!baseById.has(mapped.id) || !same(content(mapped), content(baseById.get(mapped.id))))
        throw new Error("The creation transaction is not an exact materialized clone.");
    }
  }
  return manifest;
}

/** Whole-record conflict detection against a provable retained fork; never natural-key matching. */
function prepare(
  ledger: ProjectLedger,
  sourceScenarioId: string,
  targetScenarioId: string,
  provenance: Provenance,
) {
  const state = currentState(ledger);
  const source = state.scenarios.find(({ id }) => id === sourceScenarioId);
  const target = state.scenarios.find(({ id }) => id === targetScenarioId);
  if (!source || !target || source.id === target.id)
    throw new Error("Choose an alternative and its original scenario.");
  const conflicts: string[] = [];
  const changes: ScenarioMergeChange[] = [];
  const commands: ProjectCommand[] = [];
  const finish = () => {
    const preview: ScenarioMergePreview = {
      sourceScenarioId,
      targetScenarioId,
      sourceName: source.name,
      targetName: target.name,
      revision: currentSnapshot(ledger).revision,
      token: checksum({
        head: currentSnapshot(ledger).checksum,
        revision: currentSnapshot(ledger).revision,
        sourceScenarioId,
        targetScenarioId,
      }),
      changes,
      conflicts,
      ready: conflicts.length === 0 && changes.length > 0 && source.state === "approved",
      evidencePolicy:
        "RF results stay in their original scenario. Changed destination inputs invalidate existing evidence. Recalculate affected links after merging. Links with recorded destination evidence cannot be removed by this merge.",
    };
    return { preview, commands };
  };
  if (
    (state.pmpEvaluations ?? []).some(
      (record) => record.scenarioId === source.id || record.scenarioId === target.id,
    )
  ) {
    conflicts.push(
      "PMP evaluation snapshots cannot be merged yet. Keep this alternative for review; recreate the selected sector evaluation in the destination with explicit inputs.",
    );
    return finish();
  }
  if (source.state === "archived" || target.state === "archived")
    conflicts.push("Restore archived scenarios to draft before reviewing a merge.");
  // Undo can remove a clone and its ID can be reused: only the latest incarnation is a fork.
  const creation = ledger.transactions.findLast((transaction) =>
    transaction.events.some(
      (event) =>
        event.type === "entity.upserted" &&
        event.entityType === "scenario" &&
        event.after.id === source.id &&
        event.before === undefined,
    ),
  );
  if (!creation || source.baseScenarioId !== target.id) {
    conflicts.push(
      "This alternative has no verifiable fork from the selected destination. Clone the destination to start a mergeable alternative.",
    );
    return finish();
  }
  const fork = stateAtRevision(ledger, creation.baseRevision);
  let manifest: ScenarioForkManifest;
  try {
    manifest = verifiedForkManifest(
      fork,
      stateAtRevision(ledger, creation.committedRevision),
      source,
      target,
      provenance,
    );
  } catch {
    conflicts.push(
      "The retained history does not prove an exact fork point. Create a fresh alternative from the destination; historical restores cannot be merged automatically.",
    );
    return finish();
  }
  const proposed = projectScenario(state, source.id).state;
  const base = projectScenario(fork, target.id).state;
  const destination = projectScenario(state, target.id).state;
  // New IDs are stable across preview/apply. Refuse collisions rather than reuse an unrelated record.
  for (const key of Object.keys(COLLECTIONS) as Collection[])
    for (const entity of proposed[key]) {
      if (!Object.hasOwn(manifest[key], entity.id)) {
        const id = `scenario-merge:${checksum({ source: source.id, target: target.id, key, id: entity.id })}`;
        if (state[key].some((record) => record.id === id))
          conflicts.push(
            `${label(entity)}: its destination identity already exists. Create a fresh alternative for another merge.`,
          );
        manifest[key][entity.id] = id;
      }
    }
  const deletions: ProjectCommand[] = [];
  for (const key of Object.keys(COLLECTIONS) as Collection[]) {
    const baseById = new Map(base[key].map((entity) => [entity.id, entity]));
    const targetById = new Map(destination[key].map((entity) => [entity.id, entity]));
    const mapped = proposed[key].map((entity) => remap(entity, key, manifest, target.id));
    const proposedById = new Map(mapped.map((entity) => [entity.id, entity]));
    for (const id of new Set([...baseById.keys(), ...proposedById.keys()])) {
      const before = baseById.get(id);
      const after = proposedById.get(id);
      const current = targetById.get(id);
      if (same(content(before), content(after))) continue;
      const record = after ?? before;
      if (!record) continue;
      changes.push({
        entityType: COLLECTIONS[key],
        entityId: id,
        label: label(record),
        action: !before ? "add" : !after ? "remove" : "change",
        fields: scenarioFieldChanges(content(current), content(after)),
      });
      if (!same(content(before), content(current))) {
        conflicts.push(
          `${label(record)}: the destination changed since this alternative was created. Review those changes in a fresh alternative.`,
        );
        continue;
      }
      if (!after) {
        if (
          key === "rfLinks" &&
          (destination.rfDesigns.some((design) => design.rfLinkId === id) ||
            destination.rfCalculations.some((calculation) => calculation.rfLinkId === id))
        ) {
          conflicts.push(
            `${label(record)}: recorded RF evidence prevents removal. Retire this link instead to keep its evidence inspectable.`,
          );
        } else
          deletions.unshift({ type: "delete-entity", entityType: COLLECTIONS[key], entityId: id });
      } else
        commands.push({
          type: "put-entity",
          entityType: COLLECTIONS[key],
          entity: { ...after, provenance: cloneJson(provenance) },
        } as ProjectCommand);
    }
  }
  commands.push(...deletions);
  if (commands.length > MAX_SCENARIO_CLONE_COMMANDS)
    conflicts.push(
      `This merge exceeds the ${MAX_SCENARIO_CLONE_COMMANDS} change limit. Split the work into smaller alternatives.`,
    );
  if (conflicts.length === 0 && commands.length > 0) {
    try {
      // Validate final graph and RF invalidation with the ordinary transaction engine, without saving.
      commitTransaction(ledger, commands, {
        transactionId: `merge-preview:${checksum({ sourceScenarioId, targetScenarioId, revision: currentSnapshot(ledger).revision })}`,
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: provenance.recordedAt,
      });
    } catch (error) {
      conflicts.push(
        `The proposed merge cannot preserve project integrity: ${error instanceof Error ? error.message : "invalid topology"}`,
      );
    }
  }
  return finish();
}
const PREVIEW_PROVENANCE: Provenance = {
  method: "derived",
  actorId: "merge-preview",
  recordedAt: "2000-01-01T00:00:00.000Z",
};
export function previewScenarioMerge(
  ledger: ProjectLedger,
  sourceScenarioId: string,
  targetScenarioId: string,
): ScenarioMergePreview {
  return prepare(ledger, sourceScenarioId, targetScenarioId, PREVIEW_PROVENANCE).preview;
}
export function planMergeScenario(
  ledger: ProjectLedger,
  input: { sourceScenarioId: string; targetScenarioId: string; previewToken: string },
  provenance: Provenance,
): ProjectCommand[] {
  const { preview, commands } = prepare(
    ledger,
    input.sourceScenarioId,
    input.targetScenarioId,
    provenance,
  );
  if (preview.token !== input.previewToken)
    throw new HistoryConflictError(
      "The project changed after this preview. Review the latest changes before merging.",
      "dependency",
    );
  if (!preview.ready)
    throw new HistoryConflictError(
      preview.conflicts[0] ??
        (preview.changes.length === 0
          ? "There are no changes to merge."
          : "Approve the alternative before merging."),
      "dependency",
    );
  return commands;
}
