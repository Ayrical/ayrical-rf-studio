import { parseCoordinate } from "./coordinates.js";
import type { DiagnosticCollector } from "./diagnostics.js";
import { parseIpAddress } from "./ip.js";
import type { RawImportRecord } from "./raw.js";
import { sha256Text } from "./sha256.js";
import type {
  ImportFieldMapping,
  NormalizedDeviceRecord,
  NormalizedImportRecord,
  NormalizedIpRecord,
  NormalizedSiteRecord,
  RecordKind,
} from "./types.js";
import { ImportConfigurationError } from "./types.js";

interface NormalizeResult {
  readonly record: NormalizedImportRecord | null;
  readonly identityFingerprint: string | null;
}

const MAPPING_FIELDS = {
  site: ["kind", "externalKey", "name", "latitude", "longitude", "address", "description"],
  device: ["kind", "externalKey", "name", "siteExternalKey", "vendor", "model", "serialNumber"],
  ip: ["kind", "externalKey", "address", "prefixLength", "deviceExternalKey", "interfaceName"],
} as const;

export function assertMappingConfiguration(
  mapping: unknown,
): asserts mapping is ImportFieldMapping {
  if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping)) {
    throw new ImportConfigurationError([{ field: "mapping", message: "must be an object" }]);
  }
  const object = mapping as Record<string, unknown>;
  const kind = object.kind;
  if (kind !== "site" && kind !== "device" && kind !== "ip") {
    throw new ImportConfigurationError([
      {
        field: "mapping.kind",
        message:
          kind === "link"
            ? "link records come from KML/KMZ or LPP migration, not from column-mapped rows"
            : 'must be "site", "device", or "ip"',
      },
    ]);
  }
  const issues: Array<{ field: string; message: string }> = [];
  const allowed = new Set<string>(MAPPING_FIELDS[kind]);
  const required = kind === "ip" ? "address" : "name";
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      issues.push({ field: `mapping.${key}`, message: "is not supported for this record kind" });
    }
  }
  for (const key of allowed) {
    const value = object[key];
    if (key === "kind") continue;
    if (value !== undefined && (typeof value !== "string" || value.trim().length === 0)) {
      issues.push({ field: `mapping.${key}`, message: "must be a non-empty source field name" });
    }
  }
  if (typeof object[required] !== "string" || object[required].trim().length === 0) {
    issues.push({ field: `mapping.${required}`, message: "is required" });
  }
  if (issues.length > 0) throw new ImportConfigurationError(issues);
}

function diagnosticLocation(record: RawImportRecord): {
  readonly recordIndex: number;
  readonly sourceLine?: number;
} {
  return record.sourceLine === undefined
    ? { recordIndex: record.index }
    : { recordIndex: record.index, sourceLine: record.sourceLine };
}

function scalarString(
  record: RawImportRecord,
  fieldName: string | undefined,
  required: boolean,
  diagnostics: DiagnosticCollector,
): string | undefined {
  if (fieldName === undefined) return undefined;
  const value = record.values.get(fieldName);
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    if (required) {
      diagnostics.add({
        severity: "error",
        code: "REQUIRED_VALUE_MISSING",
        message: `Mapped field "${fieldName}" is empty.`,
        field: fieldName,
        ...diagnosticLocation(record),
      });
    }
    return undefined;
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    diagnostics.add({
      severity: "error",
      code: "NON_SCALAR_VALUE",
      message: `Mapped field "${fieldName}" must contain a scalar value.`,
      field: fieldName,
      ...diagnosticLocation(record),
    });
    return undefined;
  }
  return String(value).trim().normalize("NFC");
}

function optionalProperty<T extends string, K extends string>(
  key: K,
  value: T | undefined,
): { readonly [P in K]: T } | Record<never, never> {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]: T });
}

function sourceKey(kind: RecordKind, value: string): string {
  return `${kind}:source:${sha256Text(value)}`;
}

function derivedKey(kind: RecordKind, canonicalIdentity: string): string {
  return `${kind}:derived:${sha256Text(canonicalIdentity)}`;
}

function canonical(parts: readonly unknown[]): string {
  return JSON.stringify(parts);
}

