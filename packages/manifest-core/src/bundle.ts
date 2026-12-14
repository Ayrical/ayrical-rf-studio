import {
  centralDirectory,
  normalizedArchivePath,
  safeArchivePath,
  sha256Hex,
} from "@ayrical-rf/import-core";
import { unzipSync, type Zippable, zipSync } from "fflate";
import { parsePackageManifest, serializePackageManifest } from "./manifest.js";
import {
  BUNDLE_BLOB_PREFIX,
  BUNDLE_FIXED_MTIME,
  BUNDLE_MANIFEST_PATH,
  BUNDLE_MAX_COMPRESSED_BYTES,
  BUNDLE_MAX_ENTRIES,
  BUNDLE_MAX_EXPANDED_BYTES,
  MANIFEST_MAX_BYTES,
  type PackageManifest,
} from "./types.js";

const BLOB_PATH_PATTERN = /^blobs\/sha256\/([a-f0-9]{64})$/u;
const ZIP_LEVEL = 6 as const;

// A ZIP DOS timestamp is a bare calendar value with no timezone, and fflate
// derives it from the *local* fields of `new Date(mtime)`. Handing it the fixed
// UTC instant therefore writes a different timestamp in every timezone — and
// west of UTC, 1980-01-01Z reads back as 1979 and fails fflate's DOS 1980-2099
// range check outright. Rebuild the same calendar fields as a local instant so
// every writer emits the timestamp bytes a UTC machine emits. Computed per call
// rather than at module load because caching a timezone-derived value is the
// same class of bug.
function fixedZipMtime(): number {
  const fixed = new Date(BUNDLE_FIXED_MTIME);
  return new Date(
    fixed.getUTCFullYear(),
    fixed.getUTCMonth(),
    fixed.getUTCDate(),
    fixed.getUTCHours(),
    fixed.getUTCMinutes(),
    fixed.getUTCSeconds(),
  ).getTime();
}

function declaredBundledDigests(manifest: PackageManifest): Set<string> {
  return new Set(
    manifest.entries
      .filter((entry) => entry.storage.mode === "bundled")
      .map((entry) => entry.sha256),
  );
}

export function writePackageBundle(
  manifest: PackageManifest,
  blobs: ReadonlyMap<string, Uint8Array>,
): Uint8Array {
  const manifestBytes = new TextEncoder().encode(serializePackageManifest(manifest));
  const declared = declaredBundledDigests(manifest);
  // Required bundled entries must be provided; optional ones may be omitted and
  // resolve as "missing". Every provided blob must be declared and hash-true.
  for (const entry of manifest.entries) {
    if (entry.storage.mode !== "bundled" || entry.role !== "required") continue;
    if (!blobs.has(entry.sha256))
      throw new Error(
        `package bundle is missing the required blob ${entry.sha256} for ${entry.path}`,
      );
  }
  for (const [digest, bytes] of blobs) {
    if (!declared.has(digest)) throw new Error(`package bundle blob ${digest} is not declared`);
    const actual = `sha256:${sha256Hex(bytes)}`;
    if (actual !== digest) throw new Error(`package bundle blob ${digest} has digest ${actual}`);
  }
  // A wrong declared size with a correct digest would write cleanly and then
  // resolve as corrupt; fail at authoring time instead.
  for (const entry of manifest.entries) {
    if (entry.storage.mode !== "bundled") continue;
    const bytes = blobs.get(entry.sha256);
    if (bytes !== undefined && bytes.byteLength !== entry.sizeBytes)
      throw new Error(
        `package bundle entry ${entry.path} declares ${entry.sizeBytes} bytes but its blob has ${bytes.byteLength}`,
      );
  }
  const included = [...declared].filter((digest) => blobs.has(digest)).sort();
  if (included.length + 1 > BUNDLE_MAX_ENTRIES)
    throw new Error(`package bundle exceeds the ${BUNDLE_MAX_ENTRIES}-entry limit`);
  const mtime = fixedZipMtime();
  let expandedBytes = manifestBytes.byteLength;
  const archive: Zippable = {
    [BUNDLE_MANIFEST_PATH]: [manifestBytes, { level: ZIP_LEVEL, mtime }],
  };
  for (const digest of included) {
    const bytes = blobs.get(digest) as Uint8Array;
    expandedBytes += bytes.byteLength;
    if (expandedBytes > BUNDLE_MAX_EXPANDED_BYTES)
      throw new Error(
        `package bundle exceeds the ${BUNDLE_MAX_EXPANDED_BYTES}-byte expanded limit`,
      );
    archive[`${BUNDLE_BLOB_PREFIX}${digest.slice("sha256:".length)}`] = [
      bytes,
      { level: ZIP_LEVEL, mtime },
    ];
  }
  const bundle = zipSync(archive, { level: ZIP_LEVEL, mtime });
  if (bundle.byteLength > BUNDLE_MAX_COMPRESSED_BYTES)
    throw new Error(
      `package bundle exceeds the ${BUNDLE_MAX_COMPRESSED_BYTES}-byte compressed limit`,
    );
  return bundle;
}

