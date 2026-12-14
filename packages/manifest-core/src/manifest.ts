import {
  canonicalJsonStringify,
  normalizedArchivePath,
  safeArchivePath,
  sha256Hex,
  sha256Text,
} from "@ayrical-rf/import-core";
import {
  type CreatePackageManifestInput,
  EMBEDDED_ENTRY_MAX_BYTES,
  EMBEDDED_TOTAL_MAX_BYTES,
  MANIFEST_FORMAT,
  MANIFEST_FORMAT_VERSION,
  MANIFEST_MAX_BYTES,
  MANIFEST_MAX_ENTRIES,
  type PackageGenerator,
  type PackageManifest,
  type PackageManifestEntry,
  type PackageProvenance,
  type SourceProject,
} from "./types.js";

const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const MEDIA_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u;
const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const ENTRY_KINDS = new Set(["terrain-profile", "report", "dataset", "attachment", "reference"]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${label}.${key} is not a recognized field`);
  }
}

function nonEmpty(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${label} must be non-empty`);
}

function timestamp(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !UTC_TIMESTAMP_PATTERN.test(value))
    throw new Error(`${label} must be a valid ISO-8601 UTC timestamp`);
  const [date = "", time = ""] = value.split("T");
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const [hour = 0, minute = 0, secondToken = ""] = time.slice(0, -1).split(":");
  const second = Number(secondToken.split(".")[0]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > (days[month - 1] as number) ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    second > 59
  )
    throw new Error(`${label} must be a valid ISO-8601 UTC timestamp`);
}

function sourceProject(value: unknown, label: string): SourceProject {
  const item = record(value, label);
  exactKeys(item, ["projectId", "projectRevision", "namedRevisionId", "scenarioId"], label);
  nonEmpty(item.projectId, `${label}.projectId`);
  if (!Number.isInteger(item.projectRevision) || (item.projectRevision as number) < 0)
    throw new Error(`${label}.projectRevision must be a non-negative integer`);
  if (item.namedRevisionId !== undefined)
    nonEmpty(item.namedRevisionId, `${label}.namedRevisionId`);
  if (item.scenarioId !== undefined) nonEmpty(item.scenarioId, `${label}.scenarioId`);
  return item as unknown as SourceProject;
}

function provenance(value: unknown, label: string): PackageProvenance {
  const item = record(value, label);
  exactKeys(item, ["source", "retrievedAt", "actorId", "actorType"], label);
  nonEmpty(item.source, `${label}.source`);
  if (item.retrievedAt !== undefined) timestamp(item.retrievedAt, `${label}.retrievedAt`);
  if (item.actorId !== undefined) nonEmpty(item.actorId, `${label}.actorId`);
  if (
    item.actorType !== undefined &&
    !["human", "agent", "system"].includes(item.actorType as string)
  )
    throw new Error(`${label}.actorType is invalid`);
  return item as unknown as PackageProvenance;
}

function generator(value: unknown, label: string): PackageGenerator {
  const item = record(value, label);
  exactKeys(item, ["id", "version"], label);
  nonEmpty(item.id, `${label}.id`);
  nonEmpty(item.version, `${label}.version`);
  return item as unknown as PackageGenerator;
}

function decodedBase64(content: string, label: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(content), (character) => character.charCodeAt(0));
  } catch {
    throw new Error(`${label} is not valid canonical base64`);
  }
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  const encoded = btoa(binary);
  if (encoded !== content) throw new Error(`${label} is not canonical base64`);
  return bytes;
}