function externalIdentity(
  kind: RecordKind,
  sourceExternalKey: string | undefined,
  canonicalIdentity: string,
): Pick<NormalizedImportRecord, "externalKey" | "externalKeyOrigin" | "sourceExternalKey"> {
  return sourceExternalKey === undefined
    ? { externalKey: derivedKey(kind, canonicalIdentity), externalKeyOrigin: "derived" }
    : {
        externalKey: sourceKey(kind, sourceExternalKey),
        externalKeyOrigin: "source",
        sourceExternalKey,
      };
}

function numericCoordinate(
  record: RawImportRecord,
  fieldName: string | undefined,
  axis: "latitude" | "longitude",
  diagnostics: DiagnosticCollector,
): number | undefined {
  const value = scalarString(record, fieldName, false, diagnostics);
  if (value === undefined) return undefined;
  try {
    return parseCoordinate(value, axis);
  } catch (error) {
    diagnostics.add({
      severity: "error",
      code:
        error instanceof Error && error.message.includes("must be between")
          ? "COORDINATE_OUT_OF_RANGE"
          : "INVALID_COORDINATE",
      message: error instanceof Error ? error.message : `Mapped ${axis} is invalid.`,
      ...(fieldName === undefined ? {} : { field: fieldName }),
      ...diagnosticLocation(record),
    });
    return undefined;
  }
}

function normalizeSite(
  record: RawImportRecord,
  mapping: Extract<ImportFieldMapping, { readonly kind: "site" }>,
  diagnostics: DiagnosticCollector,
): NormalizeResult {
  const errorsBefore = diagnostics.errorCount;
  const name = scalarString(record, mapping.name, true, diagnostics);
  const sourceExternalKey = scalarString(record, mapping.externalKey, false, diagnostics);
  let latitude = numericCoordinate(record, mapping.latitude, "latitude", diagnostics);
  let longitude = numericCoordinate(record, mapping.longitude, "longitude", diagnostics);
  if (mapping.latitude === undefined && mapping.longitude === undefined && record.pointGeometry) {
    latitude = record.pointGeometry.latitude;
    longitude = record.pointGeometry.longitude;
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      diagnostics.add({
        severity: "error",
        code: "COORDINATE_OUT_OF_RANGE",
        message: "GeoJSON Point latitude must be between -90 and 90.",
        field: "geometry.coordinates[1]",
        ...diagnosticLocation(record),
      });
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      diagnostics.add({
        severity: "error",
        code: "COORDINATE_OUT_OF_RANGE",
        message: "GeoJSON Point longitude must be between -180 and 180.",
        field: "geometry.coordinates[0]",
        ...diagnosticLocation(record),
      });
    }
  }
  const hasOnlyOneCoordinate = (latitude === undefined) !== (longitude === undefined);
  if (hasOnlyOneCoordinate) {
    diagnostics.add({
      severity: "error",
      code: "INCOMPLETE_COORDINATE",
      message: "Latitude and longitude must either both be present or both be absent.",
      ...diagnosticLocation(record),
    });
  }
  const address = scalarString(record, mapping.address, false, diagnostics);
  const description = scalarString(record, mapping.description, false, diagnostics);
  const identity = canonical([name?.toLowerCase(), latitude, longitude, address]);
  const errorsAfter = diagnostics.errorCount;
  if (name === undefined || hasOnlyOneCoordinate || errorsAfter > errorsBefore) {
    return { record: null, identityFingerprint: null };
  }
  const normalized: NormalizedSiteRecord = {
    kind: "site",
    ...externalIdentity("site", sourceExternalKey, identity),
    name,
    ...(latitude === undefined ? {} : { latitudeDegrees: latitude }),
    ...(longitude === undefined ? {} : { longitudeDegrees: longitude }),
    ...optionalProperty("address", address),
    ...optionalProperty("description", description),
    sourceRecordIndex: record.index,
  };
  return { record: normalized, identityFingerprint: sha256Text(identity) };
}

