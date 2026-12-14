import { canonicalJsonStringify, sha256Hex, sha256Text } from "@ayrical-rf/import-core";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  BUNDLE_BLOB_PREFIX,
  createPackageManifest,
  EMBEDDED_ENTRY_MAX_BYTES,
  type PackageManifestEntry,
  parsePackageManifest,
  readPackageBundle,
  resolvePackageEntry,
  serializePackageManifest,
  writePackageBundle,
} from "../src/index.js";

const bytes = new TextEncoder().encode("evidence");
const digest = `sha256:${sha256Hex(bytes)}`;

function entry(overrides: Partial<PackageManifestEntry> = {}): PackageManifestEntry {
  return {
    path: "terrain/evidence.bin",
    mediaType: "application/octet-stream",
    sha256: digest,
    sizeBytes: bytes.byteLength,
    role: "required",
    kind: "terrain-profile",
    storage: { mode: "bundled" },
    provenance: { source: "test:evidence" },
    ...overrides,
  };
}

function manifest(entries: readonly PackageManifestEntry[] = [entry()]) {
  return createPackageManifest({ createdAt: "2026-08-10T00:00:00.000Z", entries });
}

// Decode the DOS date/time dword of every central-directory record. This is the
// one field in a bundle whose bytes can drift with the writer's environment, so
// tests read it directly rather than trusting a same-process byte comparison.
function memberTimestamps(archive: Uint8Array): Record<string, string> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let eocd = -1;
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("test zip has no EOCD");
  let offset = view.getUint32(eocd + 16, true);
  const count = view.getUint16(eocd + 10, true);
  const decoder = new TextDecoder();
  const timestamps: Record<string, string> = {};
  for (let index = 0; index < count; index += 1) {
    const dos = view.getUint32(offset + 12, true);
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    timestamps[decoder.decode(archive.subarray(offset + 46, offset + 46 + nameLength))] =
      `${pad(1980 + (dos >>> 25), 4)}-${pad((dos >>> 21) & 0b1111)}-${pad((dos >>> 16) & 0b11111)}T${pad((dos >>> 11) & 0b11111)}:${pad((dos >>> 5) & 0b111111)}:${pad((dos & 0b11111) * 2)}`;
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return timestamps;
}

describe("package manifests", () => {
  it("sorts logical input so manifests and bundles are byte-identical and round-trip exactly", () => {
    const second = entry({ path: "attachments/evidence.bin" });
    const left = manifest([entry(), second]);
    const right = manifest([second, entry()]);
    expect(serializePackageManifest(left)).toBe(serializePackageManifest(right));
    const blobs = new Map([[digest, bytes]]);
    const firstBundle = writePackageBundle(left, blobs);
    expect(firstBundle).toEqual(writePackageBundle(right, blobs));
    const reopened = readPackageBundle(firstBundle);
    expect(writePackageBundle(reopened.manifest, reopened.blobs)).toEqual(firstBundle);
  });

  it("excludes the seal from its own preimage and rejects field tampering explicitly", () => {
    const value = manifest();
    const { integrity: _integrity, ...preimage } = value;
    expect(value.integrity.manifestSha256).toBe(
      `sha256:${sha256Text(canonicalJsonStringify(preimage))}`,
    );
    const tampered = JSON.parse(serializePackageManifest(value)) as Record<string, unknown>;
    tampered.createdAt = "2026-08-11T00:00:00.000Z";
    expect(() => parsePackageManifest(JSON.stringify(tampered))).toThrow(
      /integrity verification failed/iu,
    );
  });

  it("binds every report to its generator and exact source revision", () => {
    const report = entry({ kind: "report" });
    expect(() => manifest([report])).toThrow(/generator/iu);
    const generated = entry({
      kind: "report",
      generator: { id: "rfstudio-report-core", version: "1.2.3" },
    });
    expect(() => manifest([generated])).toThrow(/sourceProject/iu);
    const bound = entry({
      kind: "report",
      generator: { id: "rfstudio-report-core", version: "1.2.3" },
      sourceProject: {
        projectId: "project:demo",
        projectRevision: 42,
        namedRevisionId: "revision:named",
      },
    });
    const reopened = parsePackageManifest(serializePackageManifest(manifest([bound])));
    expect(reopened.entries[0]?.generator).toEqual(bound.generator);
    expect(reopened.entries[0]?.sourceProject).toEqual(bound.sourceProject);
  });

  it("keeps ok, missing, size-corrupt, digest-corrupt, and offline states distinct", () => {
    expect(resolvePackageEntry(entry(), new Map([[digest, bytes]])).status).toBe("ok");
    expect(resolvePackageEntry(entry(), new Map()).status).toBe("missing");
    expect(resolvePackageEntry(entry(), new Map([[digest, new Uint8Array([1])]]))).toEqual(
      expect.objectContaining({
        status: "corrupt",
        reason: expect.stringMatching(/size mismatch/iu),
      }),
    );
    const sameSize = new Uint8Array(bytes.byteLength);
    expect(resolvePackageEntry(entry(), new Map([[digest, sameSize]]))).toEqual(
      expect.objectContaining({
        status: "corrupt",
        reason: expect.stringMatching(/digest mismatch/iu),
      }),
    );
    expect(
      resolvePackageEntry(
        entry({ storage: { mode: "external", uri: "https://example.invalid/a" } }),
      ),
    ).toEqual({ status: "offline", uri: "https://example.invalid/a" });
  });

  it("accepts only canonical bounded embedded base64", () => {
    const embedded = entry({
      storage: { mode: "embedded", encoding: "base64", content: "ZXZpZGVuY2U=" },
    });
    expect(() => manifest([embedded])).not.toThrow();
    for (const content of ["ZXZp ZGVuY2U=", "ZXZpZGVuY2U", "ZXZpZGVuY2U=="])
      expect(() =>
        manifest([entry({ storage: { mode: "embedded", encoding: "base64", content } })]),
      ).toThrow(/base64/iu);
    const tooLarge = new Uint8Array(EMBEDDED_ENTRY_MAX_BYTES + 1);
    let binary = "";
    for (let offset = 0; offset < tooLarge.length; offset += 8192)
      binary += String.fromCharCode(...tooLarge.subarray(offset, offset + 8192));
    expect(() =>
      manifest([
        entry({
          sha256: `sha256:${sha256Hex(tooLarge)}`,
          sizeBytes: tooLarge.byteLength,
          storage: { mode: "embedded", encoding: "base64", content: btoa(binary) },
        }),
      ]),
    ).toThrow(/embedded limit/iu);
  });
});

