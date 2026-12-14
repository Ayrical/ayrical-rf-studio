import { assertWgs84Coverage } from "./geometry.js";
import {
  MAP_PACKAGE_SCHEMA_VERSION,
  type MapLayerType,
  type OfflineDatasetManifestEntry,
  type OfflinePackageManifest,
  type OfflinePackageStateEvent,
  type OfflinePackageStatus,
} from "./types.js";

const STATUS_VALUES: readonly OfflinePackageStatus[] = [
  "planned",
  "downloading",
  "ready",
  "stale",
  "corrupt",
  "removed",
];
const LAYER_VALUES: readonly MapLayerType[] = [
  "vector-basemap",
  "elevation",
  "aerial-imagery",
  "buildings",
  "land-cover-clutter",
  "weather-climate",
];
const RESERVED_VERSIONS = new Set(["current", "head", "latest", "unknown", "unspecified"]);

const ALLOWED_TRANSITIONS: Readonly<Record<OfflinePackageStatus, readonly OfflinePackageStatus[]>> =
  {
    planned: ["downloading", "removed"],
    downloading: ["planned", "ready", "corrupt", "removed"],
    ready: ["stale", "corrupt", "removed"],
    stale: ["downloading", "removed"],
    corrupt: ["downloading", "removed"],
    removed: [],
  };

function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
}

function stringValue(value: unknown, label: string, maximum = 2_048): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum)
    throw new TypeError(`${label} must be a non-empty string no longer than ${maximum} characters`);
}

function safeBytes(value: unknown, label: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new RangeError(`${label} must be a non-negative safe integer`);
}

function exactIso(value: unknown, label: string): asserts value is string {
  stringValue(value, label, 64);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString() !== value)
    throw new RangeError(`${label} must be an exact UTC ISO-8601 timestamp`);
}

function status(value: unknown, label: string): asserts value is OfflinePackageStatus {
  if (!STATUS_VALUES.includes(value as OfflinePackageStatus))
    throw new TypeError(`${label} is not a supported package status`);
}

function layerType(value: unknown, label: string): asserts value is MapLayerType {
  if (!LAYER_VALUES.includes(value as MapLayerType))
    throw new TypeError(`${label} is not a supported map layer type`);
}

