import { isStrictIso8601DateTime } from "./iso-date.js";
import { canTransitionLifecycle } from "./lifecycle.js";
import type {
  AntennaPatternPoint,
  BomConfigurationField,
  BomPredicate,
  CatalogDiagnostic,
  CatalogRecord,
  CatalogValidationResult,
  FrequencyRange,
  SourceReference,
} from "./types.js";
import { CATALOG_SCHEMA_VERSION } from "./types.js";

export const BOM_CONFIGURATION_FIELD_TYPES = {
  productId: "string",
  regulatoryVariantId: "string",
  centerFrequencyHz: "number",
  channelWidthHz: "number",
  topology: "string",
  antennaSelection: "string",
  antennaRecordId: "string",
  powerOption: "string",
  mountingOption: "string",
  capacityLicenseMbps: "number",
} as const satisfies Record<BomConfigurationField, "string" | "number" | "boolean">;

function error(code: string, message: string, field?: string): CatalogDiagnostic {
  return field === undefined
    ? { severity: "error", code, message }
    : { severity: "error", code, message, field };
}

function warning(code: string, message: string, field?: string): CatalogDiagnostic {
  return field === undefined
    ? { severity: "warning", code, message }
    : { severity: "warning", code, message, field };
}

function validateProvenance(sources: readonly SourceReference[]): CatalogDiagnostic[] {
  const diagnostics: CatalogDiagnostic[] = [];
  if (sources.length === 0) {
    diagnostics.push(
      error("PROVENANCE_REQUIRED", "At least one source reference is required.", "provenance"),
    );
  }
  const ids = new Set<string>();
  sources.forEach((source, index) => {
    if (!source.id.trim() || !source.title.trim()) {
      diagnostics.push(
        error(
          "INVALID_SOURCE_REFERENCE",
          "Source id and title are required.",
          `provenance[${index}]`,
        ),
      );
    }
    if (ids.has(source.id))
      diagnostics.push(
        error(
          "DUPLICATE_SOURCE_REFERENCE",
          "Source reference id is duplicated.",
          `provenance[${index}].id`,
        ),
      );
    ids.add(source.id);
    if (
      ![
        "datasheet",
        "manufacturer-documentation",
        "measurement",
        "placeholder",
        "regulatory-filing",
        "user-provided",
      ].includes(source.type)
    )
      diagnostics.push(
        error(
          "INVALID_SOURCE_TYPE",
          "Source reference type is unsupported.",
          `provenance[${index}].type`,
        ),
      );
    if (source.checksumSha256 !== undefined && !/^[0-9a-f]{64}$/u.test(source.checksumSha256)) {
      diagnostics.push(
        error(
          "INVALID_SHA256",
          "Source checksum must be 64 lowercase hexadecimal characters.",
          `provenance[${index}].checksumSha256`,
        ),
      );
    }
  });
  return diagnostics;
}

function validateRanges(ranges: readonly FrequencyRange[], field: string): CatalogDiagnostic[] {
  const diagnostics: CatalogDiagnostic[] = [];
  if (ranges.length === 0)
    diagnostics.push(
      error("FREQUENCY_RANGE_REQUIRED", "At least one frequency range is required.", field),
    );
  ranges.forEach((range, index) => {
    if (
      !Number.isFinite(range.minimumHz) ||
      !Number.isFinite(range.maximumHz) ||
      range.minimumHz <= 0 ||
      range.maximumHz <= range.minimumHz
    ) {
      diagnostics.push(
        error(
          "INVALID_FREQUENCY_RANGE",
          "Frequency range must have finite positive values with maximumHz greater than minimumHz.",
          `${field}[${index}]`,
        ),
      );
    }
  });
  const sorted = [...ranges].sort((a, b) => a.minimumHz - b.minimumHz);
  for (let index = 1; index < sorted.length; index += 1) {
    if (
      (sorted[index] as FrequencyRange).minimumHz < (sorted[index - 1] as FrequencyRange).maximumHz
    ) {
      diagnostics.push(warning("OVERLAPPING_FREQUENCY_RANGES", "Frequency ranges overlap.", field));
      break;
    }
  }
  return diagnostics;
}

