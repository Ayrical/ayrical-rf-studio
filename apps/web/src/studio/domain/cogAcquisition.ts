import { canonicalJsonStringify, sha256Hex } from "@ayrical-rf/import-core";
import {
  acquireTerrainProfile,
  assertCogSource,
  type CogRangeReader,
  createTerrainProfilePackage,
  openCog,
  type ProjectCogSource,
  type TerrainAcquisitionOptions,
  type TerrainPathPlan,
  type TerrainProfile,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import { readCogRange, readTerrainBlob, type TerrainScope } from "./terrainPersistence";

const MAX_RANGE_BYTES = 32 * 1024 * 1024,
  MAX_REQUESTS = 512;
interface RangeRecord {
  sourceSha256: string;
  offset: number;
  bytes: Uint8Array;
}
interface AcquisitionRequest {
  id: string;
  linkId: string;
  plan: TerrainPathPlan;
  generatedAt: string;
}
interface Bundle {
  format: "rfstudio.cog-ranges";
  version: 1;
  request: AcquisitionRequest;
  sources: ProjectCogSource[];
  ranges: { sourceSha256: string; offset: number; sha256: string; base64: string }[];
}
function encode(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
function decode(text: string) {
  if (text.length > 48 * 1024 * 1024) throw new RangeError("COG evidence range exceeds limit");
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
function validateSources(sources: readonly ProjectCogSource[], scope: TerrainScope) {
  if (sources.length < 1 || sources.length > 8)
    throw new RangeError("Choose one to eight COG sources covering the link");
  for (const source of sources) {
    assertCogSource(source);
    if (source.projectId !== scope.projectId)
      throw new Error("COG source belongs to another project");
  }
  if (new Set(sources.map((s) => s.sha256)).size !== sources.length)
    throw new Error("Duplicate COG source");
  if (new Set(sources.map((s) => s.vertical.crs)).size !== 1)
    throw new Error("COG sources use different vertical datums; no transformation is performed");
  if (new Set(sources.map((s) => s.release ?? "user-upload")).size !== 1)
    throw new Error("Choose COG sources from one explicitly recorded release");
}
function mergeRanges(records: RangeRecord[]) {
  const sorted = records.sort(
    (a, b) => a.sourceSha256.localeCompare(b.sourceSha256) || a.offset - b.offset,
  );
  const merged: RangeRecord[] = [];
  for (const record of sorted) {
    const last = merged.at(-1);
    if (
      !last ||
      last.sourceSha256 !== record.sourceSha256 ||
      record.offset > last.offset + last.bytes.length
    ) {
      merged.push(record);
      continue;
    }
    const overlap = last.offset + last.bytes.length - record.offset;
    for (let i = 0; i < Math.min(overlap, record.bytes.length); i++)
      if (last.bytes[record.offset - last.offset + i] !== record.bytes[i])
        throw new Error("COG source bytes changed within acquisition");
    if (record.offset + record.bytes.length > last.offset + last.bytes.length) {
      const bytes = new Uint8Array(record.offset + record.bytes.length - last.offset);
      bytes.set(last.bytes);
      bytes.set(record.bytes, record.offset - last.offset);
      last.bytes = bytes;
    }
  }
  return merged;
}
async function extract(
  request: AcquisitionRequest,
  sources: readonly ProjectCogSource[],
  read: (source: ProjectCogSource) => CogRangeReader,
  options: TerrainAcquisitionOptions = {},
) {
  const budget = { decodedBytes: 0 };
  const readers: Awaited<ReturnType<typeof openCog>>[] = [];
  try {
    for (const source of sources)
      readers.push(await openCog(source, read(source), budget, options.signal));
    const profile = await acquireTerrainProfile(
      { id: request.id, linkId: request.linkId, plan: request.plan },
      {
        id: "project-cog-range",
        async fetchPoint(sample) {
          options.signal?.throwIfAborted();
          let chosen: Awaited<ReturnType<(typeof readers)[number]["sample"]>> | undefined,
            index = 0;
          for (let i = 0; i < readers.length; i++) {
            const reader = readers[i]!;
            const b = reader.bounds;
            if (
              sample.position.longitude < b.west ||
              sample.position.longitude > b.east ||
              sample.position.latitude < b.south ||
              sample.position.latitude > b.north
            )
              continue;
            const value = await reader.sample(sample.position.longitude, sample.position.latitude);
            if (value.raster.status === "outside-coverage") continue;
            if (chosen)
              throw new Error(
                "COG sources overlap at a requested sample; choose unambiguous coverage",
              );
            chosen = value;
            index = i;
          }
          if (!chosen)
            chosen = await readers[0]!.sample(sample.position.longitude, sample.position.latitude);
          const source = sources[index]!;
          return {
            elevationMeters: chosen.elevationMeters,
            source: {
              providerId: "project-cog-range",
              datasetName: source.name,
              serviceVersion: "cog-range-v1/geotiff.js-3.0.5/nearest-ifd0",
              endpoint: `urn:sha256:${source.sha256}`,
              retrievedAt: source.retrievedAt,
              rasterId: 0,
              acquisitionDate: null,
              resolutionMeters: null,
              responseSha256: source.sha256,
              raster: chosen.raster,
            },
          };
        },
      },
      { ...options, retries: 0, concurrency: 1, now: () => request.generatedAt },
    );
    return {
      ...profile,
      diagnostics: {
        ...profile.diagnostics,
        warnings: [
          ...profile.diagnostics.warnings,
          `Elevations preserve EPSG:${sources[0]!.vertical.crs} metres; no datum transformation or void filling.`,
          ...sources.map(
            (s) =>
              `${s.name}: ${s.surface === "surface" ? "DSM includes vegetation/buildings; not bare earth" : s.surface === "unknown" ? "surface classification unknown" : "terrain classification declared by uploader"}; datum basis: ${s.vertical.basis}.`,
          ),
          "Nearest IFD0 cells can miss obstructions between samples; this profile is not a survey.",
        ],
      },
    };
  } finally {
    for (const reader of readers) await reader.close();
  }
}
export async function acquireCogTerrain(
  scope: TerrainScope,
  linkId: string,
  plan: TerrainPathPlan,
  sources: readonly ProjectCogSource[],
  options: TerrainAcquisitionOptions = {},
) {
  validateSources(sources, scope);
  const request: AcquisitionRequest = {
    id: `terrain:${crypto.randomUUID()}`,
    linkId,
    plan,
    generatedAt: new Date().toISOString(),
  };
  const ranges: RangeRecord[] = [];
  let total = 0,
    count = 0;
  const profile = await extract(
    request,
    sources,
    (source) => async (offset, length, signal) => {
      count += 1;
      total += length;
      if (count > MAX_REQUESTS || total > MAX_RANGE_BYTES)
        throw new RangeError("COG acquisition exceeds the bounded range budget");
      const bytes = await readCogRange(scope, source, offset, length, signal);
      ranges.push({ sourceSha256: source.sha256, offset, bytes });
      return bytes;
    },
    options,
  );
  const bundle: Bundle = {
    format: "rfstudio.cog-ranges",
    version: 1,
    request,
    sources: [...sources],
    ranges: mergeRanges(ranges).map((r) => ({
      sourceSha256: r.sourceSha256,
      offset: r.offset,
      sha256: sha256Hex(r.bytes),
      base64: encode(r.bytes),
    })),
  };
  const evidenceBytes = new TextEncoder().encode(canonicalJsonStringify(bundle));
  if (evidenceBytes.length > 64 * 1024 * 1024)
    throw new RangeError("COG evidence bundle exceeds 64 MiB");
  const terrain = createTerrainProfilePackage({
    ...profile,
    cogEvidence: {
      kind: "cog-range-v1",
      sha256: sha256Hex(evidenceBytes),
      byteSize: evidenceBytes.length,
      projectId: scope.projectId,
      sources: [...sources],
    },
  });
  return { terrain, evidenceBytes };
}

/** Re-decode captured ranges, without reaching upstream raster storage, before trusting a restored profile. */
export async function replayCogEvidence(
  scope: TerrainScope,
  terrain: TerrainProfilePackage,
  signal?: AbortSignal,
  evidenceBytes?: Uint8Array,
): Promise<void> {
  const evidence = terrain.profile.cogEvidence;
  if (!evidence) return; // Legacy portable packages carry their sampled values, not a range replay claim.
  if (evidence.projectId !== scope.projectId)
    throw new Error("Terrain evidence belongs to another project");
  const bytes =
    evidenceBytes ?? (await readTerrainBlob(scope, evidence.sha256, evidence.byteSize, signal));
  if (bytes.length !== evidence.byteSize || sha256Hex(bytes) !== evidence.sha256)
    throw new Error("COG evidence digest mismatch");
  const bundle = JSON.parse(new TextDecoder().decode(bytes)) as Bundle;
  if (
    bundle.format !== "rfstudio.cog-ranges" ||
    bundle.version !== 1 ||
    !Array.isArray(bundle.ranges) ||
    bundle.ranges.length > MAX_REQUESTS ||
    canonicalJsonStringify(bundle.sources) !== canonicalJsonStringify(evidence.sources)
  )
    throw new Error("Invalid COG range evidence manifest");
  validateSources(bundle.sources, scope);
  const profile = terrain.profile;
  const expectedRequest = {
    id: profile.id,
    linkId: profile.linkId,
    generatedAt: profile.generatedAt,
    plan: {
      start: profile.start,
      end: profile.end,
      pathDistanceMeters: profile.pathDistanceMeters,
      spacingMeters: profile.spacingMeters,
      samples: profile.samples.map(({ index, distanceMeters, position }) => ({
        index,
        distanceMeters,
        position,
      })),
    },
  };
  if (canonicalJsonStringify(bundle.request) !== canonicalJsonStringify(expectedRequest))
    throw new Error("COG evidence path does not match the recorded profile");
  let total = 0;
  const ranges = bundle.ranges.map((range) => {
    if (!Number.isSafeInteger(range.offset) || range.offset < 0 || typeof range.base64 !== "string")
      throw new Error("Invalid evidence byte interval");
    const data = decode(range.base64);
    total += data.length;
    const source = bundle.sources.find((s) => s.sha256 === range.sourceSha256);
    if (
      total > MAX_RANGE_BYTES ||
      !source ||
      data.length === 0 ||
      range.offset + data.length > source.byteSize ||
      sha256Hex(data) !== range.sha256
    )
      throw new Error("Invalid evidence range digest or size");
    return { sourceSha256: range.sourceSha256, offset: range.offset, bytes: data };
  });
  const merged = mergeRanges(ranges);
  const replayed = await extract(
    bundle.request,
    bundle.sources,
    (source) => async (offset, length) => {
      signal?.throwIfAborted();
      const found = merged.find(
        (r) =>
          r.sourceSha256 === source.sha256 &&
          r.offset <= offset &&
          r.offset + r.bytes.length >= offset + length,
      );
      if (!found) throw new Error("COG evidence is missing required source bytes");
      return found.bytes.slice(offset - found.offset, offset - found.offset + length);
    },
    signal ? { signal } : {},
  );
  const expected = createTerrainProfilePackage({ ...replayed, cogEvidence: evidence });
  if (expected.integrity.payloadSha256 !== terrain.integrity.payloadSha256)
    throw new Error("COG byte replay disagrees with the recorded terrain profile");
}