describe("package bundles", () => {
  it("stamps every member with the fixed timestamp regardless of the writer's timezone", () => {
    // Reproducibility is a claim about bytes across machines, not just across
    // writes in one process: two builds of the same manifest and blobs must
    // hash identically wherever they run. The ZIP DOS timestamp is a bare
    // calendar value that fflate derives from local time, so an unadjusted UTC
    // instant leaks the writer's timezone into the bundle — and west of UTC it
    // reads as 1979 and falls outside the DOS range entirely (issue #233).
    const bundle = writePackageBundle(manifest(), new Map([[digest, bytes]]));
    expect(memberTimestamps(bundle)).toEqual({
      "manifest.json": "1980-01-01T00:00:00",
      [`${BUNDLE_BLOB_PREFIX}${digest.slice("sha256:".length)}`]: "1980-01-01T00:00:00",
    });
  });

  it("stores duplicate logical content as one content-addressed blob", () => {
    const bundle = writePackageBundle(
      manifest([entry(), entry({ path: "other/evidence.bin" })]),
      new Map([[digest, bytes]]),
    );
    const reopened = readPackageBundle(bundle);
    expect(reopened.blobs.size).toBe(1);
  });

  it.each([
    ["absolute", "/manifest.json"],
    ["traversal", "../manifest.json"],
    ["backslash", "bad\\manifest.json"],
    ["drive", "C:/manifest.json"],
  ])("rejects an unsafe %s archive member with its path named", (_reason, path) => {
    const archive = zipSync({ [path]: new TextEncoder().encode("{}") });
    expect(() => readPackageBundle(archive)).toThrow(
      new RegExp(path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
    );
  });

  it("rejects undeclared members rather than silently widening the container", () => {
    const archive = zipSync({
      "manifest.json": new TextEncoder().encode(serializePackageManifest(manifest([]))),
      "extra.txt": new Uint8Array(),
    });
    expect(() => readPackageBundle(archive)).toThrow(/undeclared member.*extra\.txt/iu);
  });

  it("rejects a blob whose physical digest path disagrees with its bytes", () => {
    const wrongPath = `${BUNDLE_BLOB_PREFIX}${"0".repeat(64)}`;
    const archive = zipSync({
      "manifest.json": new TextEncoder().encode(serializePackageManifest(manifest())),
      [wrongPath]: bytes,
    });
    expect(() => readPackageBundle(archive)).toThrow(/undeclared blob member/iu);
  });
});