function httpsOrS3(value: unknown, label: string): asserts value is string {
  stringValue(value, label, 4_096);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`${label} must be an absolute URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "s3:")
    throw new RangeError(`${label} must use https or s3`);
  if (parsed.username || parsed.password)
    throw new RangeError(`${label} must not contain credentials`);
}

function validateAttribution(value: unknown, label: string): void {
  record(value, label);
  stringValue(value.text, `${label}.text`);
  httpsOrS3(value.url, `${label}.url`);
}

function validateLicense(value: unknown, label: string): void {
  record(value, label);
  stringValue(value.name, `${label}.name`);
  httpsOrS3(value.url, `${label}.url`);
  if (value.spdxId !== undefined) stringValue(value.spdxId, `${label}.spdxId`, 128);
  if (typeof value.requiresAttribution !== "boolean")
    throw new TypeError(`${label}.requiresAttribution must be boolean`);
  if (typeof value.allowsRedistribution !== "boolean")
    throw new TypeError(`${label}.allowsRedistribution must be boolean`);
  stringValue(value.notes, `${label}.notes`, 8_192);
}

function validateProvenance(value: unknown, label: string): void {
  record(value, label);
  stringValue(value.publisher, `${label}.publisher`);
  httpsOrS3(value.landingPage, `${label}.landingPage`);
  if (value.metadataEndpoint !== undefined)
    httpsOrS3(value.metadataEndpoint, `${label}.metadataEndpoint`);
  if (value.downloadEndpoint !== undefined)
    httpsOrS3(value.downloadEndpoint, `${label}.downloadEndpoint`);
  if (value.accessedAt !== undefined) exactIso(value.accessedAt, `${label}.accessedAt`);
  stringValue(value.notes, `${label}.notes`, 8_192);
}

function validateDatasetEntry(
  value: unknown,
  label: string,
  maxPolygonVertices: number,
): asserts value is OfflineDatasetManifestEntry {
  record(value, label);
  stringValue(value.datasetId, `${label}.datasetId`, 256);
  stringValue(value.providerId, `${label}.providerId`, 256);
  stringValue(value.datasetVersion, `${label}.datasetVersion`, 256);
  if (RESERVED_VERSIONS.has(value.datasetVersion.trim().toLowerCase()))
    throw new RangeError(`${label}.datasetVersion must be a concrete upstream version`);
  layerType(value.layerType, `${label}.layerType`);
  record(value.coverage, `${label}.coverage`);
  assertWgs84Coverage(value.coverage as never, maxPolygonVertices);
  safeBytes(value.sizeBytes, `${label}.sizeBytes`);
  if (typeof value.checksumSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.checksumSha256))
    throw new RangeError(`${label}.checksumSha256 must be a lowercase 64-character SHA-256 digest`);
  validateAttribution(value.attribution, `${label}.attribution`);
  validateLicense(value.license, `${label}.license`);
  validateProvenance(value.provenance, `${label}.provenance`);
}

function assertAllowedTransition(from: OfflinePackageStatus, to: OfflinePackageStatus): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to))
    throw new RangeError(`Offline package cannot transition from ${from} to ${to}`);
}

function validateHistory(
  history: unknown,
  currentStatus: OfflinePackageStatus,
  createdAt: string,
  updatedAt: string,
): asserts history is readonly OfflinePackageStateEvent[] {
  if (!Array.isArray(history) || history.length > 100_000)
    throw new RangeError("stateHistory must be an array within the safety limit");
  let priorStatus: OfflinePackageStatus = "planned";
  let priorTime = createdAt;
  history.forEach((event, index) => {
    const label = `stateHistory[${index}]`;
    record(event, label);
    status(event.from, `${label}.from`);
    status(event.to, `${label}.to`);
    if (event.from !== priorStatus)
      throw new RangeError(`${label}.from does not continue the prior package status`);
    assertAllowedTransition(event.from, event.to);
    exactIso(event.occurredAt, `${label}.occurredAt`);
    if (event.occurredAt < priorTime || event.occurredAt > updatedAt)
      throw new RangeError(`${label}.occurredAt is outside the manifest timeline`);
    stringValue(event.actorId, `${label}.actorId`, 256);
    stringValue(event.reason, `${label}.reason`, 2_048);
    priorStatus = event.to;
    priorTime = event.occurredAt;
  });
  if (priorStatus !== currentStatus)
    throw new RangeError("Manifest status does not match the state history");
}

export function assertOfflinePackageManifest(
  value: unknown,
  options: { readonly maxDatasets?: number; readonly maxPolygonVertices?: number } = {},
): asserts value is OfflinePackageManifest {
  const maxDatasets = options.maxDatasets ?? 10_000;
  const maxPolygonVertices = options.maxPolygonVertices ?? 100_000;
  if (!Number.isSafeInteger(maxDatasets) || maxDatasets < 1 || maxDatasets > 100_000)
    throw new RangeError("maxDatasets is outside the supported safety range");
  record(value, "manifest");
  if (value.schemaVersion !== MAP_PACKAGE_SCHEMA_VERSION)
    throw new RangeError("Unsupported offline map package schema version");
  stringValue(value.id, "manifest.id", 256);
  stringValue(value.name, "manifest.name", 512);
  exactIso(value.createdAt, "manifest.createdAt");
  exactIso(value.updatedAt, "manifest.updatedAt");
  if (value.updatedAt < value.createdAt)
    throw new RangeError("manifest.updatedAt must not precede createdAt");
  status(value.status, "manifest.status");
  if (!Array.isArray(value.datasets) || value.datasets.length > maxDatasets)
    throw new RangeError(`manifest.datasets must contain no more than ${maxDatasets} entries`);
  const identities = new Set<string>();
  let totalSize = 0;
  value.datasets.forEach((dataset, index) => {
    validateDatasetEntry(dataset, `manifest.datasets[${index}]`, maxPolygonVertices);
    const identity = `${dataset.providerId}:${dataset.datasetId}`;
    if (identities.has(identity)) throw new RangeError(`Duplicate manifest dataset '${identity}'`);
    identities.add(identity);
    if (!Number.isSafeInteger(totalSize + dataset.sizeBytes))
      throw new RangeError("Manifest dataset size sum exceeds safe integer precision");
    totalSize += dataset.sizeBytes;
  });
  safeBytes(value.totalSizeBytes, "manifest.totalSizeBytes");
  if (value.totalSizeBytes !== totalSize)
    throw new RangeError("manifest.totalSizeBytes does not equal the dataset size sum");
  validateHistory(value.stateHistory, value.status, value.createdAt, value.updatedAt);
}

export type NewOfflinePackageManifest = Omit<
  OfflinePackageManifest,
  "schemaVersion" | "status" | "totalSizeBytes" | "stateHistory" | "updatedAt"
>;

export function createOfflinePackageManifest(
  input: NewOfflinePackageManifest,
): OfflinePackageManifest {
  const totalSizeBytes = input.datasets.reduce((total, dataset) => {
    if (!Number.isSafeInteger(total + dataset.sizeBytes))
      throw new RangeError("Manifest dataset size sum exceeds safe integer precision");
    return total + dataset.sizeBytes;
  }, 0);
  const manifest: OfflinePackageManifest = {
    schemaVersion: MAP_PACKAGE_SCHEMA_VERSION,
    id: input.id,
    name: input.name,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    status: "planned",
    datasets: [...input.datasets],
    totalSizeBytes,
    stateHistory: [],
  };
  assertOfflinePackageManifest(manifest);
  return manifest;
}

export function allowedOfflinePackageTransitions(
  statusValue: OfflinePackageStatus,
): readonly OfflinePackageStatus[] {
  status(statusValue, "status");
  return ALLOWED_TRANSITIONS[statusValue];
}

export function transitionOfflinePackage(
  manifest: OfflinePackageManifest,
  to: OfflinePackageStatus,
  metadata: { readonly occurredAt: string; readonly actorId: string; readonly reason: string },
): OfflinePackageManifest {
  assertOfflinePackageManifest(manifest);
  status(to, "to");
  assertAllowedTransition(manifest.status, to);
  exactIso(metadata.occurredAt, "occurredAt");
  stringValue(metadata.actorId, "actorId", 256);
  stringValue(metadata.reason, "reason", 2_048);
  if (metadata.occurredAt < manifest.updatedAt)
    throw new RangeError("Transition timestamp must not precede manifest.updatedAt");
  const event: OfflinePackageStateEvent = {
    from: manifest.status,
    to,
    occurredAt: metadata.occurredAt,
    actorId: metadata.actorId,
    reason: metadata.reason,
  };
  const transitioned: OfflinePackageManifest = {
    ...manifest,
    updatedAt: metadata.occurredAt,
    status: to,
    stateHistory: [...manifest.stateHistory, event],
  };
  assertOfflinePackageManifest(transitioned);
  return transitioned;
}
