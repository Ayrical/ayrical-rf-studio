import { canonicalJsonStringify, sha256Text } from "@ayrical-rf/import-core";
import { assertWgs84Position } from "@ayrical-rf/map-core";
import { assertCogEvidence } from "./cog-types.js";
import { assertRasterSampleSource } from "./raster-provenance.js";
import {
  TERRAIN_MAX_SAMPLES,
  TERRAIN_PACKAGE_FORMAT,
  TERRAIN_PACKAGE_MAX_BYTES,
  TERRAIN_PACKAGE_VERSION,
  type TerrainProfile,
  type TerrainProfilePackage,
} from "./types.js";

function packagePayload(profile: TerrainProfile) {
  return { format: TERRAIN_PACKAGE_FORMAT, formatVersion: TERRAIN_PACKAGE_VERSION, profile };
}

function exactIso(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length > 64 || new Date(value).toISOString() !== value)
    throw new TypeError(`${label} must be exact UTC ISO-8601`);
}

function samePosition(
  left: { readonly longitude: number; readonly latitude: number },
  right: { readonly longitude: number; readonly latitude: number },
): boolean {
  return (
    Math.abs(left.longitude - right.longitude) <= 1e-9 &&
    Math.abs(left.latitude - right.latitude) <= 1e-9
  );
}

