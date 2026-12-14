import { paths } from "@ayrical-rf/cloud-api";
import { sha256Hex } from "@ayrical-rf/import-core";
import {
  parseTerrainProfilePackage,
  serializeTerrainProfilePackage,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";

/** Durable storage for COG range evidence bundles, addressed by SHA-256. */
export interface TerrainEvidenceStore {
  read(sha256: string, byteSize: number, signal?: AbortSignal): Promise<Uint8Array>;
  put(bytes: Uint8Array, signal?: AbortSignal): Promise<{ sha256: string; byteSize: number }>;
}

export interface TerrainScope {
  readonly projectId: string;
  readonly userId: string;
  /** Replaces the server project blob store; a workspace without a server always supplies one. */
  readonly evidence?: TerrainEvidenceStore;
}
export const MAX_COG_BYTES = 100 * 1024 * 1024;
const cache = new Map<string, TerrainProfilePackage>();
function scopedKey(scope: TerrainScope, key: string) {
  return `${scope.userId}:${scope.projectId}:${key}`;
}
function headers(scope: TerrainScope) {
  return { "X-RFStudio-Expected-User": scope.userId };
}

async function boundedBody(response: Response, limit: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > limit) {
    await response.body?.cancel();
    throw new RangeError("Terrain response exceeds byte limit");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Terrain response is empty");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) throw new RangeError("Terrain response exceeds byte limit");
      chunks.push(chunk.value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}
async function requireOk(response: Response) {
  if (!response.ok)
    throw new Error(
      `Terrain storage refused the request (${response.status}); no evidence was committed.`,
    );
}
export async function readTerrainBlob(
  scope: TerrainScope,
  sha256: string,
  byteSize: number,
  signal?: AbortSignal,
) {
  if (
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(byteSize) ||
    byteSize < 1 ||
    byteSize > MAX_COG_BYTES
  )
    throw new RangeError("Invalid terrain blob identity");
  if (scope.evidence) {
    const bytes = await scope.evidence.read(sha256, byteSize, signal);
    if (bytes.length !== byteSize || sha256Hex(bytes) !== sha256)
      throw new Error("Terrain blob digest does not match its recorded identity");
    return bytes;
  }
  const response = await fetch(paths.projectBlob(scope.projectId, sha256), {
    credentials: "same-origin",
    headers: headers(scope),
    redirect: "error",
    signal: signal ?? null,
    cache: "no-store",
  });
  await requireOk(response);
  const bytes = await boundedBody(response, byteSize);
  if (bytes.length !== byteSize || sha256Hex(bytes) !== sha256)
    throw new Error("Terrain blob digest does not match its recorded identity");
  return bytes;
}
export async function putTerrainBlob(scope: TerrainScope, bytes: Uint8Array, signal?: AbortSignal) {
  if (bytes.length < 1 || bytes.length > MAX_COG_BYTES)
    throw new RangeError("Terrain blob exceeds 100 MiB");
  if (scope.evidence) return scope.evidence.put(bytes, signal);
  const sha256 = sha256Hex(bytes);
  const response = await fetch(paths.projectBlob(scope.projectId, sha256), {
    method: "PUT",
    credentials: "same-origin",
    headers: { ...headers(scope), "content-type": "application/octet-stream" },
    body: bytes.slice().buffer,
    redirect: "error",
    signal: signal ?? null,
  });
  await requireOk(response);
  // A successful PUT alone is not evidence durability: verify exact bytes read from storage.
  await readTerrainBlob(scope, sha256, bytes.length, signal);
  return { sha256, byteSize: bytes.length };
}
export async function readCogRange(
  scope: TerrainScope,
  source: { sha256: string; byteSize: number },
  offset: number,
  length: number,
  signal?: AbortSignal,
) {
  if (
    ![offset, length].every(Number.isSafeInteger) ||
    offset < 0 ||
    length < 1 ||
    length > 8 * 1024 * 1024 ||
    offset + length > source.byteSize
  )
    throw new RangeError("COG range exceeds bounds");
  if (scope.evidence)
    throw new Error(
      "COG sources are read from an Ayrical RF Studio server; this workspace has none",
    );
  const end = offset + length - 1;
  const response = await fetch(paths.projectBlob(scope.projectId, source.sha256), {
    credentials: "same-origin",
    headers: {
      ...headers(scope),
      Range: `bytes=${offset}-${end}`,
      "If-Match": `"${source.sha256}"`,
    },
    redirect: "error",
    signal: signal ?? null,
    cache: "no-store",
  });
  if (
    response.status !== 206 ||
    response.headers.get("etag") !== `"${source.sha256}"` ||
    response.headers.get("content-range") !== `bytes ${offset}-${end}/${source.byteSize}` ||
    Number(response.headers.get("content-length")) !== length ||
    (response.headers.get("content-encoding") &&
      response.headers.get("content-encoding") !== "identity")
  ) {
    await response.body?.cancel();
    throw new Error("COG source changed or did not return the exact requested byte range");
  }
  const bytes = await boundedBody(response, length);
  if (bytes.length !== length) throw new Error("COG range is truncated");
  return bytes;
}

/** Memory cache is scoped to account + cloud project; durable designs remain authoritative. */
export async function loadTerrainProfile(scope: TerrainScope, key: string) {
  return cache.get(scopedKey(scope, key));
}
export async function persistTerrainProfile(
  scope: TerrainScope,
  key: string,
  value: TerrainProfilePackage,
  evidenceBytes?: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  const verified = parseTerrainProfilePackage(serializeTerrainProfilePackage(value));
  const evidence = verified.profile.cogEvidence;
  if (evidence) {
    if (evidence.projectId !== scope.projectId)
      throw new Error("Terrain evidence belongs to another cloud project");
    if (evidenceBytes) {
      if (
        sha256Hex(evidenceBytes) !== evidence.sha256 ||
        evidenceBytes.length !== evidence.byteSize
      )
        throw new Error("Terrain evidence digest mismatch");
      await putTerrainBlob(scope, evidenceBytes, signal);
    } else await readTerrainBlob(scope, evidence.sha256, evidence.byteSize, signal);
  }
  if (cache.size >= 16) cache.delete(cache.keys().next().value as string);
  cache.set(scopedKey(scope, key), verified);
}