function validatePatternPoints(points: readonly AntennaPatternPoint[]): CatalogDiagnostic[] {
  const diagnostics: CatalogDiagnostic[] = [];
  if (points.length === 0)
    diagnostics.push(
      error(
        "PATTERN_POINTS_REQUIRED",
        "At least one antenna pattern point is required.",
        "patternPoints",
      ),
    );
  const keys = new Set<string>();
  const cutMaximum = new Map<string, number>();
  points.forEach((point, index) => {
    if (!Number.isFinite(point.angleDegrees) || point.angleDegrees < 0 || point.angleDegrees >= 360)
      diagnostics.push(
        error(
          "INVALID_PATTERN_ANGLE",
          "Pattern angle must be in [0, 360).",
          `patternPoints[${index}].angleDegrees`,
        ),
      );
    if (!Number.isFinite(point.relativeGainDb))
      diagnostics.push(
        error(
          "INVALID_PATTERN_GAIN",
          "Relative gain must be finite.",
          `patternPoints[${index}].relativeGainDb`,
        ),
      );
    if (point.relativeGainDb > 0.5)
      diagnostics.push(
        warning(
          "POSITIVE_RELATIVE_GAIN",
          "Relative pattern gain is more than 0.5 dB above the declared peak.",
          `patternPoints[${index}].relativeGainDb`,
        ),
      );
    const key = `${point.cut}:${point.angleDegrees.toFixed(9)}`;
    if (keys.has(key))
      diagnostics.push(
        error(
          "DUPLICATE_PATTERN_ANGLE",
          "Pattern cut contains a duplicate normalized angle.",
          `patternPoints[${index}]`,
        ),
      );
    keys.add(key);
    cutMaximum.set(
      point.cut,
      Math.max(cutMaximum.get(point.cut) ?? Number.NEGATIVE_INFINITY, point.relativeGainDb),
    );
  });
  for (const [cut, maximum] of cutMaximum) {
    if (Math.abs(maximum) > 0.5)
      diagnostics.push(
        warning(
          "PATTERN_NOT_NORMALIZED",
          `${cut} pattern peak is ${maximum} dB rather than approximately 0 dB.`,
          "patternPoints",
        ),
      );
  }
  return diagnostics;
}

function validateBomPredicate(predicate: BomPredicate, index: number): CatalogDiagnostic[] {
  const diagnostics: CatalogDiagnostic[] = [];
  const field = `when[${index}]`;
  const declaredType = BOM_CONFIGURATION_FIELD_TYPES[predicate.field];
  if (declaredType === undefined) {
    diagnostics.push(
      error(
        "CATALOG_BOM_UNKNOWN_FIELD",
        "BOM predicate field is not part of EquipmentConfiguration.",
        `${field}.field`,
      ),
    );
    return diagnostics;
  }
  if (!["eq", "neq", "in", "gte", "lte", "present", "absent"].includes(predicate.operator)) {
    diagnostics.push(
      error(
        "CATALOG_BOM_OPERATOR_INVALID",
        "BOM predicate operator is unsupported.",
        `${field}.operator`,
      ),
    );
    return diagnostics;
  }
  if (predicate.operator === "present" || predicate.operator === "absent") {
    if (predicate.value !== undefined)
      diagnostics.push(
        error(
          "CATALOG_BOM_VALUE_FORBIDDEN",
          `${predicate.operator} predicates must not define a value.`,
          `${field}.value`,
        ),
      );
    return diagnostics;
  }
  if (predicate.operator === "in") {
    if (!Array.isArray(predicate.value) || predicate.value.length === 0)
      diagnostics.push(
        error(
          "CATALOG_BOM_VALUE_INVALID",
          "in predicates require a non-empty array value.",
          `${field}.value`,
        ),
      );
    else if (predicate.value.some((value) => typeof value !== declaredType))
      diagnostics.push(
        error(
          "CATALOG_BOM_VALUE_TYPE_INVALID",
          `Predicate values for ${predicate.field} must be ${declaredType}.`,
          `${field}.value`,
        ),
      );
    return diagnostics;
  }
  if (predicate.operator === "gte" || predicate.operator === "lte") {
    if (
      declaredType !== "number" ||
      typeof predicate.value !== "number" ||
      !Number.isFinite(predicate.value)
    )
      diagnostics.push(
        error(
          "CATALOG_BOM_VALUE_TYPE_INVALID",
          `${predicate.operator} requires a finite numeric value and a numeric configuration field.`,
          `${field}.value`,
        ),
      );
    return diagnostics;
  }
  if (
    predicate.value === undefined ||
    Array.isArray(predicate.value) ||
    typeof predicate.value !== declaredType
  )
    diagnostics.push(
      error(
        "CATALOG_BOM_VALUE_TYPE_INVALID",
        `Predicate value for ${predicate.field} must be a ${declaredType} primitive.`,
        `${field}.value`,
      ),
    );
  return diagnostics;
}

