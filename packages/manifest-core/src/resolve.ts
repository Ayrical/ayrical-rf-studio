import { sha256Hex } from "@ayrical-rf/import-core";
import type { PackageEntryResolution, PackageManifestEntry } from "./types.js";

function verify(entry: PackageManifestEntry, bytes: Uint8Array): PackageEntryResolution {
  const actualSha256 = `sha256:${sha256Hex(bytes)}`;
  if (bytes.byteLength !== entry.sizeBytes)
    return {
      status: "corrupt",
      reason: `size mismatch for ${entry.path}: expected ${entry.sizeBytes} bytes, received ${bytes.byteLength}`,
      expectedSha256: entry.sha256,
      actualSha256,
    };
  if (actualSha256 !== entry.sha256)
    return {
      status: "corrupt",
      reason: `digest mismatch for ${entry.path}: expected ${entry.sha256}, received ${actualSha256}`,
      expectedSha256: entry.sha256,
      actualSha256,
    };
  return { status: "ok", bytes };
}

export function resolvePackageEntry(
  entry: PackageManifestEntry,
  blobs?: ReadonlyMap<string, Uint8Array>,
): PackageEntryResolution {
  if (entry.storage.mode === "external") return { status: "offline", uri: entry.storage.uri };
  if (entry.storage.mode === "embedded") {
    try {
      const bytes = Uint8Array.from(atob(entry.storage.content), (character) =>
        character.charCodeAt(0),
      );
      return verify(entry, bytes);
    } catch {
      return {
        status: "corrupt",
        reason: `embedded content for ${entry.path} is not valid base64`,
        expectedSha256: entry.sha256,
      };
    }
  }
  const bytes = blobs?.get(entry.sha256);
  if (bytes === undefined)
    return {
      status: "missing",
      reason: `bundled blob is missing for ${entry.path}: ${entry.sha256}`,
    };
  return verify(entry, bytes);
}
