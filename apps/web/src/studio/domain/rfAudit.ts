import {
  cloneJson,
  commitTransaction,
  currentState,
  type JsonValue,
  type ProjectLedger,
  type ProjectState,
  type RfDataReference,
  type RfDesignRecord,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import {
  buildRfCalculationRecord,
  createRfDesignRecord,
  missingInputsFromLink,
  type RfModelAttempt,
  type RfRecordTransactionOptions,
  recordRfModelCalculation,
} from "@ayrical-rf/rf-project";
import {
  type ProjectCogSource,
  parseTerrainProfilePackage,
  serializeTerrainProfilePackage,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import type { EngineeringModelAudit } from "./engineeringResults";
import {
  ITM_IMPLEMENTATION,
  ITM_MODEL_NAME,
  ITM_SOURCE_COMMIT,
  ITM_SOURCE_REPOSITORY,
  type ItmPointToPointInput,
  type ItmPointToPointResult,
} from "./itmClient";

export const DESKTOP_RF_MODEL_IDS = [
  "ntia-itm-point-to-point",
  "itu-r-p530-multipath",
  "average-terrain-diffraction",
  "terrestrial-statistical-clutter",
] as const;

export interface RecordTerrainReferenceInput {
  readonly rfLinkId: string;
  readonly designId: string;
  readonly terrain: TerrainProfilePackage;
}

export interface RecordItmAttemptInput {
  readonly calculationId: string;
  readonly designId: string;
  readonly inputs: ItmPointToPointInput;
  readonly result?: ItmPointToPointResult;
  readonly failure?: { readonly code: string; readonly message: string };
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function jsonRecord(value: unknown): Record<string, JsonValue> {
  const converted = jsonValue(value);
  if (typeof converted !== "object" || converted === null || Array.isArray(converted)) {
    throw new TypeError("RF audit input must serialize to a JSON object");
  }
  return converted;
}

function terrainPayload(value: TerrainProfilePackage): JsonValue {
  return JSON.parse(serializeTerrainProfilePackage(value)) as JsonValue;
}

export function terrainDataReference(
  value: TerrainProfilePackage,
  occurredAt: string,
  actorId: string,
): RfDataReference {
  const payload = terrainPayload(value);
  const firstSource = value.profile.samples[0]?.source;
  return {
    id: `reference:terrain:${value.profile.id}`,
    kind: "terrain",
    source: `terrain-package:${value.profile.providerId}:${value.profile.id}`,
    sourceRevision: `payload-sha256:${value.integrity.payloadSha256}`,
    retrievedAt: value.profile.generatedAt,
    checksum: sha256Checksum(payload),
    payload,
    ...(firstSource?.endpoint === undefined ? {} : { uri: firstSource.endpoint }),
    coverage: value.profile.diagnostics.complete ? "full" : "partial",
    provenance: {
      method: firstSource?.endpoint === undefined ? "import" : "derived",
      actorId,
      recordedAt: occurredAt,
      source: firstSource?.datasetName ?? "Verified terrain profile package",
    },
  };
}

export function terrainPackageFromReference(
  reference: RfDataReference | undefined,
): TerrainProfilePackage | undefined {
  if (reference?.kind !== "terrain" || reference.payload === undefined) return undefined;
  try {
    return parseTerrainProfilePackage(JSON.stringify(reference.payload));
  } catch {
    return undefined;
  }
}

function samePosition(
  left: { readonly longitude: number; readonly latitude: number },
  right: { readonly longitude: number; readonly latitude: number },
): boolean {
  return (
    Math.abs(left.longitude - right.longitude) <= 1e-6 &&
    Math.abs(left.latitude - right.latitude) <= 1e-6
  );
}

function terrainDesignValue(
  state: ProjectState,
  input: RecordTerrainReferenceInput,
  reference: RfDataReference,
) {
  const link = state.rfLinks.find(({ id }) => id === input.rfLinkId);
  if (!link) throw new Error(`RF link '${input.rfLinkId}' was not found`);
  const siteA = state.sites.find(({ id }) => id === link.endpointA.siteId);
  const siteB = state.sites.find(({ id }) => id === link.endpointB.siteId);
  if (!siteA || !siteB) throw new Error("RF link endpoint sites are unavailable");
  if (input.terrain.profile.linkId !== link.id) {
    throw new Error("Terrain package belongs to a different RF link");
  }
  if (
    !samePosition(input.terrain.profile.start, {
      longitude: siteA.location.longitude,
      latitude: siteA.location.latitude,
    }) ||
    !samePosition(input.terrain.profile.end, {
      longitude: siteB.location.longitude,
      latitude: siteB.location.latitude,
    })
  ) {
    throw new Error("Terrain package endpoints do not match the stored RF link");
  }
  const deviceA = state.devices.find(({ id }) => id === link.endpointA.deviceId);
  const deviceB = state.devices.find(({ id }) => id === link.endpointB.deviceId);
  // Inputs the link itself records as unresolved block a design exactly like incomplete terrain
  // does, so a desktop model run over an imported link fails closed with them named.
  const linkMissingInputs = missingInputsFromLink(link);
  return {
    id: input.designId,
    scenarioId: link.scenarioId,
    rfLinkId: link.id,
    name: `${link.name} terrain design`,
    status:
      input.terrain.profile.diagnostics.complete && linkMissingInputs.length === 0
        ? ("ready" as const)
        : ("incomplete" as const),
    endpointA: {
      radio: {
        ...(link.endpointA.deviceId === undefined ? {} : { deviceId: link.endpointA.deviceId }),
        ...(deviceA?.equipmentId === undefined ? {} : { equipmentId: deviceA.equipmentId }),
        ...(link.txPowerDbm === undefined ? {} : { txPowerDbm: link.txPowerDbm }),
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
        ...(deviceB?.equipmentId === undefined ? {} : { equipmentId: deviceB.equipmentId }),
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
      distanceKm: input.terrain.profile.pathDistanceMeters / 1_000,
      ...(link.polarization === undefined ? {} : { polarization: link.polarization }),
      ...(link.targetAvailabilityPercent === undefined
        ? {}
        : { targetAvailabilityPercent: link.targetAvailabilityPercent }),
      terrainProfile: {
        status: input.terrain.profile.diagnostics.complete
          ? ("available" as const)
          : ("partial" as const),
        referenceId: reference.id,
        horizontalDatum: "WGS 84",
        sampleSpacingM: input.terrain.profile.spacingMeters,
        sampleCount: input.terrain.profile.samples.length,
      },
    },
    requestedModels: [...DESKTOP_RF_MODEL_IDS],
    missingInputs: [
      ...linkMissingInputs,
      ...(input.terrain.profile.diagnostics.complete
        ? []
        : [
            {
              path: "path.terrainProfile",
              reason: "Terrain coverage is incomplete; missing elevations block terrain models.",
              requiredBy: [...DESKTOP_RF_MODEL_IDS],
            },
          ]),
    ],
    references: [reference],
  };
}

export function recordTerrainReference(
  ledger: ProjectLedger,
  input: RecordTerrainReferenceInput,
  options: RfRecordTransactionOptions,
) {
  const reference = terrainDataReference(input.terrain, options.occurredAt, options.actorId);
  return createRfDesignRecord(
    ledger,
    terrainDesignValue(currentState(ledger), input, reference),
    options,
  );
}

function itmAttempt(input: RecordItmAttemptInput): RfModelAttempt {
  if (input.result?.status === "success" || input.result?.status === "successWithWarnings") {
    return {
      status: "complete",
      outputs: jsonRecord(input.result),
      warnings: input.result.warnings.map(({ code, message }) => `${code}: ${message}`),
    };
  }
  if (input.result?.status === "modelError") {
    return {
      status: "failed",
      failure: {
        code: input.result.modelError.code,
        message: input.result.modelError.message,
        details: {
          modelReturnCode: input.result.modelReturnCode,
          warningFlags: input.result.warningFlags,
        },
      },
      warnings: input.result.warnings.map(({ code, message }) => `${code}: ${message}`),
    };
  }
  if (!input.failure) throw new Error("An ITM result or failure is required");
  return { status: "failed", failure: { ...input.failure } };
}

export function recordItmAttempt(
  ledger: ProjectLedger,
  input: RecordItmAttemptInput,
  options: RfRecordTransactionOptions,
) {
  const design = currentState(ledger).rfDesigns.find(({ id }) => id === input.designId);
  if (!design) throw new Error(`RF design '${input.designId}' was not found`);
  const resultProvenance = input.result?.provenance;
  return recordRfModelCalculation(
    ledger,
    {
      calculationId: input.calculationId,
      designId: input.designId,
      model: {
        id: "ntia-itm-point-to-point",
        version: resultProvenance?.sourceCommit ?? ITM_SOURCE_COMMIT,
        implementation:
          resultProvenance === undefined
            ? `${ITM_MODEL_NAME}; ${ITM_IMPLEMENTATION}; ${ITM_SOURCE_REPOSITORY}`
            : `${resultProvenance.model}; ${resultProvenance.integration}; WebAssembly browser worker; ${resultProvenance.sourceRepository}`,
      },
      inputs: jsonRecord(input.inputs),
      references: design.references.filter(({ kind }) => kind === "terrain"),
      attempt: itmAttempt(input),
    },
    options,
  );
}

export function recordEngineeringModelAttempts(
  ledger: ProjectLedger,
  designId: string,
  audits: readonly EngineeringModelAudit[],
  options: RfRecordTransactionOptions,
) {
  const state = currentState(ledger);
  const design = state.rfDesigns.find(({ id }) => id === designId);
  if (!design) throw new Error(`RF design '${designId}' was not found`);
  const records = audits.map((audit, index) =>
    buildRfCalculationRecord(
      state,
      {
        calculationId: `${options.transactionId}:calculation:${audit.model.id}:${index}`,
        designId,
        model: audit.model,
        inputs: cloneJson(audit.inputs),
        references: design.references,
        attempt: audit.attempt,
      },
      options,
    ),
  );
  const next = commitTransaction(
    ledger,
    records.map((entity) => ({
      type: "put-entity" as const,
      entityType: "rfCalculation" as const,
      entity,
    })),
    {
      transactionId: options.transactionId,
      expectedRevision: options.expectedRevision,
      occurredAt: options.occurredAt,
      reason: options.reason,
      actorId: options.actorId,
      actorType: options.actorType,
    },
  );
  return { ledger: next, transactionId: options.transactionId, design, calculations: records };
}

export function latestTerrainDesign(
  designs: readonly RfDesignRecord[],
  rfLinkId: string,
): { readonly design: RfDesignRecord; readonly terrain: TerrainProfilePackage } | undefined {
  for (const design of [...designs].reverse()) {
    if (design.rfLinkId !== rfLinkId || design.status === "superseded") continue;
    const reference = design.references.find(
      ({ id }) => id === design.path.terrainProfile?.referenceId,
    );
    const terrain = terrainPackageFromReference(reference);
    if (terrain) return { design, terrain };
  }
  return undefined;
}

/** Recover source selection from durable terrain references, never browser-local catalog state. */
export function collectRecordedCogSources(state: ProjectState): readonly ProjectCogSource[] {
  const sources = new Map<string, ProjectCogSource>();
  for (const design of state.rfDesigns)
    for (const reference of design.references) {
      const terrain = terrainPackageFromReference(reference);
      for (const source of terrain?.profile.cogEvidence?.sources ?? [])
        sources.set(source.sha256, source);
    }
  return [...sources.values()].slice(-8);
}