function validateLifecycleHistory(record: CatalogRecord): CatalogDiagnostic[] {
  const diagnostics: CatalogDiagnostic[] = [];
  const history = record.lifecycleHistory ?? [];
  if (history.length === 0 && record.lifecycle !== "draft")
    diagnostics.push(
      error(
        "LIFECYCLE_HISTORY_REQUIRED",
        "Records beyond draft must retain the lifecycle events that reached their current state.",
        "lifecycleHistory",
      ),
    );
  const first = history[0];
  if (first !== undefined && first.from !== "draft")
    diagnostics.push(
      error(
        "LIFECYCLE_HISTORY_ORIGIN_INVALID",
        "Lifecycle history must begin from the draft state.",
        "lifecycleHistory[0].from",
      ),
    );
  let previous: (typeof history)[number] | undefined;
  history.forEach((event, index) => {
    const field = `lifecycleHistory[${index}]`;
    if (!event.actorId.trim() || !event.reason.trim())
      diagnostics.push(
        error(
          "LIFECYCLE_EVENT_AUDIT_FIELDS_REQUIRED",
          "Lifecycle events require a non-empty actorId and reason.",
          field,
        ),
      );
    if (!isStrictIso8601DateTime(event.occurredAt))
      diagnostics.push(
        error(
          "LIFECYCLE_EVENT_DATE_INVALID",
          "Lifecycle event occurredAt must be a strict ISO-8601 date-time with timezone.",
          `${field}.occurredAt`,
        ),
      );
    if (!canTransitionLifecycle(event.from, event.to))
      diagnostics.push(
        error(
          "LIFECYCLE_EVENT_TRANSITION_INVALID",
          `Lifecycle event transition ${event.from} -> ${event.to} is not allowed.`,
          field,
        ),
      );
    if (previous !== undefined) {
      if (previous.to !== event.from)
        diagnostics.push(
          error(
            "LIFECYCLE_HISTORY_DISCONTINUOUS",
            "Each lifecycle event must begin in the preceding event's destination state.",
            `${field}.from`,
          ),
        );
      if (
        isStrictIso8601DateTime(previous.occurredAt) &&
        isStrictIso8601DateTime(event.occurredAt) &&
        Date.parse(event.occurredAt) < Date.parse(previous.occurredAt)
      )
        diagnostics.push(
          error(
            "LIFECYCLE_HISTORY_OUT_OF_ORDER",
            "Lifecycle event timestamps must be chronological.",
            `${field}.occurredAt`,
          ),
        );
    }
    previous = event;
  });
  if (previous !== undefined && previous.to !== record.lifecycle)
    diagnostics.push(
      error(
        "LIFECYCLE_HISTORY_STATE_MISMATCH",
        "The final lifecycle event must end in the record's current lifecycle state.",
        "lifecycleHistory",
      ),
    );
  return diagnostics;
}