function normalizeDevice(
  record: RawImportRecord,
  mapping: Extract<ImportFieldMapping, { readonly kind: "device" }>,
  diagnostics: DiagnosticCollector,
): NormalizeResult {
  const errorsBefore = diagnostics.errorCount;
  const name = scalarString(record, mapping.name, true, diagnostics);
  const sourceExternalKey = scalarString(record, mapping.externalKey, false, diagnostics);
  const sourceSiteKey = scalarString(record, mapping.siteExternalKey, false, diagnostics);
  const vendor = scalarString(record, mapping.vendor, false, diagnostics);
  const model = scalarString(record, mapping.model, false, diagnostics);
  const serialNumber = scalarString(record, mapping.serialNumber, false, diagnostics);
  const identity = canonical([
    name?.toLowerCase(),
    sourceSiteKey,
    vendor?.toLowerCase(),
    model?.toLowerCase(),
    serialNumber,
  ]);
  const errorsAfter = diagnostics.errorCount;
  if (name === undefined || errorsAfter > errorsBefore) {
    return { record: null, identityFingerprint: null };
  }
  const normalized: NormalizedDeviceRecord = {
    kind: "device",
    ...externalIdentity("device", sourceExternalKey, identity),
    name,
    ...(sourceSiteKey === undefined ? {} : { siteExternalKey: sourceKey("site", sourceSiteKey) }),
    ...optionalProperty("sourceSiteExternalKey", sourceSiteKey),
    ...optionalProperty("vendor", vendor),
    ...optionalProperty("model", model),
    ...optionalProperty("serialNumber", serialNumber),
    sourceRecordIndex: record.index,
  };
  return { record: normalized, identityFingerprint: sha256Text(identity) };
}

function normalizeIp(
  record: RawImportRecord,
  mapping: Extract<ImportFieldMapping, { readonly kind: "ip" }>,
  diagnostics: DiagnosticCollector,
): NormalizeResult {
  const errorsBefore = diagnostics.errorCount;
  const addressValue = scalarString(record, mapping.address, true, diagnostics);
  const sourceExternalKey = scalarString(record, mapping.externalKey, false, diagnostics);
  const sourceDeviceKey = scalarString(record, mapping.deviceExternalKey, false, diagnostics);
  const interfaceName = scalarString(record, mapping.interfaceName, false, diagnostics);
  const prefixValue = scalarString(record, mapping.prefixLength, false, diagnostics);
  const parsedAddress = addressValue === undefined ? null : parseIpAddress(addressValue);
  if (addressValue !== undefined && parsedAddress === null) {
    diagnostics.add({
      severity: "error",
      code: "INVALID_IP_ADDRESS",
      message: "Mapped address is not a valid IPv4, IPv6, or CIDR value.",
      field: mapping.address,
      ...diagnosticLocation(record),
    });
  }
  let mappedPrefix: number | undefined;
  if (prefixValue !== undefined) {
    mappedPrefix = /^\d{1,3}$/u.test(prefixValue) ? Number(prefixValue) : Number.NaN;
    const maximum = parsedAddress?.family === 4 ? 32 : 128;
    if (!Number.isInteger(mappedPrefix) || mappedPrefix < 0 || mappedPrefix > maximum) {
      diagnostics.add({
        severity: "error",
        code: "INVALID_PREFIX_LENGTH",
        message: `Prefix length must be an integer between 0 and ${maximum}.`,
        ...(mapping.prefixLength === undefined ? {} : { field: mapping.prefixLength }),
        ...diagnosticLocation(record),
      });
    }
  }
  if (
    mappedPrefix !== undefined &&
    parsedAddress?.embeddedPrefixLength !== undefined &&
    mappedPrefix !== parsedAddress.embeddedPrefixLength
  ) {
    diagnostics.add({
      severity: "error",
      code: "CONFLICTING_PREFIX_LENGTH",
      message: "Mapped prefix length conflicts with the prefix embedded in the address.",
      ...(mapping.prefixLength === undefined ? {} : { field: mapping.prefixLength }),
      ...diagnosticLocation(record),
    });
  }
  const prefixLength = mappedPrefix ?? parsedAddress?.embeddedPrefixLength;
  const identity = canonical([
    parsedAddress?.address,
    prefixLength,
    sourceDeviceKey,
    interfaceName,
  ]);
  const errorsAfter = diagnostics.errorCount;
  if (parsedAddress === null || errorsAfter > errorsBefore) {
    return { record: null, identityFingerprint: null };
  }
  const normalized: NormalizedIpRecord = {
    kind: "ip",
    ...externalIdentity("ip", sourceExternalKey, identity),
    address: parsedAddress.address,
    addressFamily: parsedAddress.family,
    ...(prefixLength === undefined ? {} : { prefixLength }),
    ...(sourceDeviceKey === undefined
      ? {}
      : { deviceExternalKey: sourceKey("device", sourceDeviceKey) }),
    ...optionalProperty("sourceDeviceExternalKey", sourceDeviceKey),
    ...optionalProperty("interfaceName", interfaceName),
    sourceRecordIndex: record.index,
  };
  return { record: normalized, identityFingerprint: sha256Text(identity) };
}