export function assertTerrainProfile(profile: unknown): asserts profile is TerrainProfile {
  if (typeof profile !== "object" || profile === null || Array.isArray(profile))
    throw new TypeError("profile must be an object");
  const record = profile as Record<string, unknown>;
  for (const field of ["id", "linkId", "providerId"] as const) {
    if (
      typeof record[field] !== "string" ||
      !(record[field] as string).trim() ||
      (record[field] as string).length > 256
    )
      throw new TypeError(`profile.${field} must be a bounded non-empty string`);
  }
  exactIso(record.generatedAt, "profile.generatedAt");
  assertWgs84Position(record.start as never, "profile.start");
  assertWgs84Position(record.end as never, "profile.end");
  if (
    typeof record.pathDistanceMeters !== "number" ||
    !Number.isFinite(record.pathDistanceMeters) ||
    record.pathDistanceMeters <= 0 ||
    record.pathDistanceMeters > 2_000_000
  )
    throw new RangeError("profile.pathDistanceMeters is outside the safety range");
  if (
    typeof record.spacingMeters !== "number" ||
    !Number.isFinite(record.spacingMeters) ||
    record.spacingMeters <= 0 ||
    record.spacingMeters > 10_000
  )
    throw new RangeError("profile.spacingMeters is outside the safety range");
  if (
    !Array.isArray(record.samples) ||
    record.samples.length < 2 ||
    record.samples.length > TERRAIN_MAX_SAMPLES
  )
    throw new RangeError(`profile.samples must contain 2 to ${TERRAIN_MAX_SAMPLES} samples`);
  if (record.cogEvidence !== undefined) assertCogEvidence(record.cogEvidence);
  let prior = -1;
  let rasterVerticalCrs: unknown;
  for (const [index, raw] of record.samples.entries()) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new TypeError(`profile.samples[${index}] must be an object`);
    const sample = raw as Record<string, unknown>;
    if (sample.index !== index)
      throw new RangeError(`profile.samples[${index}].index must equal ${index}`);
    if (
      typeof sample.distanceMeters !== "number" ||
      !Number.isFinite(sample.distanceMeters) ||
      sample.distanceMeters < 0 ||
      sample.distanceMeters <= prior
    )
      throw new RangeError(`profile.samples[${index}].distanceMeters must increase`);
    if (index === 0 && sample.distanceMeters !== 0)
      throw new RangeError("First terrain sample distance must be zero");
    const expectedDistance = (record.spacingMeters as number) * index;
    if (
      Math.abs((sample.distanceMeters as number) - expectedDistance) >
      Math.max(1e-6, expectedDistance * 1e-9)
    )
      throw new RangeError(`profile.samples[${index}] is not uniformly spaced`);
    prior = sample.distanceMeters;
    assertWgs84Position(sample.position as never, `profile.samples[${index}].position`);
    if (
      sample.elevationMeters !== null &&
      (typeof sample.elevationMeters !== "number" || !Number.isFinite(sample.elevationMeters))
    )
      throw new TypeError(`profile.samples[${index}].elevationMeters must be finite or null`);
    if (typeof sample.source !== "object" || sample.source === null || Array.isArray(sample.source))
      throw new TypeError(`profile.samples[${index}].source must be an object`);
    const source = sample.source as Record<string, unknown>;
    for (const field of ["providerId", "datasetName", "serviceVersion", "endpoint"] as const) {
      if (
        typeof source[field] !== "string" ||
        !(source[field] as string).trim() ||
        (source[field] as string).length > 2_048
      )
        throw new TypeError(`profile.samples[${index}].source.${field} is invalid`);
    }
    if (source.raster !== undefined) {
      assertRasterSampleSource(
        source.raster,
        sample.elevationMeters,
        record.cogEvidence !== undefined,
      );
      const verticalCrs = (source.raster as Record<string, unknown>).verticalCrs;
      if (rasterVerticalCrs !== undefined && rasterVerticalCrs !== verticalCrs)
        throw new RangeError(
          "Terrain profile cannot mix raster vertical datums without transformation",
        );
      rasterVerticalCrs = verticalCrs;
    }
    if (source.providerId === "offline-geotiff" && source.raster === undefined)
      throw new TypeError("Offline GeoTIFF samples require raster provenance");
    if (record.cogEvidence !== undefined) {
      const evidence = record.cogEvidence as import("./cog-types.js").CogProfileEvidence;
      if (
        source.providerId !== "project-cog-range" ||
        source.raster === undefined ||
        !evidence.sources.some(
          (candidate) =>
            candidate.sha256 === source.responseSha256 &&
            candidate.vertical.crs === (source.raster as Record<string, unknown>).verticalCrs,
        )
      )
        throw new TypeError("COG sample is not bound to its immutable source descriptor");
    } else if (source.providerId === "project-cog-range")
      throw new TypeError("COG samples require range evidence");
    exactIso(source.retrievedAt, `profile.samples[${index}].source.retrievedAt`);
    if (
      source.rasterId !== null &&
      (!Number.isSafeInteger(source.rasterId) || (source.rasterId as number) < 0)
    )
      throw new TypeError(`profile.samples[${index}].source.rasterId is invalid`);
    if (
      source.acquisitionDate !== null &&
      (typeof source.acquisitionDate !== "string" || source.acquisitionDate.length > 128)
    )
      throw new TypeError(`profile.samples[${index}].source.acquisitionDate is invalid`);
    if (
      source.resolutionMeters !== null &&
      (typeof source.resolutionMeters !== "number" ||
        !Number.isFinite(source.resolutionMeters) ||
        source.resolutionMeters <= 0)
    )
      throw new TypeError(`profile.samples[${index}].source.resolutionMeters is invalid`);
    if (typeof source.responseSha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.responseSha256))
      throw new TypeError(`profile.samples[${index}].source.responseSha256 is invalid`);
  }
  if (Math.abs(prior - (record.pathDistanceMeters as number)) > 0.001)
    throw new RangeError("Last terrain sample does not end at pathDistanceMeters");
  const typedSamples = record.samples as Array<Record<string, unknown>>;
  const startPosition = typedSamples[0]?.position as { longitude: number; latitude: number };
  const endPosition = typedSamples.at(-1)?.position as { longitude: number; latitude: number };
  if (
    !samePosition(startPosition, record.start as never) ||
    !samePosition(endPosition, record.end as never)
  )
    throw new RangeError("Terrain sample endpoints do not match the profile endpoints");
  if (
    typeof record.diagnostics !== "object" ||
    record.diagnostics === null ||
    Array.isArray(record.diagnostics)
  )
    throw new TypeError("profile.diagnostics must be an object");
  const missing = typedSamples.filter(({ elevationMeters }) => elevationMeters === null).length;
  const diagnostics = record.diagnostics as Record<string, unknown>;
  if (diagnostics.missingSampleCount !== missing || diagnostics.complete !== (missing === 0))
    throw new RangeError("profile.diagnostics does not match its samples");
  if (!Array.isArray(diagnostics.warnings) || diagnostics.warnings.length > TERRAIN_MAX_SAMPLES)
    throw new RangeError("profile.diagnostics.warnings is outside its safety bounds");
  for (const [index, warning] of diagnostics.warnings.entries()) {
    if (typeof warning !== "string" || warning.length > 2_048)
      throw new TypeError(`profile.diagnostics.warnings[${index}] is invalid`);
  }
  if (
    !Array.isArray(diagnostics.coverageGaps) ||
    diagnostics.coverageGaps.length > TERRAIN_MAX_SAMPLES
  )
    throw new RangeError("profile.diagnostics.coverageGaps is outside its safety bounds");
  const expectedGaps: Array<{ startIndex: number; endIndex: number }> = [];
  let gapStart: number | undefined;
  typedSamples.forEach((sample, index) => {
    if (sample.elevationMeters === null && gapStart === undefined) gapStart = index;
    if (sample.elevationMeters !== null && gapStart !== undefined) {
      expectedGaps.push({ startIndex: gapStart, endIndex: index - 1 });
      gapStart = undefined;
    }
  });
  if (gapStart !== undefined)
    expectedGaps.push({ startIndex: gapStart, endIndex: typedSamples.length - 1 });
  const actualGaps = diagnostics.coverageGaps.map((raw, index) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new TypeError(`profile.diagnostics.coverageGaps[${index}] is invalid`);
    const gap = raw as Record<string, unknown>;
    const expected = expectedGaps[index];
    if (
      !expected ||
      gap.startIndex !== expected.startIndex ||
      gap.endIndex !== expected.endIndex ||
      gap.startDistanceMeters !== typedSamples[expected.startIndex]?.distanceMeters ||
      gap.endDistanceMeters !== typedSamples[expected.endIndex]?.distanceMeters
    )
      throw new RangeError("profile.diagnostics.coverageGaps does not match its samples");
    return gap;
  });
  if (actualGaps.length !== expectedGaps.length)
    throw new RangeError("profile.diagnostics.coverageGaps does not match its samples");
}

