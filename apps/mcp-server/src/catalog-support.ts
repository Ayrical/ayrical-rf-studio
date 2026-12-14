import {
  CATALOG_SCHEMA_VERSION,
  type CatalogLifecycle,
  type CatalogRecord,
  type ProductRecord,
  parseAntennaPatternCsv,
  parseAntennaPatternJson,
  pinCatalogRecord,
  validateCatalogRecord,
} from "@ayrical-rf/catalog-core";
import {
  currentState,
  type JsonValue,
  type ProjectEquipmentBinding,
  type ProjectLedger,
  projectEquipmentBindingSchema,
} from "@ayrical-rf/project-core";
import { assertBoundedText } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type {
  AntennaPatternPreviewInput,
  EquipmentConfigurationInput,
  EquipmentDraftInput,
  EquipmentKind,
} from "./service-types.js";

export const CATALOG_PATTERN_PARSER_VERSION = "catalog-core-pattern@1.0.0";
const SPECIFICATIONS_KEY = "specifications";
const PATTERN_KEY = "antennaPattern";
const METADATA_KEY = "catalogImportMetadata";
const PROJECT_KIND_KEY = "projectKind";

export interface ProjectAntennaPatternPoint {
  azimuthDeg: number;
  attenuationDb: number;
  elevationDeg?: number;
}

export function productType(kind: EquipmentKind): ProductRecord["productType"] {
  if (kind === "radio" || kind === "antenna" || kind === "router") return kind;
  return "other";
}

export function productRecord(
  input: Pick<EquipmentDraftInput, "id" | "manufacturer" | "model" | "kind" | "sources">,
  revision: number,
  lifecycle: CatalogLifecycle,
  lifecycleHistory?: ProductRecord["lifecycleHistory"],
): ProductRecord {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "product",
    id: input.id,
    lifecycle,
    revision,
    provenance: [...input.sources],
    manufacturerId: input.manufacturer,
    model: input.model,
    productType: productType(input.kind),
    ...(lifecycleHistory === undefined ? {} : { lifecycleHistory }),
  };
}

export function assertValidCatalogRecord(record: CatalogRecord): void {
  const validation = validateCatalogRecord(record);
  if (!validation.valid) {
    throw new McpServiceError(
      "validation_failed",
      `Catalog validation failed: ${JSON.stringify(validation.diagnostics)}`,
    );
  }
}

export function catalogJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export function projectEquipment(
  record: ProductRecord,
  userSpecifications: Record<string, JsonValue>,
  actorId: string,
  occurredAt: string,
  method: "manual" | "agent",
  antennaPattern?: ProjectAntennaPatternPoint[],
  metadataExtras: Record<string, JsonValue> = {},
  configuration?: EquipmentConfigurationInput,
  projectKind?: EquipmentKind,
): ProjectEquipmentBinding {
  const source = record.provenance[0];
  const provenance = {
    method,
    actorId,
    recordedAt: occurredAt,
    ...(source === undefined ? {} : { source: source.uri ?? source.id }),
    sourceRevision: CATALOG_SCHEMA_VERSION,
  };
  return projectEquipmentBindingSchema.parse({
    id: record.id,
    catalogPin: pinCatalogRecord(record),
    catalogSnapshot: record,
    displayName: `${record.manufacturerId} ${record.model}`,
    ...(configuration === undefined ? {} : { configuration: catalogJson(configuration) }),
    overrides: {
      fields: {
        [SPECIFICATIONS_KEY]: userSpecifications,
        [PROJECT_KIND_KEY]:
          projectKind ??
          (record.productType === "radio" ||
          record.productType === "antenna" ||
          record.productType === "router"
            ? record.productType
            : "other"),
        ...(Object.keys(metadataExtras).length === 0 ? {} : { [METADATA_KEY]: metadataExtras }),
        ...(antennaPattern === undefined ? {} : { [PATTERN_KEY]: antennaPattern }),
      },
      reason: "Project-specific equipment configuration supplied by the recorded actor.",
      provenance,
    },
    provenance,
  });
}

export function requiredEquipment(
  ledger: ProjectLedger,
  equipmentId: string,
): ProjectEquipmentBinding {
  const equipment = currentState(ledger).equipment.find(({ id }) => id === equipmentId);
  if (!equipment)
    throw new McpServiceError("not_found", `Equipment '${equipmentId}' was not found`);
  return equipment;
}

export function catalogMetadata(equipment: ProjectEquipmentBinding): Record<string, JsonValue> {
  const value = equipment.overrides?.fields[METADATA_KEY];
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

export function catalogRecord(equipment: ProjectEquipmentBinding): ProductRecord {
  const record = equipment.catalogSnapshot;
  if (
    record?.schemaVersion !== CATALOG_SCHEMA_VERSION ||
    record.recordType !== "product" ||
    record.id !== equipment.catalogPin.recordId ||
    record.revision !== equipment.catalogPin.revision
  ) {
    throw new McpServiceError(
      "dependency_conflict",
      `Equipment '${equipment.id}' has an unresolved or incompatible catalog pin`,
    );
  }
  return record;
}

export function equipmentSpecifications(
  equipment: ProjectEquipmentBinding,
): Record<string, JsonValue> {
  const value = equipment.overrides?.fields[SPECIFICATIONS_KEY];
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

export function equipmentKind(equipment: ProjectEquipmentBinding): EquipmentKind {
  const value = equipment.overrides?.fields[PROJECT_KIND_KEY];
  return ["radio", "antenna", "router", "switch", "power", "other"].includes(String(value))
    ? (value as EquipmentKind)
    : "other";
}

export function equipmentAntennaPattern(
  equipment: ProjectEquipmentBinding,
): ProjectAntennaPatternPoint[] | undefined {
  const value = equipment.overrides?.fields[PATTERN_KEY];
  return Array.isArray(value) ? (value as unknown as ProjectAntennaPatternPoint[]) : undefined;
}

export function patternPreview(input: AntennaPatternPreviewInput) {
  assertBoundedText(input.content, "content", 5_000_000);
  if (input.format === "csv") {
    return parseAntennaPatternCsv(input.content, {
      angleUnit: input.angle_unit,
      valueUnit: input.value_unit,
      valueConvention: input.value_convention,
    });
  }
  const preview = parseAntennaPatternJson(input.content);
  if (preview.accepted) {
    const document = JSON.parse(input.content) as Record<string, unknown>;
    if (
      document.angleUnit !== input.angle_unit ||
      document.valueUnit !== input.value_unit ||
      document.valueConvention !== input.value_convention
    ) {
      return {
        ...preview,
        accepted: false,
        diagnostics: [
          ...preview.diagnostics,
          {
            severity: "error" as const,
            code: "PATTERN_UNIT_MISMATCH",
            message: "Tool unit arguments do not match the explicit units declared in JSON.",
          },
        ],
      };
    }
  }
  return preview;
}
