import type {
  AntennaPatternPoint,
  AntennaRecord,
  BomPredicate,
  BomRuleItem,
  BomRuleRecord,
  CatalogDiagnostic,
  CatalogImportResult,
  CatalogLifecycle,
  CatalogRecord,
  FirmwareVariantRecord,
  FrequencyRange,
  LifecycleEvent,
  ManufacturerRecord,
  OrderableItemRecord,
  ProductRecord,
  RadioPerformanceProfileRecord,
  RadioPerformanceRow,
  RegulatoryCertification,
  RegulatoryVariantRecord,
  SourceReference,
} from "./types.js";
import { CATALOG_SCHEMA_VERSION } from "./types.js";
import { validateCatalogBundle, validateCatalogRecord } from "./validation.js";

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stable(child)]),
    );
  if (typeof value === "number" && !Number.isFinite(value))
    throw new Error("Catalog JSON cannot contain non-finite numbers.");
  return value;
}

export function exportCatalogJson(records: readonly CatalogRecord[]): string {
  let normalized: CatalogRecord[];
  try {
    normalized = records.map((record) => parseCatalogRecord(record));
  } catch {
    throw new Error("Catalog export validation failed: CATALOG_RECORD_INVALID.");
  }
  const validation = validateCatalogBundle(normalized);
  if (!validation.valid) {
    const codes = [
      ...new Set(
        validation.diagnostics
          .filter(({ severity }) => severity === "error")
          .map(({ code }) => code),
      ),
    ];
    throw new Error(`Catalog export validation failed: ${codes.join(", ")}.`);
  }
  const sorted = [...normalized].sort(
    (a, b) =>
      a.recordType.localeCompare(b.recordType) ||
      a.id.localeCompare(b.id) ||
      a.revision - b.revision,
  );
  return `${JSON.stringify(stable({ schemaVersion: CATALOG_SCHEMA_VERSION, exportVersion: "1.0.0", records: sorted }), null, 2)}\n`;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const LIFECYCLES = ["draft", "validated", "reviewed", "published", "superseded"] as const;
const SOURCE_TYPES = [
  "datasheet",
  "manufacturer-documentation",
  "measurement",
  "placeholder",
  "regulatory-filing",
  "user-provided",
] as const;
const COMMON_FIELDS = [
  "schemaVersion",
  "recordType",
  "id",
  "lifecycle",
  "revision",
  "provenance",
  "lifecycleHistory",
  "supersededById",
] as const;

function exactObject(
  value: unknown,
  fields: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!object(value)) throw new TypeError(`${label} must be an object.`);
  for (const key of Object.keys(value))
    if (!fields.includes(key)) throw new TypeError(`${label}.${key} is not supported.`);
  return value;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string.`);
  return value;
}

function optionalString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : stringValue(value, label);
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError(`${label} must be a finite number.`);
  return value;
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T))
    throw new TypeError(`${label} is not supported.`);
  return value as T;
}

function arrayValue(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || value.length > 100_000)
    throw new TypeError(`${label} must be a bounded array.`);
  return value;
}

function decodeSource(value: unknown, label: string): SourceReference {
  const source = exactObject(
    value,
    [
      "id",
      "type",
      "title",
      "documentRevision",
      "pageOrSection",
      "uri",
      "accessedAt",
      "checksumSha256",
      "notes",
      "redistributionRight",
    ],
    label,
  );
  return {
    id: stringValue(source.id, `${label}.id`),
    type: enumValue(source.type, SOURCE_TYPES, `${label}.type`),
    title: stringValue(source.title, `${label}.title`),
    ...(optionalString(source.documentRevision, `${label}.documentRevision`) === undefined
      ? {}
      : { documentRevision: stringValue(source.documentRevision, `${label}.documentRevision`) }),
    ...(optionalString(source.pageOrSection, `${label}.pageOrSection`) === undefined
      ? {}
      : { pageOrSection: stringValue(source.pageOrSection, `${label}.pageOrSection`) }),
    ...(optionalString(source.uri, `${label}.uri`) === undefined
      ? {}
      : { uri: stringValue(source.uri, `${label}.uri`) }),
    ...(optionalString(source.accessedAt, `${label}.accessedAt`) === undefined
      ? {}
      : { accessedAt: stringValue(source.accessedAt, `${label}.accessedAt`) }),
    ...(optionalString(source.checksumSha256, `${label}.checksumSha256`) === undefined
      ? {}
      : { checksumSha256: stringValue(source.checksumSha256, `${label}.checksumSha256`) }),
    ...(optionalString(source.notes, `${label}.notes`) === undefined
      ? {}
      : { notes: stringValue(source.notes, `${label}.notes`) }),
    ...(source.redistributionRight === undefined
      ? {}
      : {
          redistributionRight: enumValue(
            source.redistributionRight,
            ["allowed", "restricted", "forbidden", "unreviewed"],
            `${label}.redistributionRight`,
          ),
        }),
  };
}

function decodeLifecycleEvent(value: unknown, label: string): LifecycleEvent {
  const event = exactObject(value, ["from", "to", "actorId", "occurredAt", "reason"], label);
  return {
    from: enumValue(event.from, LIFECYCLES, `${label}.from`),
    to: enumValue(event.to, LIFECYCLES, `${label}.to`),
    actorId: stringValue(event.actorId, `${label}.actorId`),
    occurredAt: stringValue(event.occurredAt, `${label}.occurredAt`),
    reason: stringValue(event.reason, `${label}.reason`),
  };
}

function decodeRange(value: unknown, label: string): FrequencyRange {
  const range = exactObject(value, ["minimumHz", "maximumHz"], label);
  return {
    minimumHz: numberValue(range.minimumHz, `${label}.minimumHz`),
    maximumHz: numberValue(range.maximumHz, `${label}.maximumHz`),
  };
}

function decodePerformanceRow(value: unknown, label: string): RadioPerformanceRow {
  const row = exactObject(
    value,
    [
      "channelWidthHz",
      "modulation",
      "receiverSensitivityDbm",
      "capacityMbps",
      "transmitPowerDbm",
      "centerFrequencyHz",
    ],
    label,
  );
  return {
    channelWidthHz: numberValue(row.channelWidthHz, `${label}.channelWidthHz`),
    modulation: stringValue(row.modulation, `${label}.modulation`),
    receiverSensitivityDbm: numberValue(
      row.receiverSensitivityDbm,
      `${label}.receiverSensitivityDbm`,
    ),
    ...(row.capacityMbps === undefined
      ? {}
      : { capacityMbps: numberValue(row.capacityMbps, `${label}.capacityMbps`) }),
    ...(row.transmitPowerDbm === undefined
      ? {}
      : { transmitPowerDbm: numberValue(row.transmitPowerDbm, `${label}.transmitPowerDbm`) }),
    ...(row.centerFrequencyHz === undefined
      ? {}
      : { centerFrequencyHz: numberValue(row.centerFrequencyHz, `${label}.centerFrequencyHz`) }),
  };
}

function decodePatternPoint(value: unknown, label: string): AntennaPatternPoint {
  const point = exactObject(value, ["cut", "angleDegrees", "relativeGainDb"], label);
  return {
    cut: enumValue(point.cut, ["azimuth", "elevation"], `${label}.cut`),
    angleDegrees: numberValue(point.angleDegrees, `${label}.angleDegrees`),
    relativeGainDb: numberValue(point.relativeGainDb, `${label}.relativeGainDb`),
  };
}

function decodeCertification(value: unknown, label: string): RegulatoryCertification {
  const certification = exactObject(
    value,
    ["authority", "authorizationType", "identifier", "rulePart", "grantee", "equipmentClass"],
    label,
  );
  return {
    authority: enumValue(certification.authority, ["FCC"], `${label}.authority`),
    authorizationType: enumValue(
      certification.authorizationType,
      ["certification", "suppliers-declaration-of-conformity"],
      `${label}.authorizationType`,
    ),
    ...(certification.identifier === undefined
      ? {}
      : { identifier: stringValue(certification.identifier, `${label}.identifier`) }),
    rulePart: stringValue(certification.rulePart, `${label}.rulePart`),
    ...(certification.grantee === undefined
      ? {}
      : { grantee: stringValue(certification.grantee, `${label}.grantee`) }),
    ...(certification.equipmentClass === undefined
      ? {}
      : { equipmentClass: stringValue(certification.equipmentClass, `${label}.equipmentClass`) }),
  };
}

function primitiveValue(value: unknown, label: string): string | number | boolean {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new TypeError(`${label} must be a finite primitive value.`);
}

function decodePredicate(value: unknown, label: string): BomPredicate {
  const predicate = exactObject(value, ["field", "operator", "value"], label);
  const decodedValue = Array.isArray(predicate.value)
    ? arrayValue(predicate.value, `${label}.value`).map((item, index) =>
        primitiveValue(item, `${label}.value[${index}]`),
      )
    : predicate.value === undefined
      ? undefined
      : primitiveValue(predicate.value, `${label}.value`);
  return {
    field: stringValue(predicate.field, `${label}.field`) as BomPredicate["field"],
    operator: stringValue(predicate.operator, `${label}.operator`) as BomPredicate["operator"],
    ...(decodedValue === undefined ? {} : { value: decodedValue }),
  };
}

function decodeBomRuleItem(value: unknown, label: string): BomRuleItem {
  const item = exactObject(
    value,
    ["orderableItemId", "quantity", "quantityBasis", "necessity", "reason"],
    label,
  );
  return {
    orderableItemId: stringValue(item.orderableItemId, `${label}.orderableItemId`),
    quantity: numberValue(item.quantity, `${label}.quantity`),
    quantityBasis: stringValue(
      item.quantityBasis,
      `${label}.quantityBasis`,
    ) as BomRuleItem["quantityBasis"],
    necessity: stringValue(item.necessity, `${label}.necessity`) as BomRuleItem["necessity"],
    reason: stringValue(item.reason, `${label}.reason`),
  };
}

function decodeBase(value: Record<string, unknown>, recordFields: readonly string[]) {
  const record = exactObject(value, [...COMMON_FIELDS, ...recordFields], "record");
  if (record.schemaVersion !== CATALOG_SCHEMA_VERSION)
    throw new TypeError("record.schemaVersion is unsupported.");
  const provenance = arrayValue(record.provenance, "record.provenance").map((source, index) =>
    decodeSource(source, `record.provenance[${index}]`),
  );
  const lifecycleHistory =
    record.lifecycleHistory === undefined
      ? undefined
      : arrayValue(record.lifecycleHistory, "record.lifecycleHistory").map((event, index) =>
          decodeLifecycleEvent(event, `record.lifecycleHistory[${index}]`),
        );
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    id: stringValue(record.id, "record.id"),
    lifecycle: enumValue(record.lifecycle, LIFECYCLES, "record.lifecycle") as CatalogLifecycle,
    revision: numberValue(record.revision, "record.revision"),
    provenance,
    ...(lifecycleHistory === undefined ? {} : { lifecycleHistory }),
    ...(record.supersededById === undefined
      ? {}
      : { supersededById: stringValue(record.supersededById, "record.supersededById") }),
  };
}

/** Strictly decode one untrusted catalog record into a fresh normalized value. */
export function parseCatalogRecord(value: unknown): CatalogRecord {
  if (!object(value)) throw new TypeError("record must be an object.");
  switch (value.recordType) {
    case "manufacturer": {
      const record = exactObject(value, [...COMMON_FIELDS, "name", "website"], "record");
      return {
        ...decodeBase(record, ["name", "website"]),
        recordType: "manufacturer",
        name: stringValue(record.name, "record.name"),
        ...(record.website === undefined
          ? {}
          : { website: stringValue(record.website, "record.website") }),
      } satisfies ManufacturerRecord;
    }
    case "product": {
      const fields = ["manufacturerId", "model", "productType", "description"] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "product",
        manufacturerId: stringValue(record.manufacturerId, "record.manufacturerId"),
        model: stringValue(record.model, "record.model"),
        productType: enumValue(
          record.productType,
          ["antenna", "radio", "router", "other"],
          "record.productType",
        ),
        ...(record.description === undefined
          ? {}
          : { description: stringValue(record.description, "record.description") }),
      } satisfies ProductRecord;
    }
    case "firmware-variant": {
      const fields = ["productId", "version", "notes"] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "firmware-variant",
        productId: stringValue(record.productId, "record.productId"),
        version: stringValue(record.version, "record.version"),
        ...(record.notes === undefined ? {} : { notes: stringValue(record.notes, "record.notes") }),
      } satisfies FirmwareVariantRecord;
    }
    case "radio-performance-profile": {
      const fields = [
        "productId",
        "firmwareVariantId",
        "name",
        "frequencyRanges",
        "performanceTable",
      ] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "radio-performance-profile",
        productId: stringValue(record.productId, "record.productId"),
        ...(record.firmwareVariantId === undefined
          ? {}
          : {
              firmwareVariantId: stringValue(record.firmwareVariantId, "record.firmwareVariantId"),
            }),
        name: stringValue(record.name, "record.name"),
        frequencyRanges: arrayValue(record.frequencyRanges, "record.frequencyRanges").map(
          (range, index) => decodeRange(range, `record.frequencyRanges[${index}]`),
        ),
        performanceTable: arrayValue(record.performanceTable, "record.performanceTable").map(
          (row, index) => decodePerformanceRow(row, `record.performanceTable[${index}]`),
        ),
      } satisfies RadioPerformanceProfileRecord;
    }
    case "antenna": {
      const fields = [
        "manufacturerId",
        "productId",
        "model",
        "frequencyRanges",
        "peakGainDbi",
        "horizontalBeamwidthDegrees",
        "verticalBeamwidthDegrees",
        "patternPoints",
      ] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "antenna",
        manufacturerId: stringValue(record.manufacturerId, "record.manufacturerId"),
        ...(record.productId === undefined
          ? {}
          : { productId: stringValue(record.productId, "record.productId") }),
        model: stringValue(record.model, "record.model"),
        frequencyRanges: arrayValue(record.frequencyRanges, "record.frequencyRanges").map(
          (range, index) => decodeRange(range, `record.frequencyRanges[${index}]`),
        ),
        peakGainDbi: numberValue(record.peakGainDbi, "record.peakGainDbi"),
        ...(record.horizontalBeamwidthDegrees === undefined
          ? {}
          : {
              horizontalBeamwidthDegrees: numberValue(
                record.horizontalBeamwidthDegrees,
                "record.horizontalBeamwidthDegrees",
              ),
            }),
        ...(record.verticalBeamwidthDegrees === undefined
          ? {}
          : {
              verticalBeamwidthDegrees: numberValue(
                record.verticalBeamwidthDegrees,
                "record.verticalBeamwidthDegrees",
              ),
            }),
        ...(record.patternPoints === undefined
          ? {}
          : {
              patternPoints: arrayValue(record.patternPoints, "record.patternPoints").map(
                (point, index) => decodePatternPoint(point, `record.patternPoints[${index}]`),
              ),
            }),
      } satisfies AntennaRecord;
    }
    case "regulatory-variant": {
      const fields = [
        "productId",
        "regionCode",
        "certifications",
        "authorizedFrequencyRanges",
        "maximumConductedPowerDbm",
        "maximumEirpDbm",
        "conditions",
      ] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "regulatory-variant",
        productId: stringValue(record.productId, "record.productId"),
        regionCode: enumValue(record.regionCode, ["US"], "record.regionCode"),
        certifications: arrayValue(record.certifications, "record.certifications").map(
          (certification, index) =>
            decodeCertification(certification, `record.certifications[${index}]`),
        ),
        authorizedFrequencyRanges: arrayValue(
          record.authorizedFrequencyRanges,
          "record.authorizedFrequencyRanges",
        ).map((range, index) => decodeRange(range, `record.authorizedFrequencyRanges[${index}]`)),
        ...(record.maximumConductedPowerDbm === undefined
          ? {}
          : {
              maximumConductedPowerDbm: numberValue(
                record.maximumConductedPowerDbm,
                "record.maximumConductedPowerDbm",
              ),
            }),
        ...(record.maximumEirpDbm === undefined
          ? {}
          : { maximumEirpDbm: numberValue(record.maximumEirpDbm, "record.maximumEirpDbm") }),
        ...(record.conditions === undefined
          ? {}
          : {
              conditions: arrayValue(record.conditions, "record.conditions").map(
                (condition, index) => stringValue(condition, `record.conditions[${index}]`),
              ),
            }),
      } satisfies RegulatoryVariantRecord;
    }
    case "orderable-item": {
      const fields = [
        "manufacturerId",
        "partNumber",
        "description",
        "category",
        "productId",
        "regionCode",
      ] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "orderable-item",
        manufacturerId: stringValue(record.manufacturerId, "record.manufacturerId"),
        partNumber: stringValue(record.partNumber, "record.partNumber"),
        description: stringValue(record.description, "record.description"),
        category: stringValue(
          record.category,
          "record.category",
        ) as OrderableItemRecord["category"],
        ...(record.productId === undefined
          ? {}
          : { productId: stringValue(record.productId, "record.productId") }),
        ...(record.regionCode === undefined
          ? {}
          : { regionCode: enumValue(record.regionCode, ["US"], "record.regionCode") }),
      } satisfies OrderableItemRecord;
    }
    case "bom-rule": {
      const fields = ["productId", "name", "when", "items", "unsourcedRequirements"] as const;
      const record = exactObject(value, [...COMMON_FIELDS, ...fields], "record");
      return {
        ...decodeBase(record, fields),
        recordType: "bom-rule",
        productId: stringValue(record.productId, "record.productId"),
        name: stringValue(record.name, "record.name"),
        when: arrayValue(record.when, "record.when").map((predicate, index) =>
          decodePredicate(predicate, `record.when[${index}]`),
        ),
        items: arrayValue(record.items, "record.items").map((item, index) =>
          decodeBomRuleItem(item, `record.items[${index}]`),
        ),
        ...(record.unsourcedRequirements === undefined
          ? {}
          : {
              unsourcedRequirements: arrayValue(
                record.unsourcedRequirements,
                "record.unsourcedRequirements",
              ).map((requirement, index) => {
                const value = exactObject(
                  requirement,
                  ["description", "reason"],
                  `record.unsourcedRequirements[${index}]`,
                );
                return {
                  description: stringValue(
                    value.description,
                    `record.unsourcedRequirements[${index}].description`,
                  ),
                  reason: stringValue(
                    value.reason,
                    `record.unsourcedRequirements[${index}].reason`,
                  ),
                };
              }),
            }),
      } satisfies BomRuleRecord;
    }
    default:
      throw new TypeError("record.recordType is unsupported.");
  }
}

export function importCatalogJson(
  text: string,
  maxCharacters = 20_000_000,
  maxRecords = 100_000,
): CatalogImportResult {
  const diagnostics: CatalogDiagnostic[] = [];
  if (
    !Number.isSafeInteger(maxCharacters) ||
    maxCharacters <= 0 ||
    maxCharacters > 100_000_000 ||
    !Number.isSafeInteger(maxRecords) ||
    maxRecords <= 0 ||
    maxRecords > 1_000_000
  )
    throw new Error("Invalid catalog import safety limits.");
  if (text.length > maxCharacters)
    return {
      accepted: false,
      records: [],
      diagnostics: [
        {
          severity: "error",
          code: "CATALOG_TOO_LARGE",
          message: `Catalog exceeds ${maxCharacters} characters.`,
        },
      ],
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      accepted: false,
      records: [],
      diagnostics: [
        { severity: "error", code: "CATALOG_JSON_INVALID", message: "Catalog is not valid JSON." },
      ],
    };
  }
  let bundle: Record<string, unknown>;
  try {
    bundle = exactObject(parsed, ["schemaVersion", "exportVersion", "records"], "catalog");
    if (
      bundle.schemaVersion !== CATALOG_SCHEMA_VERSION ||
      bundle.exportVersion !== "1.0.0" ||
      !Array.isArray(bundle.records)
    )
      throw new TypeError("Catalog bundle version or records array is invalid.");
  } catch {
    return {
      accepted: false,
      records: [],
      diagnostics: [
        {
          severity: "error",
          code: "CATALOG_BUNDLE_INVALID",
          message: "Catalog bundle version or records array is invalid.",
        },
      ],
    };
  }
  const candidates = bundle.records as unknown[];
  if (candidates.length > maxRecords)
    return {
      accepted: false,
      records: [],
      diagnostics: [
        {
          severity: "error",
          code: "CATALOG_TOO_MANY_RECORDS",
          message: `Catalog exceeds ${maxRecords} records.`,
        },
      ],
    };
  const decodedRecords: CatalogRecord[] = [];
  const sourceRows: number[] = [];
  candidates.forEach((candidate, index) => {
    try {
      const normalized = parseCatalogRecord(candidate);
      decodedRecords.push(normalized);
      sourceRows.push(index + 1);
    } catch {
      diagnostics.push({
        severity: "error",
        code: "CATALOG_RECORD_INVALID",
        message: "Record contains malformed nested fields.",
        row: index + 1,
      });
    }
  });
  const bundleValidation = validateCatalogBundle(decodedRecords);
  diagnostics.push(
    ...bundleValidation.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      ...(diagnostic.row === undefined
        ? {}
        : { row: sourceRows[diagnostic.row - 1] ?? diagnostic.row }),
    })),
  );
  const records = decodedRecords.filter((record) => validateCatalogRecord(record).valid);
  return {
    accepted: !diagnostics.some(({ severity }) => severity === "error"),
    records,
    diagnostics,
  };
}