export function validateCatalogRecord(record: CatalogRecord): CatalogValidationResult {
  const diagnostics: CatalogDiagnostic[] = [];
  if (record.schemaVersion !== CATALOG_SCHEMA_VERSION)
    diagnostics.push(
      error(
        "SCHEMA_VERSION_UNSUPPORTED",
        `Expected schema version ${CATALOG_SCHEMA_VERSION}.`,
        "schemaVersion",
      ),
    );
  if (!record.id.trim()) diagnostics.push(error("ID_REQUIRED", "Record id is required.", "id"));
  if (!Number.isSafeInteger(record.revision) || record.revision < 1)
    diagnostics.push(
      error("INVALID_REVISION", "Revision must be a positive safe integer.", "revision"),
    );
  if (!["draft", "validated", "reviewed", "published", "superseded"].includes(record.lifecycle))
    diagnostics.push(error("INVALID_LIFECYCLE", "Lifecycle value is unsupported.", "lifecycle"));
  diagnostics.push(...validateProvenance(record.provenance));
  diagnostics.push(...validateLifecycleHistory(record));
  if (record.lifecycle === "superseded" && !record.supersededById?.trim())
    diagnostics.push(
      error(
        "SUPERSEDED_TARGET_REQUIRED",
        "Superseded records require supersededById.",
        "supersededById",
      ),
    );
  if (record.lifecycle !== "superseded" && record.supersededById !== undefined)
    diagnostics.push(
      error(
        "SUPERSEDED_TARGET_FORBIDDEN",
        "Only superseded records may define supersededById.",
        "supersededById",
      ),
    );

  if (record.recordType === "manufacturer") {
    if (!record.name.trim())
      diagnostics.push(error("NAME_REQUIRED", "Manufacturer name is required.", "name"));
  } else if (record.recordType === "product") {
    if (!record.manufacturerId.trim() || !record.model.trim())
      diagnostics.push(
        error("PRODUCT_IDENTITY_REQUIRED", "Product manufacturerId and model are required."),
      );
    if (!["antenna", "radio", "router", "other"].includes(record.productType))
      diagnostics.push(
        error("PRODUCT_TYPE_INVALID", "Product type is unsupported.", "productType"),
      );
  } else if (record.recordType === "firmware-variant") {
    if (!record.productId.trim() || !record.version.trim())
      diagnostics.push(
        error("FIRMWARE_IDENTITY_REQUIRED", "Firmware productId and version are required."),
      );
  } else if (record.recordType === "radio-performance-profile") {
    diagnostics.push(...validateRanges(record.frequencyRanges, "frequencyRanges"));
    if (!record.productId.trim() || !record.name.trim())
      diagnostics.push(
        error("PROFILE_IDENTITY_REQUIRED", "Radio profile productId and name are required."),
      );
    if (record.performanceTable.length === 0)
      diagnostics.push(
        error(
          "PERFORMANCE_TABLE_REQUIRED",
          "Radio performance table cannot be empty.",
          "performanceTable",
        ),
      );
    const keys = new Set<string>();
    record.performanceTable.forEach((row, index) => {
      if (
        !Number.isFinite(row.channelWidthHz) ||
        row.channelWidthHz <= 0 ||
        !row.modulation.trim() ||
        !Number.isFinite(row.receiverSensitivityDbm) ||
        (row.capacityMbps !== undefined &&
          (!Number.isFinite(row.capacityMbps) || row.capacityMbps < 0))
      )
        diagnostics.push(
          error(
            "INVALID_PERFORMANCE_ROW",
            "Performance row requires positive channel width, modulation, finite sensitivity, and non-negative capacity when capacity is stated.",
            `performanceTable[${index}]`,
          ),
        );
      const key = `${row.channelWidthHz}:${row.modulation.trim().toLowerCase()}:${row.centerFrequencyHz ?? "all"}`;
      if (keys.has(key))
        diagnostics.push(
          error(
            "DUPLICATE_PERFORMANCE_ROW",
            "Channel width/modulation/frequency combination is duplicated.",
            `performanceTable[${index}]`,
          ),
        );
      keys.add(key);
      if (
        row.capacityMbps !== undefined &&
        (row.capacityMbps * 1_000_000) / row.channelWidthHz > 20
      )
        diagnostics.push(
          warning(
            "IMPLAUSIBLE_SPECTRAL_EFFICIENCY",
            "Capacity exceeds 20 bits/s/Hz; confirm units and aggregation assumptions.",
            `performanceTable[${index}].capacityMbps`,
          ),
        );
      if (
        row.centerFrequencyHz !== undefined &&
        !record.frequencyRanges.some(
          (range) =>
            row.centerFrequencyHz !== undefined &&
            row.centerFrequencyHz >= range.minimumHz &&
            row.centerFrequencyHz <= range.maximumHz,
        )
      )
        diagnostics.push(
          error(
            "CENTER_FREQUENCY_OUT_OF_RANGE",
            "Center frequency is outside declared frequency ranges.",
            `performanceTable[${index}].centerFrequencyHz`,
          ),
        );
      if (
        !record.frequencyRanges.some(
          (range) => row.channelWidthHz <= range.maximumHz - range.minimumHz,
        )
      )
        diagnostics.push(
          error(
            "CHANNEL_WIDER_THAN_BAND",
            "Channel width exceeds every declared frequency range.",
            `performanceTable[${index}].channelWidthHz`,
          ),
        );
    });
    const byWidth = new Map<number, typeof record.performanceTable>();
    for (const row of record.performanceTable)
      byWidth.set(row.channelWidthHz, [...(byWidth.get(row.channelWidthHz) ?? []), row]);
    for (const rows of byWidth.values()) {
      // Ordering can only be checked across rows that state a capacity; sensitivity-only
      // tables are legitimate where the manufacturer publishes no per-mode throughput.
      const capacityOrder = rows
        .filter((row) => row.capacityMbps !== undefined)
        .sort((a, b) => (a.capacityMbps as number) - (b.capacityMbps as number));
      for (let index = 1; index < capacityOrder.length; index += 1)
        if (
          (capacityOrder[index] as (typeof rows)[number]).receiverSensitivityDbm <
          (capacityOrder[index - 1] as (typeof rows)[number]).receiverSensitivityDbm
        )
          diagnostics.push(
            warning(
              "SENSITIVITY_CAPACITY_ORDER",
              "Higher-capacity modulation has a more sensitive threshold; verify the source table.",
              "performanceTable",
            ),
          );
    }
  } else if (record.recordType === "antenna") {
    diagnostics.push(...validateRanges(record.frequencyRanges, "frequencyRanges"));
    if (!record.manufacturerId.trim() || !record.model.trim())
      diagnostics.push(
        error("ANTENNA_IDENTITY_REQUIRED", "Antenna manufacturerId and model are required."),
      );
    if (!Number.isFinite(record.peakGainDbi))
      diagnostics.push(error("INVALID_GAIN", "Peak gain must be finite.", "peakGainDbi"));
    if (
      (record.horizontalBeamwidthDegrees !== undefined &&
        (!Number.isFinite(record.horizontalBeamwidthDegrees) ||
          record.horizontalBeamwidthDegrees <= 0 ||
          record.horizontalBeamwidthDegrees > 360)) ||
      (record.verticalBeamwidthDegrees !== undefined &&
        (!Number.isFinite(record.verticalBeamwidthDegrees) ||
          record.verticalBeamwidthDegrees <= 0 ||
          record.verticalBeamwidthDegrees > 360))
    )
      diagnostics.push(error("INVALID_BEAMWIDTH", "Beamwidths must be finite and in (0, 360]."));
    if (record.patternPoints !== undefined)
      diagnostics.push(...validatePatternPoints(record.patternPoints));
    if (
      record.horizontalBeamwidthDegrees !== undefined &&
      record.verticalBeamwidthDegrees !== undefined &&
      record.horizontalBeamwidthDegrees > 0 &&
      record.verticalBeamwidthDegrees > 0
    ) {
      const estimatedDirectivity =
        10 *
        Math.log10(41_253 / (record.horizontalBeamwidthDegrees * record.verticalBeamwidthDegrees));
      if (Math.abs(record.peakGainDbi - estimatedDirectivity) > 8)
        diagnostics.push(
          warning(
            "GAIN_BEAMWIDTH_INCONSISTENT",
            "Peak gain differs by more than 8 dB from the rough beamwidth-derived directivity estimate; confirm units and pattern cuts.",
          ),
        );
    }
  } else if (record.recordType === "regulatory-variant") {
    if (!record.productId.trim())
      diagnostics.push(
        error(
          "REGULATORY_PRODUCT_REQUIRED",
          "Regulatory variant productId is required.",
          "productId",
        ),
      );
    if (record.regionCode !== "US")
      diagnostics.push(
        error("REGULATORY_REGION_INVALID", "Regulatory region is unsupported.", "regionCode"),
      );
    if (record.certifications.length === 0)
      diagnostics.push(
        error(
          "REGULATORY_CERTIFICATION_REQUIRED",
          "At least one certification is required.",
          "certifications",
        ),
      );
    record.certifications.forEach((certification, index) => {
      if (certification.authority !== "FCC")
        diagnostics.push(
          error(
            "REGULATORY_AUTHORITY_INVALID",
            "Regulatory authority is unsupported.",
            `certifications[${index}].authority`,
          ),
        );
      if (
        !["certification", "suppliers-declaration-of-conformity"].includes(
          certification.authorizationType,
        )
      )
        diagnostics.push(
          error(
            "REGULATORY_AUTHORIZATION_TYPE_INVALID",
            "Regulatory authorization type is unsupported.",
            `certifications[${index}].authorizationType`,
          ),
        );
      if (!certification.rulePart.trim())
        diagnostics.push(
          error(
            "REGULATORY_RULE_PART_REQUIRED",
            "Regulatory rulePart is required.",
            `certifications[${index}].rulePart`,
          ),
        );
      if (certification.authorizationType === "certification" && !certification.identifier?.trim())
        diagnostics.push(
          error(
            "REGULATORY_CERTIFICATION_IDENTIFIER_REQUIRED",
            "Certified equipment requires a non-empty authorization identifier.",
            `certifications[${index}].identifier`,
          ),
        );
      if (
        certification.authorizationType === "suppliers-declaration-of-conformity" &&
        certification.identifier !== undefined
      )
        diagnostics.push(
          error(
            "REGULATORY_SDOC_IDENTIFIER_FORBIDDEN",
            "Supplier's Declaration of Conformity must not carry an authorization identifier.",
            `certifications[${index}].identifier`,
          ),
        );
    });
    diagnostics.push(
      ...validateRanges(record.authorizedFrequencyRanges, "authorizedFrequencyRanges"),
    );
    if (
      record.maximumConductedPowerDbm !== undefined &&
      !Number.isFinite(record.maximumConductedPowerDbm)
    )
      diagnostics.push(
        error(
          "REGULATORY_POWER_INVALID",
          "Maximum conducted power must be finite.",
          "maximumConductedPowerDbm",
        ),
      );
    if (record.maximumEirpDbm !== undefined && !Number.isFinite(record.maximumEirpDbm))
      diagnostics.push(
        error("REGULATORY_POWER_INVALID", "Maximum EIRP must be finite.", "maximumEirpDbm"),
      );
    if (
      record.maximumConductedPowerDbm !== undefined &&
      record.maximumEirpDbm !== undefined &&
      record.maximumEirpDbm < record.maximumConductedPowerDbm
    )
      diagnostics.push(
        warning(
          "REGULATORY_EIRP_BELOW_CONDUCTED_POWER",
          "Maximum EIRP is below maximum conducted power; verify antenna gain and source values.",
          "maximumEirpDbm",
        ),
      );
  } else if (record.recordType === "orderable-item") {
    if (!record.manufacturerId.trim())
      diagnostics.push(
        error(
          "ORDERABLE_MANUFACTURER_REQUIRED",
          "Orderable item manufacturerId is required.",
          "manufacturerId",
        ),
      );
    if (!record.partNumber.trim())
      diagnostics.push(
        error(
          "ORDERABLE_PART_NUMBER_REQUIRED",
          "Orderable item partNumber is required.",
          "partNumber",
        ),
      );
    if (!record.description.trim())
      diagnostics.push(
        error(
          "ORDERABLE_DESCRIPTION_REQUIRED",
          "Orderable item description is required.",
          "description",
        ),
      );
    if (
      ![
        "radio",
        "antenna",
        "license",
        "power",
        "mount",
        "cable",
        "surge",
        "accessory",
        "support",
      ].includes(record.category)
    )
      diagnostics.push(
        error("ORDERABLE_CATEGORY_INVALID", "Orderable item category is unsupported.", "category"),
      );
  } else {
    if (!record.productId.trim())
      diagnostics.push(
        error("BOM_PRODUCT_REQUIRED", "BOM rule productId is required.", "productId"),
      );
    if (!record.name.trim())
      diagnostics.push(error("BOM_NAME_REQUIRED", "BOM rule name is required.", "name"));
    if (record.items.length === 0 && (record.unsourcedRequirements?.length ?? 0) === 0)
      diagnostics.push(
        error(
          "BOM_REQUIREMENTS_REQUIRED",
          "BOM rule must emit an item or an unsourced requirement.",
          "items",
        ),
      );
    record.items.forEach((item, index) => {
      const field = `items[${index}]`;
      if (!item.orderableItemId.trim())
        diagnostics.push(
          error(
            "BOM_ITEM_ID_REQUIRED",
            "BOM item orderableItemId is required.",
            `${field}.orderableItemId`,
          ),
        );
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0)
        diagnostics.push(
          error(
            "BOM_QUANTITY_INVALID",
            "BOM item quantity must be a positive safe integer.",
            `${field}.quantity`,
          ),
        );
      if (!["required", "recommended", "optional", "spare"].includes(item.necessity))
        diagnostics.push(
          error(
            "BOM_NECESSITY_INVALID",
            "BOM item necessity is unsupported.",
            `${field}.necessity`,
          ),
        );
      if (!["per-end", "per-link", "fixed"].includes(item.quantityBasis))
        diagnostics.push(
          error(
            "BOM_QUANTITY_BASIS_INVALID",
            "BOM item quantityBasis is unsupported.",
            `${field}.quantityBasis`,
          ),
        );
      if (!item.reason.trim())
        diagnostics.push(
          error("BOM_REASON_REQUIRED", "BOM item reason is required.", `${field}.reason`),
        );
    });
    record.unsourcedRequirements?.forEach((requirement, index) => {
      if (!requirement.description.trim() || !requirement.reason.trim())
        diagnostics.push(
          error(
            "BOM_UNSOURCED_REQUIREMENT_INVALID",
            "Unsourced requirement description and reason must be non-empty.",
            `unsourcedRequirements[${index}]`,
          ),
        );
    });
    record.when.forEach((predicate, index) => {
      diagnostics.push(...validateBomPredicate(predicate, index));
    });
  }
  return { valid: !diagnostics.some(({ severity }) => severity === "error"), diagnostics };
}

