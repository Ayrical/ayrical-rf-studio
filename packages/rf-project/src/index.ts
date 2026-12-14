import {
  canonicalStringify,
  cloneJson,
  commitTransaction,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  type JsonValue,
  type ProjectCommand,
  type ProjectLedger,
  type ProjectState,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  type RfCalculationRecord,
  type RfDataReference,
  type RfDesignRecord,
  type RfLink,
  type RfLinkUnresolvablePath,
  type RfMissingInput,
  type RfModelIdentity,
  rfCalculationSchema,
  rfDependencyFingerprint,
  rfDesignSchema,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import {
  calculateFreeSpacePathLoss,
  calculateGeodesic,
  RfValidationError,
} from "@ayrical-rf/rf-core";

const PACKAGE_IDENTITY = "@ayrical-rf/rf-project@0.1.0";
const RF_CORE_IMPLEMENTATION = "@ayrical-rf/rf-core@0.1.0";

export const STORED_LINK_FSPL_MODEL = {
  id: "free-space-path-loss",
  version: "1.0.0",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;

export interface RfRecordTransactionOptions {
  transactionId: string;
  expectedRevision: number;
  occurredAt: string;
  reason: string;
  actorId: string;
  actorType: "human" | "agent" | "system";
  provenanceSource?: string;
}

export type RfDesignCreateValue = Omit<
  RfDesignRecord,
  "recordVersion" | "revision" | "dependencyFingerprint" | "provenance"
>;

type PatchableDesignFields = Pick<
  RfDesignRecord,
  | "name"
  | "status"
  | "endpointA"
  | "endpointB"
  | "path"
  | "requestedModels"
  | "missingInputs"
  | "references"
  | "supersededByDesignId"
  | "notes"
>;

export type RfDesignPatchValue = Omit<
  Partial<PatchableDesignFields>,
  "supersededByDesignId" | "notes"
> & {
  supersededByDesignId?: string | null;
  notes?: string | null;
};

export interface CalculateStoredLinkFsplInput {
  rfLinkId: string;
  designId: string;
  calculationId: string;
  designName?: string;
}

export interface RfRecordWorkflowResult {
  ledger: ProjectLedger;
  transactionId: string;
  design: RfDesignRecord;
  calculations: RfCalculationRecord[];
}

export type RfModelAttempt =
  | {
      status: "blocked";
      missingInputs: RfMissingInput[];
      warnings?: string[];
    }
  | {
      status: "complete";
      outputs: Record<string, JsonValue>;
      warnings?: string[];
    }
  | {
      status: "partial";
      outputs: Record<string, JsonValue>;
      missingInputs: RfMissingInput[];
      warnings?: string[];
    }
  | {
      status: "failed";
      failure: NonNullable<RfCalculationRecord["failure"]>;
      warnings?: string[];
    };

export interface RfModelCalculationInput {
  calculationId: string;
  designId: string;
  model: RfModelIdentity;
  /** Exact model input snapshot, including variability and ground parameters when applicable. */
  inputs: Record<string, JsonValue>;
  /** Defaults to the design references; terrain packages should be embedded or checksummed here. */
  references?: RfDataReference[];
  attempt: RfModelAttempt;
}

function source(options: RfRecordTransactionOptions): string {
  return options.provenanceSource?.trim() || PACKAGE_IDENTITY;
}

function validateOptions(options: RfRecordTransactionOptions): void {
  if (!options.transactionId.trim()) throw new Error("RF transaction ID is required");
  if (!options.reason.trim()) throw new Error("RF transaction reason is required");
  if (!options.actorId.trim()) throw new Error("RF transaction actor ID is required");
}

function requiredLink(state: ProjectState, linkId: string): RfLink {
  const link = state.rfLinks.find(({ id }) => id === linkId);
  if (!link) throw new Error(`RF link '${linkId}' was not found`);
  return link;
}

function requiredDesign(state: ProjectState, designId: string): RfDesignRecord {
  const design = state.rfDesigns.find(({ id }) => id === designId);
  if (!design) throw new Error(`RF design '${designId}' was not found`);
  return design;
}

function commitRfCommands(
  ledger: ProjectLedger,
  commands: readonly ProjectCommand[],
  options: RfRecordTransactionOptions,
): ProjectLedger {
  validateOptions(options);
  return commitTransaction(ledger, commands, {
    transactionId: options.transactionId,
    actorId: options.actorId.trim(),
    actorType: options.actorType,
    occurredAt: options.occurredAt,
    expectedRevision: options.expectedRevision,
    reason: options.reason.trim(),
  });
}

function designProvenance(options: RfRecordTransactionOptions) {
  return {
    method:
      options.actorType === "agent"
        ? ("agent" as const)
        : options.actorType === "system"
          ? ("derived" as const)
          : ("manual" as const),
    actorId: options.actorId.trim(),
    recordedAt: options.occurredAt,
    source: source(options),
  };
}

function calculationProvenance(options: RfRecordTransactionOptions) {
  return {
    method: "derived" as const,
    actorId: options.actorId.trim(),
    recordedAt: options.occurredAt,
    source: source(options),
  };
}

function calculationRecord(
  design: RfDesignRecord,
  input: Omit<RfModelCalculationInput, "designId">,
  options: RfRecordTransactionOptions,
): RfCalculationRecord {
  const attempt = input.attempt;
  const invoked = attempt.status !== "blocked";
  return rfCalculationSchema.parse({
    id: input.calculationId,
    recordVersion: RF_CALCULATION_RECORD_VERSION,
    scenarioId: design.scenarioId,
    rfLinkId: design.rfLinkId,
    designId: design.id,
    designRevision: design.revision,
    dependencyFingerprint: design.dependencyFingerprint,
    model: input.model,
    status: attempt.status,
    inputs: input.inputs,
    inputChecksum: sha256Checksum(input.inputs),
    ...(attempt.status === "complete" || attempt.status === "partial"
      ? { outputs: attempt.outputs }
      : {}),
    missingInputs:
      attempt.status === "blocked" || attempt.status === "partial" ? attempt.missingInputs : [],
    warnings: attempt.warnings ?? [],
    references: input.references ?? design.references,
    ...(invoked ? { calculatedAt: options.occurredAt } : {}),
    ...(attempt.status === "failed" ? { failure: attempt.failure } : {}),
    provenance: calculationProvenance(options),
  });
}

/**
 * Builds a schema-validated durable record without committing it. This is the wave-2 integration
 * surface for bundling a model run with other ordinary project commands in one transaction.
 */
export function buildRfCalculationRecord(
  state: ProjectState,
  input: RfModelCalculationInput,
  options: RfRecordTransactionOptions,
): RfCalculationRecord {
  validateOptions(options);
  const design = requiredDesign(state, input.designId);
  if (design.status === "superseded" && input.attempt.status !== "blocked")
    throw new HistoryConflictError(
      `RF design '${design.id}' is superseded; record confident attempts against the current design`,
    );
  const liveFingerprint = rfDependencyFingerprint(state, design.rfLinkId);
  // An unresolved fingerprint means the link's endpoints cannot be resolved; a
  // confident attempt must fail closed rather than skip the staleness guard.
  if (
    (liveFingerprint === undefined || liveFingerprint !== design.dependencyFingerprint) &&
    input.attempt.status !== "blocked"
  )
    throw new HistoryConflictError(
      `RF design '${design.id}' is stale relative to the live RF link; update the design before calculating`,
    );
  return calculationRecord(design, input, options);
}

/** Commits one model-neutral RF attempt as an audited, reversible project transaction. */
export function recordRfModelCalculation(
  ledger: ProjectLedger,
  input: RfModelCalculationInput,
  options: RfRecordTransactionOptions,
): RfRecordWorkflowResult {
  const state = currentState(ledger);
  if (state.rfCalculations.some(({ id }) => id === input.calculationId))
    throw new HistoryConflictError(`RF calculation '${input.calculationId}' already exists`);
  const design = requiredDesign(state, input.designId);
  const calculation = buildRfCalculationRecord(state, input, options);
  const next = commitRfCommands(
    ledger,
    [{ type: "put-entity", entityType: "rfCalculation", entity: calculation }],
    options,
  );
  return {
    ledger: next,
    transactionId: options.transactionId,
    design,
    calculations: [calculation],
  };
}

function staleCalculationCommands(
  state: ProjectState,
  design: RfDesignRecord,
  nextRevision: number,
): ProjectCommand[] {
  const staleReason =
    `RF design '${design.id}' advanced from revision ${design.revision} ` +
    `to ${nextRevision}; this result no longer represents the current design.`;
  return state.rfCalculations
    .filter(({ designId, status }) => designId === design.id && status !== "stale")
    .map((calculation): ProjectCommand => {
      // The project schema deliberately requires stale records to retain a prior output.
      // Blocked and failed attempts have none, so remove them from current state; the
      // compensating transaction still retains their complete before-images.
      if (calculation.status === "blocked" || calculation.status === "failed") {
        return {
          type: "delete-entity",
          entityType: "rfCalculation",
          entityId: calculation.id,
        };
      }
      const warnings = calculation.warnings.includes(staleReason)
        ? calculation.warnings
        : [...calculation.warnings, staleReason];
      return {
        type: "put-entity",
        entityType: "rfCalculation",
        entity: rfCalculationSchema.parse({
          ...calculation,
          status: "stale",
          stalenessReason: staleReason,
          warnings,
        }),
      };
    });
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalStringify(left as JsonValue) === canonicalStringify(right as JsonValue);
}

function engineeringLinkValue(link: RfLink): JsonValue {
  return {
    scenarioId: link.scenarioId,
    kind: link.kind,
    endpointA: link.endpointA,
    endpointB: link.endpointB,
    frequencyMHz: link.frequencyMHz,
    channelWidthMHz: link.channelWidthMHz,
    ...(link.txPowerDbm === undefined ? {} : { txPowerDbm: link.txPowerDbm }),
    ...(link.polarization === undefined ? {} : { polarization: link.polarization }),
    ...(link.targetAvailabilityPercent === undefined
      ? {}
      : { targetAvailabilityPercent: link.targetAvailabilityPercent }),
  } as unknown as JsonValue;
}

/**
 * Adds RF-record consistency commands to a topology mutation without committing it.
 *
 * Engineering changes stale output-bearing calculations. Destructive changes cascade durable
 * records only when retaining them would create invalid references. The caller commits the
 * returned commands with the original topology commands, making the whole change reversible as
 * one audited transaction.
 */
export function reconcileRfRecordsForTopologyCommands(
  ledger: ProjectLedger,
  commands: readonly ProjectCommand[],
): ProjectCommand[] {
  const state = currentState(ledger);
  const impactedLinkIds = new Set<string>();
  const cascadeLinkIds = new Set<string>();
  const deletedDeviceIds = new Set<string>();
  const deletedEquipmentIds = new Set<string>();
  const devicesById = new Map(state.devices.map((device) => [device.id, device]));

  const impactLinks = (predicate: (link: RfLink) => boolean) => {
    for (const link of state.rfLinks) if (predicate(link)) impactedLinkIds.add(link.id);
  };

  for (const command of commands) {
    if (command.type === "delete-entity") {
      if (command.entityType === "rfLink") cascadeLinkIds.add(command.entityId);
      if (command.entityType === "device") deletedDeviceIds.add(command.entityId);
      if (command.entityType === "equipment") deletedEquipmentIds.add(command.entityId);
      continue;
    }
    if (command.type !== "put-entity") continue;

    if (command.entityType === "rfLink") {
      const before = state.rfLinks.find(({ id }) => id === command.entity.id);
      if (!before) continue;
      if (
        before.scenarioId !== command.entity.scenarioId ||
        before.endpointA.siteId !== command.entity.endpointA.siteId ||
        before.endpointB.siteId !== command.entity.endpointB.siteId
      ) {
        cascadeLinkIds.add(before.id);
      } else if (!sameJson(engineeringLinkValue(before), engineeringLinkValue(command.entity))) {
        impactedLinkIds.add(before.id);
      }
      continue;
    }

    if (command.entityType === "site") {
      const before = state.sites.find(({ id }) => id === command.entity.id);
      if (before && !sameJson(before.location, command.entity.location)) {
        impactLinks(
          ({ endpointA, endpointB }) =>
            endpointA.siteId === before.id || endpointB.siteId === before.id,
        );
      }
      continue;
    }

    if (command.entityType === "device") {
      const before = devicesById.get(command.entity.id);
      if (before && !sameJson(before, command.entity)) {
        impactLinks(
          ({ endpointA, endpointB }) =>
            endpointA.deviceId === before.id || endpointB.deviceId === before.id,
        );
        for (const design of state.rfDesigns) {
          if (
            design.endpointA.radio.deviceId === before.id ||
            design.endpointB.radio.deviceId === before.id
          ) {
            impactedLinkIds.add(design.rfLinkId);
          }
        }
      }
      continue;
    }

    if (command.entityType === "equipment") {
      const before = state.equipment.find(({ id }) => id === command.entity.id);
      if (before && !sameJson(before, command.entity)) {
        impactLinks(({ endpointA, endpointB }) => {
          const endpointUsesEquipment = (endpoint: RfLink["endpointA"]) =>
            endpoint.antennaEquipmentId === before.id ||
            (endpoint.deviceId
              ? devicesById.get(endpoint.deviceId)?.equipmentId === before.id
              : false);
          return endpointUsesEquipment(endpointA) || endpointUsesEquipment(endpointB);
        });
        for (const design of state.rfDesigns) {
          if (
            [design.endpointA, design.endpointB].some(
              ({ radio, antenna }) =>
                radio.equipmentId === before.id || antenna.equipmentId === before.id,
            )
          ) {
            impactedLinkIds.add(design.rfLinkId);
          }
        }
      }
    }
  }

  const cascadeDesignIds = new Set(
    state.rfDesigns
      .filter(
        (design) =>
          cascadeLinkIds.has(design.rfLinkId) ||
          [design.endpointA, design.endpointB].some(
            ({ radio, antenna }) =>
              (radio.deviceId ? deletedDeviceIds.has(radio.deviceId) : false) ||
              (radio.equipmentId ? deletedEquipmentIds.has(radio.equipmentId) : false) ||
              (antenna.equipmentId ? deletedEquipmentIds.has(antenna.equipmentId) : false),
          ),
      )
      .map(({ id }) => id),
  );
  const alreadyDeleted = new Set<string>();
  for (const command of commands) {
    if (command.type === "delete-entity") {
      alreadyDeleted.add(`${command.entityType}:${command.entityId}`);
    }
  }
  const consistencyCommands: ProjectCommand[] = [];

  for (const calculation of state.rfCalculations) {
    if (!cascadeDesignIds.has(calculation.designId)) continue;
    const key = `rfCalculation:${calculation.id}`;
    if (!alreadyDeleted.has(key)) {
      consistencyCommands.push({
        type: "delete-entity",
        entityType: "rfCalculation",
        entityId: calculation.id,
      });
      alreadyDeleted.add(key);
    }
  }
  for (const design of state.rfDesigns) {
    if (!cascadeDesignIds.has(design.id)) continue;
    const key = `rfDesign:${design.id}`;
    if (!alreadyDeleted.has(key)) {
      consistencyCommands.push({
        type: "delete-entity",
        entityType: "rfDesign",
        entityId: design.id,
      });
      alreadyDeleted.add(key);
    }
  }

  for (const design of state.rfDesigns) {
    if (
      cascadeDesignIds.has(design.id) ||
      !impactedLinkIds.has(design.rfLinkId) ||
      design.status === "superseded"
    ) {
      continue;
    }
    const missingInput: RfMissingInput = {
      path: "rfLink.engineeringInputs",
      reason:
        "The stored RF link engineering inputs changed after this exact design snapshot; review the design before recalculating.",
      requiredBy:
        design.requestedModels.length > 0 ? design.requestedModels : [STORED_LINK_FSPL_MODEL.id],
    };
    const alreadyInvalidated = design.missingInputs.some(
      ({ path, reason }) => path === missingInput.path && reason === missingInput.reason,
    );
    if (design.status === "incomplete" && alreadyInvalidated) continue;
    consistencyCommands.push({
      type: "put-entity",
      entityType: "rfDesign",
      entity: rfDesignSchema.parse({
        ...design,
        revision: design.revision + 1,
        status: "incomplete",
        missingInputs: alreadyInvalidated
          ? design.missingInputs
          : [...design.missingInputs, missingInput],
      }),
    });
  }

  for (const calculation of state.rfCalculations) {
    if (
      cascadeDesignIds.has(calculation.designId) ||
      !impactedLinkIds.has(calculation.rfLinkId) ||
      calculation.status === "stale"
    ) {
      continue;
    }
    if (calculation.status === "blocked" || calculation.status === "failed") {
      consistencyCommands.push({
        type: "delete-entity",
        entityType: "rfCalculation",
        entityId: calculation.id,
      });
      continue;
    }
    const staleReason =
      `RF link '${calculation.rfLinkId}' engineering inputs changed after exact design ` +
      "inputs were captured; recalculate before using this result.";
    consistencyCommands.push({
      type: "put-entity",
      entityType: "rfCalculation",
      entity: rfCalculationSchema.parse({
        ...calculation,
        status: "stale",
        stalenessReason: staleReason,
        warnings: calculation.warnings.includes(staleReason)
          ? calculation.warnings
          : [...calculation.warnings, staleReason],
      }),
    });
  }

  return [...consistencyCommands, ...commands];
}

export function createRfDesignRecord(
  ledger: ProjectLedger,
  value: RfDesignCreateValue,
  options: RfRecordTransactionOptions,
): RfRecordWorkflowResult {
  validateOptions(options);
  const state = currentState(ledger);
  if (state.rfDesigns.some(({ id }) => id === value.id))
    throw new HistoryConflictError(`RF design '${value.id}' already exists`);
  const link = requiredLink(state, value.rfLinkId);
  if (link.scenarioId !== value.scenarioId)
    throw new Error(`RF link '${link.id}' belongs to another scenario`);
  const design = rfDesignSchema.parse({
    ...value,
    recordVersion: RF_DESIGN_RECORD_VERSION,
    revision: 1,
    dependencyFingerprint: rfDependencyFingerprint(state, link.id),
    provenance: designProvenance(options),
  });
  const next = commitRfCommands(
    ledger,
    [{ type: "put-entity", entityType: "rfDesign", entity: design }],
    options,
  );
  return { ledger: next, transactionId: options.transactionId, design, calculations: [] };
}

export function updateRfDesignRecord(
  ledger: ProjectLedger,
  designId: string,
  patch: RfDesignPatchValue,
  options: RfRecordTransactionOptions,
): RfRecordWorkflowResult {
  validateOptions(options);
  if (Object.keys(patch).length === 0) throw new Error("RF design patch must not be empty");
  const state = currentState(ledger);
  const before = requiredDesign(state, designId);
  const candidate: Record<string, unknown> = {
    ...before,
    ...patch,
    revision: before.revision + 1,
    dependencyFingerprint:
      rfDependencyFingerprint(state, before.rfLinkId) ?? before.dependencyFingerprint,
    provenance: designProvenance(options),
  };
  if (patch.notes === null) delete candidate.notes;
  if (patch.supersededByDesignId === null) delete candidate.supersededByDesignId;
  const design = rfDesignSchema.parse(candidate);
  const commands: ProjectCommand[] = [
    { type: "put-entity", entityType: "rfDesign", entity: design },
    ...staleCalculationCommands(state, before, design.revision),
  ];
  const next = commitRfCommands(ledger, commands, options);
  return {
    ledger: next,
    transactionId: options.transactionId,
    design,
    calculations: currentState(next).rfCalculations.filter(
      ({ designId: calculationDesignId }) => calculationDesignId === design.id,
    ),
  };
}

interface StoredLinkSnapshot {
  projectId: string;
  projectRevision: number;
  rfLink: RfLink;
  endpointA: { siteId: string; location: { latitude: number; longitude: number } };
  endpointB: { siteId: string; location: { latitude: number; longitude: number } };
}

function storedLinkSnapshot(
  ledger: ProjectLedger,
  state: ProjectState,
  link: RfLink,
): StoredLinkSnapshot {
  const siteA = state.sites.find(({ id }) => id === link.endpointA.siteId);
  const siteB = state.sites.find(({ id }) => id === link.endpointB.siteId);
  if (!siteA) throw new Error(`Site '${link.endpointA.siteId}' was not found`);
  if (!siteB) throw new Error(`Site '${link.endpointB.siteId}' was not found`);
  return {
    projectId: state.project.id,
    projectRevision: currentSnapshot(ledger).revision,
    rfLink: cloneJson(link),
    endpointA: {
      siteId: siteA.id,
      location: { latitude: siteA.location.latitude, longitude: siteA.location.longitude },
    },
    endpointB: {
      siteId: siteB.id,
      location: { latitude: siteB.location.latitude, longitude: siteB.location.longitude },
    },
  };
}

function storedLinkReference(
  snapshot: StoredLinkSnapshot,
  designId: string,
  options: RfRecordTransactionOptions,
): RfDataReference {
  return {
    id: `reference:${designId}:stored-link`,
    kind: "other",
    source: `portable-project:${snapshot.projectId}:rf-link:${snapshot.rfLink.id}`,
    sourceRevision: `project-revision:${snapshot.projectRevision}`,
    checksum: sha256Checksum(snapshot),
    payload: snapshot as unknown as JsonValue,
    coverage: "full",
    provenance: calculationProvenance(options),
  };
}

const SCALAR_LINK_BUDGET_MODEL_ID = "scalar-link-budget";
const CLEARANCE_MODEL_IDS = [
  "fresnel-zone-clearance",
  "terrain-los-effective-earth",
  "itu-r-p530-19-average-terrain-diffraction",
];

/**
 * Where each unresolved RF link input lands in a durable design, and which models cannot run
 * without it. A design derived from a link with unresolved inputs carries these as structured
 * `missingInputs`, which is what makes every model attempt over that link fail closed.
 */
const UNRESOLVED_LINK_INPUT_REQUIREMENTS: Record<
  RfLinkUnresolvablePath,
  { designPaths: string[]; requiredBy: string[] }
> = {
  channelWidthMHz: {
    designPaths: ["path.channelWidthMHz"],
    requiredBy: [SCALAR_LINK_BUDGET_MODEL_ID],
  },
  frequencyMHz: {
    designPaths: ["path.frequencyMHz"],
    requiredBy: [STORED_LINK_FSPL_MODEL.id, SCALAR_LINK_BUDGET_MODEL_ID],
  },
  polarization: {
    designPaths: ["path.polarization"],
    requiredBy: ["itu-r-p530-19-liquid-rain-path-attenuation"],
  },
  targetAvailabilityPercent: {
    designPaths: ["path.targetAvailabilityPercent"],
    requiredBy: [
      "itu-r-p530-19-liquid-rain-path-attenuation",
      "itu-r-p530-19-multipath-non-selective-outage",
    ],
  },
  txPowerDbm: {
    designPaths: ["endpointA.radio.txPowerDbm", "endpointB.radio.txPowerDbm"],
    requiredBy: [SCALAR_LINK_BUDGET_MODEL_ID],
  },
  "endpointA.antennaEquipmentId": {
    designPaths: ["endpointA.antenna.equipmentId"],
    requiredBy: [SCALAR_LINK_BUDGET_MODEL_ID],
  },
  "endpointB.antennaEquipmentId": {
    designPaths: ["endpointB.antenna.equipmentId"],
    requiredBy: [SCALAR_LINK_BUDGET_MODEL_ID],
  },
  "endpointA.antennaHeightM": {
    designPaths: ["endpointA.antenna.heightAglM"],
    requiredBy: CLEARANCE_MODEL_IDS,
  },
  "endpointB.antennaHeightM": {
    designPaths: ["endpointB.antenna.heightAglM"],
    requiredBy: CLEARANCE_MODEL_IDS,
  },
  "endpointA.deviceId": {
    designPaths: ["endpointA.radio.deviceId"],
    requiredBy: [SCALAR_LINK_BUDGET_MODEL_ID],
  },
  "endpointB.deviceId": {
    designPaths: ["endpointB.radio.deviceId"],
    requiredBy: [SCALAR_LINK_BUDGET_MODEL_ID],
  },
};

/** Projects a link's explicitly unresolved inputs onto the durable design's missing-input list. */
export function missingInputsFromLink(link: RfLink): RfMissingInput[] {
  return (link.unresolvedInputs ?? []).flatMap(({ path, reason, sourceValue }) => {
    const requirement = UNRESOLVED_LINK_INPUT_REQUIREMENTS[path];
    return requirement.designPaths.map((designPath) => ({
      path: designPath,
      reason: `RF link '${link.id}' input '${path}' is unresolved: ${reason}${
        sourceValue === undefined ? "" : ` Unresolved source value: ${JSON.stringify(sourceValue)}.`
      }`,
      requiredBy: [...requirement.requiredBy],
    }));
  });
}

function designFromStoredLink(
  snapshot: StoredLinkSnapshot,
  dependencyFingerprint: string,
  input: CalculateStoredLinkFsplInput,
  options: RfRecordTransactionOptions,
): RfDesignRecord {
  const link = snapshot.rfLink;
  const missingInputs = missingInputsFromLink(link);
  const geodesic = calculateGeodesic({
    from: {
      latitudeDegrees: snapshot.endpointA.location.latitude,
      longitudeDegrees: snapshot.endpointA.location.longitude,
    },
    to: {
      latitudeDegrees: snapshot.endpointB.location.latitude,
      longitudeDegrees: snapshot.endpointB.location.longitude,
    },
    provenance: [
      {
        sourceId: `rf-link:${link.id}`,
        sourceType: "derived",
        name: "Stored RF link endpoint geometry",
      },
    ],
  });
  return rfDesignSchema.parse({
    id: input.designId,
    recordVersion: RF_DESIGN_RECORD_VERSION,
    revision: 1,
    scenarioId: link.scenarioId,
    rfLinkId: link.id,
    dependencyFingerprint,
    name: input.designName?.trim() || `${link.name} RF design`,
    status: missingInputs.length > 0 ? "incomplete" : "ready",
    endpointA: {
      radio: {
        ...(link.endpointA.deviceId === undefined ? {} : { deviceId: link.endpointA.deviceId }),
      },
      antenna: {
        ...(link.endpointA.antennaEquipmentId === undefined
          ? {}
          : { equipmentId: link.endpointA.antennaEquipmentId }),
        ...(link.endpointA.antennaHeightM === undefined
          ? {}
          : { heightAglM: link.endpointA.antennaHeightM }),
        ...(link.endpointA.azimuthDeg === undefined
          ? {}
          : { azimuthDeg: link.endpointA.azimuthDeg }),
        ...(link.endpointA.mechanicalTiltDeg === undefined
          ? {}
          : { mechanicalTiltDeg: link.endpointA.mechanicalTiltDeg }),
        ...(link.polarization === undefined ? {} : { polarization: link.polarization }),
      },
    },
    endpointB: {
      radio: {
        ...(link.endpointB.deviceId === undefined ? {} : { deviceId: link.endpointB.deviceId }),
      },
      antenna: {
        ...(link.endpointB.antennaEquipmentId === undefined
          ? {}
          : { equipmentId: link.endpointB.antennaEquipmentId }),
        ...(link.endpointB.antennaHeightM === undefined
          ? {}
          : { heightAglM: link.endpointB.antennaHeightM }),
        ...(link.endpointB.azimuthDeg === undefined
          ? {}
          : { azimuthDeg: link.endpointB.azimuthDeg }),
        ...(link.endpointB.mechanicalTiltDeg === undefined
          ? {}
          : { mechanicalTiltDeg: link.endpointB.mechanicalTiltDeg }),
        ...(link.polarization === undefined ? {} : { polarization: link.polarization }),
      },
    },
    path: {
      ...(link.frequencyMHz === undefined ? {} : { frequencyMHz: link.frequencyMHz }),
      ...(link.channelWidthMHz === undefined ? {} : { channelWidthMHz: link.channelWidthMHz }),
      distanceKm: geodesic.value.distanceMeters / 1_000,
      ...(link.polarization === undefined ? {} : { polarization: link.polarization }),
      ...(link.targetAvailabilityPercent === undefined
        ? {}
        : { targetAvailabilityPercent: link.targetAvailabilityPercent }),
    },
    requestedModels: [STORED_LINK_FSPL_MODEL.id],
    missingInputs,
    references: [storedLinkReference(snapshot, input.designId, options)],
    provenance: {
      method: "derived",
      actorId: options.actorId.trim(),
      recordedAt: options.occurredAt,
      source: source(options),
    },
  });
}

function missingFsplInputs(design: RfDesignRecord): RfMissingInput[] {
  const required: Array<[number | undefined, string]> = [
    [design.path.distanceKm, "path.distanceKm"],
    [design.path.frequencyMHz, "path.frequencyMHz"],
  ];
  const explicitMissing = required
    .filter(([value]) => value === undefined)
    .map(([, path]) => ({
      path,
      reason: "The durable RF design does not contain this explicit FSPL input.",
      requiredBy: [STORED_LINK_FSPL_MODEL.id],
    }));
  const reviewRequired =
    design.status === "incomplete"
      ? design.missingInputs.filter(({ requiredBy }) =>
          requiredBy.includes(STORED_LINK_FSPL_MODEL.id),
        )
      : [];
  return [...explicitMissing, ...reviewRequired].filter(
    (input, index, inputs) => inputs.findIndex(({ path }) => path === input.path) === index,
  );
}

function failure(error: unknown): NonNullable<RfCalculationRecord["failure"]> {
  if (error instanceof RfValidationError) {
    return {
      code: "RF_INPUT_VALIDATION_FAILED",
      message: error.message,
      details: { issues: cloneJson(error.issues) as unknown as JsonValue },
    };
  }
  return {
    code: "RF_MODEL_INVOCATION_FAILED",
    message: error instanceof Error ? error.message : "Unknown RF model failure",
  };
}

function warningText(warning: {
  code: string;
  message: string;
  field?: string | undefined;
}): string {
  return `${warning.code}${warning.field === undefined ? "" : ` (${warning.field})`}: ${warning.message}`;
}

function fsplRecord(
  design: RfDesignRecord,
  calculationId: string,
  options: RfRecordTransactionOptions,
): RfCalculationRecord {
  const distanceMeters =
    design.path.distanceKm === undefined ? undefined : design.path.distanceKm * 1_000;
  const frequencyHz =
    design.path.frequencyMHz === undefined ? undefined : design.path.frequencyMHz * 1_000_000;
  const inputs: Record<string, JsonValue> = {
    designId: design.id,
    designRevision: design.revision,
    dependencyFingerprint: design.dependencyFingerprint,
    rfLinkId: design.rfLinkId,
    ...(distanceMeters === undefined ? {} : { distanceMeters }),
    ...(frequencyHz === undefined ? {} : { frequencyHz }),
    sources: {
      distanceMeters: "rfDesign.path.distanceKm",
      frequencyHz: "rfDesign.path.frequencyMHz",
    },
  };
  const missingInputs = missingFsplInputs(design);
  if (missingInputs.length > 0) {
    return calculationRecord(
      design,
      {
        calculationId,
        model: STORED_LINK_FSPL_MODEL,
        inputs,
        references: design.references,
        attempt: {
          status: "blocked",
          missingInputs,
          warnings: ["No FSPL invocation occurred because explicit design inputs were absent."],
        },
      },
      options,
    );
  }
  try {
    const result = calculateFreeSpacePathLoss({
      distanceMeters: distanceMeters as number,
      frequencyHz: frequencyHz as number,
      provenance: [
        {
          sourceId: `rf-design:${design.id}:${design.revision}`,
          sourceType: "derived",
          name: "Durable RF design snapshot",
        },
      ],
    });
    return calculationRecord(
      design,
      {
        calculationId,
        model: {
          id: result.calculation.id,
          version: result.calculation.version,
          implementation: RF_CORE_IMPLEMENTATION,
        },
        inputs,
        references: design.references,
        attempt: {
          status: "complete",
          outputs: cloneJson(result.value) as unknown as Record<string, JsonValue>,
          warnings: [
            ...result.warnings.map(warningText),
            "Ideal unobstructed far-field free-space loss only; terrain, clutter, atmosphere, fading, and availability were not modeled.",
          ],
        },
      },
      options,
    );
  } catch (error) {
    return calculationRecord(
      design,
      {
        calculationId,
        model: STORED_LINK_FSPL_MODEL,
        inputs,
        references: design.references,
        attempt: {
          status: "failed",
          warnings: ["Ideal FSPL invocation failed; no path-loss output was persisted."],
          failure: failure(error),
        },
      },
      options,
    );
  }
}

/**
 * Atomically creates (or reuses) a durable design snapshot and records an ideal FSPL attempt.
 * Existing designs are never silently refreshed from mutable link fields; their recorded path
 * values are the exact inputs. Call updateRfDesignRecord first when the design itself changes.
 */
export function calculateStoredLinkFspl(
  ledger: ProjectLedger,
  input: CalculateStoredLinkFsplInput,
  options: RfRecordTransactionOptions,
): RfRecordWorkflowResult {
  validateOptions(options);
  const state = currentState(ledger);
  const link = requiredLink(state, input.rfLinkId);
  const existingDesign = state.rfDesigns.find(({ id }) => id === input.designId);
  if (existingDesign && existingDesign.rfLinkId !== link.id)
    throw new HistoryConflictError(`RF design '${existingDesign.id}' belongs to another RF link`);
  if (existingDesign && existingDesign.scenarioId !== link.scenarioId)
    throw new HistoryConflictError(`RF design '${existingDesign.id}' belongs to another scenario`);
  if (existingDesign?.status === "superseded")
    throw new HistoryConflictError(`RF design '${existingDesign.id}' is superseded`);
  const liveDependencyFingerprint = rfDependencyFingerprint(state, link.id);
  if (liveDependencyFingerprint === undefined)
    throw new HistoryConflictError(`RF link '${link.id}' has unresolved endpoint sites`);
  if (
    existingDesign !== undefined &&
    existingDesign.dependencyFingerprint !== liveDependencyFingerprint &&
    existingDesign.status !== "incomplete"
  )
    throw new HistoryConflictError(
      `RF design '${existingDesign.id}' is stale relative to the live RF link; update the design before calculating`,
    );
  if (state.rfCalculations.some(({ id }) => id === input.calculationId))
    throw new HistoryConflictError(`RF calculation '${input.calculationId}' already exists`);

  const design =
    existingDesign ??
    designFromStoredLink(
      storedLinkSnapshot(ledger, state, link),
      liveDependencyFingerprint,
      input,
      options,
    );
  const calculation = fsplRecord(design, input.calculationId, options);
  const commands: ProjectCommand[] = [
    ...(existingDesign
      ? []
      : [{ type: "put-entity" as const, entityType: "rfDesign" as const, entity: design }]),
    { type: "put-entity", entityType: "rfCalculation", entity: calculation },
  ];
  const next = commitRfCommands(ledger, commands, options);
  return {
    ledger: next,
    transactionId: options.transactionId,
    design,
    calculations: [calculation],
  };
}

export * from "./pmp.js";
export * from "./pmp-engine.js";
