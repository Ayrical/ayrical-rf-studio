export const MANIFEST_FORMAT = "rfstudio.package-manifest" as const;
export const MANIFEST_FORMAT_VERSION = 1 as const;
export const MANIFEST_MAX_BYTES = 5 * 1024 * 1024;
export const MANIFEST_MAX_ENTRIES = 4096;
export const EMBEDDED_ENTRY_MAX_BYTES = 256 * 1024;
export const EMBEDDED_TOTAL_MAX_BYTES = 4 * 1024 * 1024;
export const BUNDLE_MAX_ENTRIES = MANIFEST_MAX_ENTRIES + 1;
export const BUNDLE_MAX_COMPRESSED_BYTES = 128 * 1024 * 1024;
export const BUNDLE_MAX_EXPANDED_BYTES = 512 * 1024 * 1024;
export const BUNDLE_MANIFEST_PATH = "manifest.json";
export const BUNDLE_BLOB_PREFIX = "blobs/sha256/";
/** 1980-01-01T00:00:00Z — the calendar value every bundle member's ZIP timestamp carries. */
export const BUNDLE_FIXED_MTIME = 315_532_800_000;

export type PackageEntryRole = "required" | "optional";
export type PackageEntryKind =
  | "terrain-profile"
  | "report"
  | "dataset"
  | "attachment"
  | "reference";

export interface EmbeddedStorage {
  readonly mode: "embedded";
  readonly encoding: "base64";
  readonly content: string;
}

export interface BundledStorage {
  readonly mode: "bundled";
}

export interface ExternalStorage {
  readonly mode: "external";
  readonly uri: string;
}

export type PackageEntryStorage = EmbeddedStorage | BundledStorage | ExternalStorage;
export type PackageManifestEntryStorage = PackageEntryStorage;

export interface PackageProvenance {
  readonly source: string;
  readonly retrievedAt?: string;
  readonly actorId?: string;
  readonly actorType?: "human" | "agent" | "system";
}

export interface SourceProject {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly namedRevisionId?: string;
  readonly scenarioId?: string;
}

export interface PackageGenerator {
  readonly id: string;
  readonly version: string;
}

export type PackageManifestProvenance = PackageProvenance;
export type PackageManifestSourceProject = SourceProject;
export type PackageManifestGenerator = PackageGenerator;

export interface PackageManifestEntry {
  readonly path: string;
  readonly mediaType: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly role: PackageEntryRole;
  readonly kind: PackageEntryKind;
  readonly storage: PackageEntryStorage;
  readonly provenance: PackageProvenance;
  readonly sourceProject?: SourceProject;
  readonly generator?: PackageGenerator;
}

export interface PackageManifest {
  readonly format: typeof MANIFEST_FORMAT;
  readonly formatVersion: typeof MANIFEST_FORMAT_VERSION;
  readonly createdAt: string;
  readonly sourceProject?: SourceProject;
  readonly entries: readonly PackageManifestEntry[];
  readonly integrity: { readonly manifestSha256: string };
}

export interface CreatePackageManifestInput {
  readonly createdAt: string;
  readonly sourceProject?: SourceProject;
  readonly entries: readonly PackageManifestEntry[];
}

export type PackageManifestInput = CreatePackageManifestInput;

export type PackageEntryResolution =
  | { readonly status: "ok"; readonly bytes: Uint8Array }
  | { readonly status: "missing"; readonly reason: string }
  | {
      readonly status: "corrupt";
      readonly reason: string;
      readonly expectedSha256: string;
      readonly actualSha256?: string;
    }
  | { readonly status: "offline"; readonly uri: string };
export type PackageManifestEntryResolution = PackageEntryResolution;