function validateEntry(
  value: unknown,
  index: number,
  manifestSourceProject: SourceProject | undefined,
): { entry: PackageManifestEntry; embeddedBytes: number } {
  const label = `entries[${index}]`;
  const item = record(value, label);
  exactKeys(
    item,
    [
      "path",
      "mediaType",
      "sha256",
      "sizeBytes",
      "role",
      "kind",
      "storage",
      "provenance",
      "sourceProject",
      "generator",
    ],
    label,
  );
  if (typeof item.path !== "string" || !safeArchivePath(item.path))
    throw new Error(`${label}.path is unsafe: ${String(item.path)}`);
  if (item.path.normalize("NFC") !== item.path)
    throw new Error(`${label}.path must be NFC-normalized`);
  if (typeof item.mediaType !== "string" || !MEDIA_TYPE_PATTERN.test(item.mediaType))
    throw new Error(`${label}.mediaType must be a lowercase type/subtype`);
  if (typeof item.sha256 !== "string" || !SHA256_PATTERN.test(item.sha256))
    throw new Error(`${label}.sha256 must be a prefixed lowercase SHA-256 digest`);
  if (!Number.isInteger(item.sizeBytes) || (item.sizeBytes as number) < 0)
    throw new Error(`${label}.sizeBytes must be a non-negative integer`);
  if (item.role !== "required" && item.role !== "optional")
    throw new Error(`${label}.role is invalid`);
  if (typeof item.kind !== "string" || !ENTRY_KINDS.has(item.kind))
    throw new Error(`${label}.kind is invalid`);
  const storage = record(item.storage, `${label}.storage`);
  let embeddedBytes = 0;
  if (storage.mode === "embedded") {
    exactKeys(storage, ["mode", "encoding", "content"], `${label}.storage`);
    if (storage.encoding !== "base64" || typeof storage.content !== "string")
      throw new Error(`${label}.storage must use canonical base64`);
    const bytes = decodedBase64(storage.content, `${label}.storage.content`);
    embeddedBytes = bytes.byteLength;
    if (embeddedBytes > EMBEDDED_ENTRY_MAX_BYTES)
      throw new Error(`${label} exceeds the ${EMBEDDED_ENTRY_MAX_BYTES}-byte embedded limit`);
    if (embeddedBytes !== item.sizeBytes)
      throw new Error(`${label} embedded content size does not match sizeBytes`);
    if (`sha256:${sha256Hex(bytes)}` !== item.sha256)
      throw new Error(`${label} embedded content digest does not match sha256`);
  } else if (storage.mode === "bundled") {
    exactKeys(storage, ["mode"], `${label}.storage`);
  } else if (storage.mode === "external") {
    exactKeys(storage, ["mode", "uri"], `${label}.storage`);
    nonEmpty(storage.uri, `${label}.storage.uri`);
  } else {
    throw new Error(`${label}.storage.mode is invalid`);
  }
  provenance(item.provenance, `${label}.provenance`);
  const ownSource =
    item.sourceProject === undefined
      ? undefined
      : sourceProject(item.sourceProject, `${label}.sourceProject`);
  if (item.generator !== undefined) generator(item.generator, `${label}.generator`);
  if (item.kind === "report") {
    if (item.generator === undefined) throw new Error(`${label} report requires generator`);
    if (ownSource === undefined && manifestSourceProject === undefined)
      throw new Error(`${label} report requires an effective sourceProject`);
  }
  return { entry: item as unknown as PackageManifestEntry, embeddedBytes };
}

