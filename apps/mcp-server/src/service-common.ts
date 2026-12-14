import { createHash } from "node:crypto";
import { channelWidthAuthorizationWarnings } from "@ayrical-rf/catalog-core";
import {
  analyzeTransactionScenarioImpact,
  cloneJson,
  currentSnapshot,
  type EntityType,
  getEntityCollection,
  importProjectJson,
  type ProjectLedger,
  type ProjectState,
  referencedScenarioState,
  stateAtRevision,
  type Transaction,
} from "@ayrical-rf/project-core";
import { McpServiceError } from "./service-errors.js";
import {
  MAX_PACKAGE_INPUT_BYTES,
  MAX_TEXT_FIELD_LENGTH,
  type WriteResult,
} from "./service-types.js";

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function assertBoundedText(
  value: string,
  name: string,
  maximum = MAX_TEXT_FIELD_LENGTH,
): void {
  if (!value.trim()) throw new McpServiceError("validation_failed", `${name} must not be empty`);
  if (value.length > maximum)
    throw new McpServiceError(
      "validation_failed",
      `${name} exceeds the ${maximum} character limit`,
    );
}

export function transactionNamespace(projectId: string, idempotencyKey: string): string {
  return `mcp_${digest(`${projectId}\0${idempotencyKey}`).slice(0, 24)}_`;
}

export function writeResponse(
  transaction: Transaction,
  ledger: ProjectLedger,
  idempotentReplay: boolean,
  responseWarnings: readonly string[] = [],
): WriteResult {
  const currentRevision = currentSnapshot(ledger).revision;
  const affectedEntityVersions = transaction.events.map((event) => {
    if (event.type === "revision.named") {
      return {
        entity_type: "project" as const,
        entity_id: event.revision.id,
        version: transaction.committedRevision,
      };
    }
    if (event.type === "project.updated") {
      return {
        entity_type: "project" as const,
        entity_id: event.after.id,
        version: transaction.committedRevision,
      };
    }
    const entity = event.type === "entity.upserted" ? event.after : event.before;
    return {
      entity_type: event.entityType,
      entity_id: entity.id,
      version: transaction.committedRevision,
    };
  });
  const warnings = transaction.events.flatMap((event) => {
    if (event.type === "entity.upserted" && event.entityType === "rfLink") {
      if (!("frequencyMHz" in event.after) || !("channelWidthMHz" in event.after)) return [];
      const { frequencyMHz, channelWidthMHz } = event.after;
      if (frequencyMHz === undefined || channelWidthMHz === undefined) return [];
      return channelWidthAuthorizationWarnings({
        regionCode: "US",
        centerFrequencyHz: frequencyMHz * 1_000_000,
        channelWidthHz: channelWidthMHz * 1_000_000,
      }).map(({ message }) => message);
    }
    const deleted = event.type === "entity.deleted" ? event.before : undefined;
    const status =
      deleted !== undefined && "status" in deleted ? String(deleted.status) : undefined;
    if (
      event.type !== "entity.deleted" ||
      event.entityType !== "rfCalculation" ||
      (status !== "blocked" && status !== "failed")
    )
      return [];
    return [`deleted ${status} calculation ${event.before.id}; revert_transaction restores it`];
  });
  warnings.push(...sharedEquipmentRevertWarnings(transaction, ledger));
  warnings.push(...responseWarnings);
  return {
    transaction: cloneJson(transaction),
    committed_revision: transaction.committedRevision,
    current_revision: currentRevision,
    idempotent_replay: idempotentReplay,
    affected_entity_versions: affectedEntityVersions,
    warnings,
    reversal: {
      tool: "revert_transaction",
      arguments: {
        transaction_id: transaction.id,
        expected_revision: currentRevision,
        idempotency_key: `revert:${transaction.id}`,
        reason: `Revert transaction ${transaction.id}`,
      },
    },
  };
}

function equipmentScenarioIds(state: ProjectState, equipmentId: string): string[] {
  const scenarioIds = new Set<string>();
  for (const device of state.devices) {
    if (device.equipmentId === equipmentId) scenarioIds.add(device.scenarioId);
  }
  for (const link of state.rfLinks) {
    if (
      link.endpointA.antennaEquipmentId === equipmentId ||
      link.endpointB.antennaEquipmentId === equipmentId
    ) {
      scenarioIds.add(link.scenarioId);
    }
  }
  for (const design of state.rfDesigns) {
    if (
      design.endpointA.radio.equipmentId === equipmentId ||
      design.endpointA.antenna.equipmentId === equipmentId ||
      design.endpointB.radio.equipmentId === equipmentId ||
      design.endpointB.antenna.equipmentId === equipmentId
    ) {
      scenarioIds.add(design.scenarioId);
    }
  }
  for (const record of state.pmpEvaluations ?? []) {
    if (
      [record.inputs.sector.ap, ...record.inputs.subscribers.map((s) => s.terminal)].some(
        (t) => t.antennaEquipmentId === equipmentId,
      )
    )
      scenarioIds.add(record.scenarioId);
  }
  return [...scenarioIds].sort();
}