export function validateMapping(
  mapping: ImportFieldMapping,
  detectedFields: readonly string[],
  diagnostics: DiagnosticCollector,
): boolean {
  const errorsBefore = diagnostics.errorCount;
  const fieldSet = new Set(detectedFields);
  const references = Object.entries(mapping).filter(
    ([key, value]) => key !== "kind" && typeof value === "string",
  );
  for (const [mappingField, sourceField] of references) {
    if (!fieldSet.has(sourceField)) {
      diagnostics.add({
        severity: "error",
        code: "MAPPING_FIELD_NOT_FOUND",
        message: `Mapping references missing source field "${sourceField}".`,
        field: mappingField,
      });
    }
  }
  if (
    mapping.kind === "site" &&
    (mapping.latitude === undefined) !== (mapping.longitude === undefined)
  ) {
    diagnostics.add({
      severity: "error",
      code: "INCOMPLETE_COORDINATE_MAPPING",
      message: "Site latitude and longitude mappings must be supplied together.",
    });
  }
  return diagnostics.errorCount === errorsBefore;
}

export function normalizeRecords(
  rawRecords: readonly RawImportRecord[],
  mapping: ImportFieldMapping,
  diagnostics: DiagnosticCollector,
): {
  readonly records: readonly NormalizedImportRecord[];
  readonly rejectedRecords: number;
  readonly duplicateRecords: number;
} {
  const records: NormalizedImportRecord[] = [];
  const externalKeys = new Set<string>();
  const identityFingerprints = new Set<string>();
  let rejectedRecords = 0;
  let duplicateRecords = 0;
  for (const rawRecord of rawRecords) {
    if (!rawRecord.valid) {
      rejectedRecords += 1;
      continue;
    }
    if (mapping.kind === "link")
      throw new ImportConfigurationError([
        {
          field: "mapping.kind",
          message: "link records come from KML/KMZ or LPP migration, not from column-mapped rows",
        },
      ]);
    const result =
      mapping.kind === "site"
        ? normalizeSite(rawRecord, mapping, diagnostics)
        : mapping.kind === "device"
          ? normalizeDevice(rawRecord, mapping, diagnostics)
          : normalizeIp(rawRecord, mapping, diagnostics);
    if (result.record === null || result.identityFingerprint === null) {
      rejectedRecords += 1;
      continue;
    }
    const duplicateExternalKey = externalKeys.has(result.record.externalKey);
    const duplicateIdentity = identityFingerprints.has(result.identityFingerprint);
    if (duplicateExternalKey) {
      diagnostics.add({
        severity: "error",
        code: "DUPLICATE_EXTERNAL_KEY",
        message: "A preceding record has the same normalized external key.",
        ...diagnosticLocation(rawRecord),
      });
      duplicateRecords += 1;
      rejectedRecords += 1;
      continue;
    }
    if (duplicateIdentity) {
      diagnostics.add({
        severity: "warning",
        code: "POSSIBLE_DUPLICATE_RECORD",
        message:
          "A preceding record has the same normalized identity but a different source external key.",
        ...diagnosticLocation(rawRecord),
      });
      duplicateRecords += 1;
    }
    externalKeys.add(result.record.externalKey);
    identityFingerprints.add(result.identityFingerprint);
    records.push(result.record);
  }
  return { records, rejectedRecords, duplicateRecords };
}