function validateManifest(value: unknown, requireSorted: boolean): PackageManifest {
  const root = record(value, "manifest");
  exactKeys(
    root,
    ["format", "formatVersion", "createdAt", "sourceProject", "entries", "integrity"],
    "manifest",
  );
  if (root.format !== MANIFEST_FORMAT)
    throw new Error(`Unsupported manifest format: ${String(root.format)}`);
  if (root.formatVersion !== MANIFEST_FORMAT_VERSION)
    throw new Error(`Unsupported manifest formatVersion: ${String(root.formatVersion)}`);
  timestamp(root.createdAt, "manifest.createdAt");
  const project =
    root.sourceProject === undefined
      ? undefined
      : sourceProject(root.sourceProject, "manifest.sourceProject");
  if (!Array.isArray(root.entries)) throw new Error("manifest.entries must be an array");
  if (root.entries.length > MANIFEST_MAX_ENTRIES)
    throw new Error(`manifest.entries exceeds the ${MANIFEST_MAX_ENTRIES}-entry limit`);
  let embeddedTotal = 0;
  let previous: string | undefined;
  const normalized = new Map<string, string>();
  for (const [index, valueEntry] of root.entries.entries()) {
    const validated = validateEntry(valueEntry, index, project);
    embeddedTotal += validated.embeddedBytes;
    if (embeddedTotal > EMBEDDED_TOTAL_MAX_BYTES)
      throw new Error(`manifest exceeds the ${EMBEDDED_TOTAL_MAX_BYTES}-byte embedded total limit`);
    if (
      requireSorted &&
      previous !== undefined &&
      comparePaths(previous, validated.entry.path) >= 0
    )
      throw new Error(`manifest entries are not strictly sorted at ${validated.entry.path}`);
    previous = validated.entry.path;
    const key = normalizedArchivePath(validated.entry.path);
    const existing = normalized.get(key);
    if (existing !== undefined)
      throw new Error(
        `manifest entry paths collide after NFC and case folding: ${existing}, ${validated.entry.path}`,
      );
    normalized.set(key, validated.entry.path);
  }
  const integrity = record(root.integrity, "manifest.integrity");
  exactKeys(integrity, ["manifestSha256"], "manifest.integrity");
  if (
    typeof integrity.manifestSha256 !== "string" ||
    !SHA256_PATTERN.test(integrity.manifestSha256)
  )
    throw new Error("manifest.integrity.manifestSha256 is invalid");
  const { integrity: _integrity, ...preimage } = root;
  const expected = `sha256:${sha256Text(canonicalJsonStringify(preimage))}`;
  if (integrity.manifestSha256 !== expected)
    throw new Error(
      `manifest integrity verification failed: expected ${expected}, received ${integrity.manifestSha256}`,
    );
  return root as unknown as PackageManifest;
}

function scanUnsafeKeys(value: unknown, path = "manifest"): void {
  const pending: { value: unknown; path: string }[] = [{ value, path }];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || typeof current.value !== "object" || current.value === null)
      continue;
    for (const [key, child] of Object.entries(current.value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        throw new Error(`${current.path}.${key}: unsafe object key`);
      pending.push({ value: child, path: `${current.path}.${key}` });
    }
  }
}

export function createPackageManifest(input: CreatePackageManifestInput): PackageManifest {
  const entries = [...input.entries].sort((left, right) => comparePaths(left.path, right.path));
  const preimage = {
    format: MANIFEST_FORMAT,
    formatVersion: MANIFEST_FORMAT_VERSION,
    createdAt: input.createdAt,
    ...(input.sourceProject === undefined ? {} : { sourceProject: input.sourceProject }),
    entries,
  };
  const manifest = {
    ...preimage,
    integrity: { manifestSha256: `sha256:${sha256Text(canonicalJsonStringify(preimage))}` },
  };
  return validateManifest(manifest, true);
}

function comparePaths(left: string, right: string): number {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const length = Math.min(leftBytes.byteLength, rightBytes.byteLength);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftBytes[index] as number) - (rightBytes[index] as number);
    if (difference !== 0) return difference;
  }
  return leftBytes.byteLength - rightBytes.byteLength;
}

export function serializePackageManifest(manifest: PackageManifest): string {
  validateManifest(manifest, true);
  const text = `${canonicalJsonStringify(manifest)}\n`;
  if (new TextEncoder().encode(text).byteLength > MANIFEST_MAX_BYTES)
    throw new Error(`manifest exceeds the ${MANIFEST_MAX_BYTES}-byte limit`);
  return text;
}

export function parsePackageManifest(text: string): PackageManifest {
  if (new TextEncoder().encode(text).byteLength > MANIFEST_MAX_BYTES)
    throw new Error(`manifest exceeds the ${MANIFEST_MAX_BYTES}-byte limit`);
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error("manifest is not valid JSON", { cause: error });
  }
  scanUnsafeKeys(value);
  return validateManifest(value, true);
}