function sharedEquipmentRevertWarnings(transaction: Transaction, ledger: ProjectLedger): string[] {
  if (transaction.revertsTransactionId === undefined) return [];
  const rewrittenEquipmentIds = new Set(
    transaction.events.flatMap((event) =>
      event.type === "entity.upserted" &&
      event.entityType === "equipment" &&
      event.before !== undefined
        ? [event.after.id]
        : [],
    ),
  );
  if (rewrittenEquipmentIds.size === 0) return [];
  const original = ledger.transactions.find(({ id }) => id === transaction.revertsTransactionId);
  if (!original) throw new Error("Reversal transaction refers to a missing original transaction");
  const originalImpact = analyzeTransactionScenarioImpact(
    stateAtRevision(ledger, original.committedRevision),
    original,
  );
  const preRevertState = stateAtRevision(ledger, transaction.baseRevision);
  return [...rewrittenEquipmentIds].sort().flatMap((equipmentId) => {
    // A scenario is collateral only if it references the binding now but was not among the
    // scenarios to which the original equipment event resolved, including its before/after records.
    const originalScenarioIds = new Set(
      originalImpact.events.flatMap((event) =>
        event.entityType === "equipment" && event.entityIds.includes(equipmentId)
          ? event.scenarioIds
          : [],
      ),
    );
    const collateralScenarioIds = equipmentScenarioIds(preRevertState, equipmentId).filter(
      (scenarioId) => !originalScenarioIds.has(scenarioId),
    );
    if (collateralScenarioIds.length === 0) return [];
    return [
      `shared-equipment-reverted:${JSON.stringify({
        equipment_id: equipmentId,
        collateral_scenario_ids: collateralScenarioIds,
      })}`,
    ];
  });
}

export const ENTITY_TYPES = [
  "scenario",
  "site",
  "equipment",
  "device",
  "interface",
  "ipPrefix",
  "ipAddress",
  "rfLink",
  "rfDesign",
  "rfCalculation",
  "pmpEvaluation",
] as const satisfies readonly EntityType[];

export function entityCounts(state: ProjectState): Record<string, number> {
  return Object.fromEntries(
    ENTITY_TYPES.map((entityType) => [entityType, getEntityCollection(state, entityType).length]),
  );
}

export { referencedScenarioState };

export function assertScenarioWritable(state: ProjectState, scenarioId: string): void {
  const scenario = state.scenarios.find(({ id }) => id === scenarioId);
  if (!scenario) throw new McpServiceError("not_found", `Scenario '${scenarioId}' was not found`);
  if (scenario.state === "archived") {
    throw new McpServiceError(
      "dependency_conflict",
      `Scenario '${scenarioId}' is archived and read-only; explicitly restore it to draft with update_scenario before changing its records`,
    );
  }
}

export function assertEquipmentNotReferencedByArchivedScenario(
  state: ProjectState,
  equipmentId: string,
): void {
  const archived = new Set(
    state.scenarios.filter(({ state: status }) => status === "archived").map(({ id }) => id),
  );
  const referenced =
    (state.pmpEvaluations ?? []).some(
      (r) =>
        archived.has(r.scenarioId) &&
        [r.inputs.sector.ap, ...r.inputs.subscribers.map((s) => s.terminal)].some(
          (t) => t.antennaEquipmentId === equipmentId,
        ),
    ) ||
    state.devices.some(
      ({ scenarioId, equipmentId: referencedId }) =>
        archived.has(scenarioId) && referencedId === equipmentId,
    ) ||
    state.rfLinks.some(
      ({ scenarioId, endpointA, endpointB }) =>
        archived.has(scenarioId) &&
        (endpointA.antennaEquipmentId === equipmentId ||
          endpointB.antennaEquipmentId === equipmentId),
    ) ||
    state.rfDesigns.some(
      ({ scenarioId, endpointA, endpointB }) =>
        archived.has(scenarioId) &&
        (endpointA.radio.equipmentId === equipmentId ||
          endpointA.antenna.equipmentId === equipmentId ||
          endpointB.radio.equipmentId === equipmentId ||
          endpointB.antenna.equipmentId === equipmentId),
    );
  if (referenced) {
    throw new McpServiceError(
      "dependency_conflict",
      `Equipment '${equipmentId}' is referenced by an archived scenario and is read-only until that scenario is restored to draft`,
    );
  }
}

export function parsePackage(content: string): ProjectLedger {
  if (Buffer.byteLength(content, "utf8") > MAX_PACKAGE_INPUT_BYTES) {
    throw new McpServiceError(
      "validation_failed",
      `Import exceeds the ${MAX_PACKAGE_INPUT_BYTES} byte MCP input limit`,
    );
  }
  return importProjectJson(content, { maxBytes: MAX_PACKAGE_INPUT_BYTES });
}

export function safeFilename(name: string): string {
  const safe = name
    .normalize("NFKD")
    .replace(/[^a-z0-9._-]+/giu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 100);
  return safe || "project";
}