export function readPackageBundle(bytes: Uint8Array): {
  readonly manifest: PackageManifest;
  readonly blobs: ReadonlyMap<string, Uint8Array>;
} {
  if (bytes.byteLength > BUNDLE_MAX_COMPRESSED_BYTES)
    throw new Error(
      `package bundle exceeds the ${BUNDLE_MAX_COMPRESSED_BYTES}-byte compressed limit`,
    );
  const entries = centralDirectory(bytes, "package bundle");
  if (entries.length > BUNDLE_MAX_ENTRIES)
    throw new Error(
      `package bundle contains ${entries.length} entries; the limit is ${BUNDLE_MAX_ENTRIES}`,
    );
  const paths = new Map<string, string>();
  let expandedBytes = 0;
  for (const entry of entries) {
    if (!safeArchivePath(entry.path))
      throw new Error(`package bundle member path is unsafe: ${entry.path}`);
    const normalized = normalizedArchivePath(entry.path);
    const existing = paths.get(normalized);
    if (existing !== undefined)
      throw new Error(
        `package bundle member paths collide after NFC and case folding: ${existing}, ${entry.path}`,
      );
    paths.set(normalized, entry.path);
    if (entry.encrypted) throw new Error(`package bundle member is encrypted: ${entry.path}`);
    const fileType = entry.unixMode & 0o170000;
    if (fileType !== 0 && fileType !== 0o100000)
      throw new Error(`package bundle member is not a regular file: ${entry.path}`);
    expandedBytes += entry.uncompressedBytes;
    if (expandedBytes > BUNDLE_MAX_EXPANDED_BYTES)
      throw new Error(
        `package bundle exceeds the ${BUNDLE_MAX_EXPANDED_BYTES}-byte expanded limit at ${entry.path}`,
      );
    if (entry.path !== BUNDLE_MANIFEST_PATH && !BLOB_PATH_PATTERN.test(entry.path))
      throw new Error(`package bundle contains an undeclared member: ${entry.path}`);
  }
  const manifestDirectoryEntry = entries.find((entry) => entry.path === BUNDLE_MANIFEST_PATH);
  if (manifestDirectoryEntry === undefined)
    throw new Error(`package bundle is missing ${BUNDLE_MANIFEST_PATH}`);
  if (manifestDirectoryEntry.uncompressedBytes > MANIFEST_MAX_BYTES)
    throw new Error(
      `package bundle member ${BUNDLE_MANIFEST_PATH} exceeds the manifest byte limit`,
    );
  let manifestExpanded: Record<string, Uint8Array>;
  try {
    manifestExpanded = unzipSync(bytes, {
      filter: (file) => file.name === BUNDLE_MANIFEST_PATH,
    });
  } catch (error) {
    throw new Error(`package bundle could not extract ${BUNDLE_MANIFEST_PATH}`, { cause: error });
  }
  const manifestBytes = manifestExpanded[BUNDLE_MANIFEST_PATH];
  if (manifestBytes === undefined)
    throw new Error(`package bundle is missing ${BUNDLE_MANIFEST_PATH}`);
  if (manifestBytes.byteLength !== manifestDirectoryEntry.uncompressedBytes)
    throw new Error(
      `package bundle member ${BUNDLE_MANIFEST_PATH} size differs from its central-directory declaration`,
    );
  let manifestText: string;
  try {
    manifestText = new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes);
  } catch (error) {
    throw new Error(`package bundle member ${BUNDLE_MANIFEST_PATH} is not valid UTF-8`, {
      cause: error,
    });
  }
  const manifest = parsePackageManifest(manifestText);
  const declared = declaredBundledDigests(manifest);
  for (const entry of entries) {
    if (entry.path === BUNDLE_MANIFEST_PATH) continue;
    const match = BLOB_PATH_PATTERN.exec(entry.path);
    const digest = `sha256:${match?.[1] ?? ""}`;
    if (!declared.has(digest))
      throw new Error(`package bundle contains undeclared blob member: ${entry.path}`);
  }
  let allExpanded: Record<string, Uint8Array>;
  try {
    allExpanded = unzipSync(bytes);
  } catch (error) {
    throw new Error("package bundle extraction failed", { cause: error });
  }
  const blobs = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const match = BLOB_PATH_PATTERN.exec(entry.path);
    if (match === null) continue;
    const extracted = allExpanded[entry.path];
    if (extracted === undefined)
      throw new Error(`package bundle blob member could not be extracted: ${entry.path}`);
    if (extracted.byteLength !== entry.uncompressedBytes)
      throw new Error(
        `package bundle blob member size differs from its central-directory declaration: ${entry.path}`,
      );
    const digest = `sha256:${match[1]}`;
    const actual = `sha256:${sha256Hex(extracted)}`;
    if (actual !== digest)
      throw new Error(
        `package bundle blob member digest/path mismatch: ${entry.path} hashes to ${actual}`,
      );
    blobs.set(digest, extracted);
  }
  // Fail closed only for required entries: a bundle may legitimately ship
  // without optional blobs, and resolution reports those as "missing".
  for (const entry of manifest.entries) {
    if (entry.storage.mode !== "bundled" || entry.role !== "required") continue;
    if (!blobs.has(entry.sha256))
      throw new Error(
        `package bundle is missing the required blob member ${BUNDLE_BLOB_PREFIX}${entry.sha256.slice(7)} for ${entry.path}`,
      );
  }
  return { manifest, blobs };
}