export function createTerrainProfilePackage(profile: TerrainProfile): TerrainProfilePackage {
  assertTerrainProfile(profile);
  const payload = packagePayload(profile);
  return {
    ...payload,
    integrity: { algorithm: "sha256", payloadSha256: sha256Text(canonicalJsonStringify(payload)) },
  };
}

export function serializeTerrainProfilePackage(value: TerrainProfilePackage): string {
  assertTerrainProfilePackage(value);
  return canonicalJsonStringify(value);
}

export function parseTerrainProfilePackage(text: string): TerrainProfilePackage {
  if (new TextEncoder().encode(text).byteLength > TERRAIN_PACKAGE_MAX_BYTES)
    throw new RangeError("Terrain profile package exceeds the 5 MiB import limit");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError("Terrain profile package is not valid JSON");
  }
  assertTerrainProfilePackage(value);
  return value;
}

export function assertTerrainProfilePackage(
  value: unknown,
): asserts value is TerrainProfilePackage {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Terrain package must be an object");
  const record = value as Record<string, unknown>;
  if (record.format !== TERRAIN_PACKAGE_FORMAT || record.formatVersion !== TERRAIN_PACKAGE_VERSION)
    throw new RangeError("Unsupported terrain profile package format or version");
  assertTerrainProfile(record.profile);
  if (
    typeof record.integrity !== "object" ||
    record.integrity === null ||
    Array.isArray(record.integrity)
  )
    throw new TypeError("Terrain package integrity must be an object");
  const integrity = record.integrity as Record<string, unknown>;
  if (
    integrity.algorithm !== "sha256" ||
    typeof integrity.payloadSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(integrity.payloadSha256)
  )
    throw new TypeError("Terrain package integrity is invalid");
  const expected = sha256Text(canonicalJsonStringify(packagePayload(record.profile)));
  if (integrity.payloadSha256 !== expected)
    throw new RangeError("Terrain profile package checksum does not match its payload");
}

export function terrainProfilePackageBytes(value: TerrainProfilePackage): number {
  return new TextEncoder().encode(serializeTerrainProfilePackage(value)).byteLength;
}