function referencedRecord(
  recordsById: ReadonlyMap<string, readonly CatalogRecord[]>,
  record: CatalogRecord,
  targetId: string,
  field: string,
  expectedType: CatalogRecord["recordType"],
  row: number,
): CatalogDiagnostic[] {
  const matches = recordsById.get(targetId) ?? [];
  if (matches.length === 0)
    return [
      {
        ...error(
          "CATALOG_REFERENCE_MISSING",
          `${record.recordType}.${field} does not resolve within the catalog bundle.`,
          field,
        ),
        row,
      },
    ];
  if (!matches.some(({ recordType }) => recordType === expectedType))
    return [
      {
        ...error(
          "CATALOG_REFERENCE_TYPE_INVALID",
          `${record.recordType}.${field} must reference a ${expectedType} record.`,
          field,
        ),
        row,
      },
    ];
  return [];
}

/** Validate record content, exact-revision uniqueness, and every modeled cross-reference. */
export function validateCatalogBundle(records: readonly CatalogRecord[]): CatalogValidationResult {
  const diagnostics: CatalogDiagnostic[] = [];
  const recordsById = new Map<string, CatalogRecord[]>();
  const exactRevisions = new Set<string>();
  records.forEach((record, index) => {
    diagnostics.push(
      ...validateCatalogRecord(record).diagnostics.map((diagnostic) => ({
        ...diagnostic,
        row: index + 1,
      })),
    );
    const exactRevision = `${record.schemaVersion}\u0000${record.recordType}\u0000${record.id}\u0000${record.revision}`;
    if (exactRevisions.has(exactRevision))
      diagnostics.push({
        severity: "error",
        code: "CATALOG_REVISION_DUPLICATED",
        message: "Catalog contains the same record identity and revision more than once.",
        field: "id",
        row: index + 1,
      });
    exactRevisions.add(exactRevision);
    const matches = recordsById.get(record.id) ?? [];
    recordsById.set(record.id, [...matches, record]);
  });

  records.forEach((record, index) => {
    const row = index + 1;
    if (record.recordType === "product")
      diagnostics.push(
        ...referencedRecord(
          recordsById,
          record,
          record.manufacturerId,
          "manufacturerId",
          "manufacturer",
          row,
        ),
      );
    else if (record.recordType === "firmware-variant")
      diagnostics.push(
        ...referencedRecord(recordsById, record, record.productId, "productId", "product", row),
      );
    else if (record.recordType === "radio-performance-profile") {
      diagnostics.push(
        ...referencedRecord(recordsById, record, record.productId, "productId", "product", row),
      );
      if (record.firmwareVariantId !== undefined)
        diagnostics.push(
          ...referencedRecord(
            recordsById,
            record,
            record.firmwareVariantId,
            "firmwareVariantId",
            "firmware-variant",
            row,
          ),
        );
    } else if (record.recordType === "antenna") {
      diagnostics.push(
        ...referencedRecord(
          recordsById,
          record,
          record.manufacturerId,
          "manufacturerId",
          "manufacturer",
          row,
        ),
      );
      if (record.productId !== undefined)
        diagnostics.push(
          ...referencedRecord(recordsById, record, record.productId, "productId", "product", row),
        );
    } else if (record.recordType === "regulatory-variant" || record.recordType === "bom-rule") {
      diagnostics.push(
        ...referencedRecord(recordsById, record, record.productId, "productId", "product", row),
      );
      if (record.recordType === "bom-rule")
        record.items.forEach((item, itemIndex) => {
          diagnostics.push(
            ...referencedRecord(
              recordsById,
              record,
              item.orderableItemId,
              `items[${itemIndex}].orderableItemId`,
              "orderable-item",
              row,
            ),
          );
        });
    }
    if (record.supersededById !== undefined) {
      diagnostics.push(
        ...referencedRecord(
          recordsById,
          record,
          record.supersededById,
          "supersededById",
          record.recordType,
          row,
        ),
      );
      if (record.supersededById === record.id)
        diagnostics.push({
          severity: "error",
          code: "CATALOG_SUCCESSOR_SELF_REFERENCE",
          message: "A superseded record cannot reference itself as its successor.",
          field: "supersededById",
          row,
        });
    }
  });
  return { valid: !diagnostics.some(({ severity }) => severity === "error"), diagnostics };
}
