import { canonicalJsonStringify, fnv1a64Checksum } from "@ayrical-rf/import-core";
import { assertOfflinePackageManifest } from "./manifest.js";
import {
  MAP_PACKAGE_FORMAT,
  MAP_PACKAGE_FORMAT_VERSION,
  type MapPackageImportLimits,
  type OfflinePackageBundle,
  type OfflinePackageManifest,
} from "./types.js";

export const DEFAULT_MAP_PACKAGE_IMPORT_LIMITS: MapPackageImportLimits = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  maxDepth: 40,
  maxArrayItems: 200_000,
  maxObjectKeys: 100_000,
  maxDatasets: 10_000,
  maxPolygonVertices: 100_000,
});

export const HARD_MAP_PACKAGE_IMPORT_LIMITS: MapPackageImportLimits = Object.freeze({
  maxBytes: 100 * 1024 * 1024,
  maxDepth: 100,
  maxArrayItems: 2_000_000,
  maxObjectKeys: 1_000_000,
  maxDatasets: 100_000,
  maxPolygonVertices: 100_000,
});

export function canonicalMapJson(value: unknown): string {
  return canonicalJsonStringify(value);
}

export function mapManifestIntegrity(manifest: OfflinePackageManifest): `fnv1a64:${string}` {
  return fnv1a64Checksum(normalizeOfflinePackageManifest(manifest));
}

export function normalizeOfflinePackageManifest(
  manifest: OfflinePackageManifest,
): OfflinePackageManifest {
  assertOfflinePackageManifest(manifest);
  return JSON.parse(
    canonicalMapJson({
      ...manifest,
      datasets: [...manifest.datasets].sort((left, right) =>
        `${left.providerId}:${left.datasetId}`.localeCompare(
          `${right.providerId}:${right.datasetId}`,
        ),
      ),
    }),
  ) as OfflinePackageManifest;
}

export function exportOfflinePackageJson(manifest: OfflinePackageManifest): string {
  const normalized = normalizeOfflinePackageManifest(manifest);
  const bundle: OfflinePackageBundle = {
    format: MAP_PACKAGE_FORMAT,
    formatVersion: MAP_PACKAGE_FORMAT_VERSION,
    manifest: normalized,
    integrity: mapManifestIntegrity(normalized),
  };
  return `${JSON.stringify(JSON.parse(canonicalMapJson(bundle)), null, 2)}\n`;
}

function resolveLimits(overrides: Partial<MapPackageImportLimits>): MapPackageImportLimits {
  const limits = { ...DEFAULT_MAP_PACKAGE_IMPORT_LIMITS, ...overrides };
  for (const key of Object.keys(limits) as Array<keyof MapPackageImportLimits>) {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > HARD_MAP_PACKAGE_IMPORT_LIMITS[key])
      throw new RangeError(`Invalid map package import limit '${key}'`);
  }
  return limits;
}

function scanUntrusted(value: unknown, limits: MapPackageImportLimits): void {
  let arrayItems = 0;
  let objectKeys = 0;
  const visit = (candidate: unknown, path: string, depth: number): void => {
    if (depth > limits.maxDepth) throw new RangeError(`${path}: input is nested too deeply`);
    if (Array.isArray(candidate)) {
      arrayItems += candidate.length;
      if (arrayItems > limits.maxArrayItems)
        throw new RangeError(`${path}: total array items exceed the import limit`);
      candidate.forEach((entry, index) => {
        visit(entry, `${path}[${index}]`, depth + 1);
      });
      return;
    }
    if (typeof candidate !== "object" || candidate === null) return;
    const keys = Object.keys(candidate);
    objectKeys += keys.length;
    if (objectKeys > limits.maxObjectKeys)
      throw new RangeError(`${path}: total object keys exceed the import limit`);
    for (const key of keys) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        throw new RangeError(`${path}.${key}: unsafe object key`);
      visit((candidate as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };
  visit(value, "$", 0);
}

export function importOfflinePackageJson(
  text: string,
  overrides: Partial<MapPackageImportLimits> = {},
): OfflinePackageManifest {
  const limits = resolveLimits(overrides);
  if (new TextEncoder().encode(text).byteLength > limits.maxBytes)
    throw new RangeError("Offline map package exceeds the configured byte limit");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error("Offline map package is not valid JSON", { cause: error });
  }
  scanUntrusted(value, limits);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Offline map package root must be an object");
  const bundle = value as Record<string, unknown>;
  if (bundle.format !== MAP_PACKAGE_FORMAT || bundle.formatVersion !== MAP_PACKAGE_FORMAT_VERSION)
    throw new RangeError("Unsupported offline map package format or version");
  if (typeof bundle.integrity !== "string" || !/^fnv1a64:[a-f0-9]{16}$/.test(bundle.integrity))
    throw new RangeError("Offline map package integrity field is invalid");
  assertOfflinePackageManifest(bundle.manifest, {
    maxDatasets: limits.maxDatasets,
    maxPolygonVertices: limits.maxPolygonVertices,
  });
  const normalized = normalizeOfflinePackageManifest(bundle.manifest);
  if (mapManifestIntegrity(normalized) !== bundle.integrity)
    throw new Error("Offline map package manifest integrity mismatch");
  return normalized;
}
