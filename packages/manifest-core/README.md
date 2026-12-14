# @ayrical-rf/manifest-core

Content-addressed package manifest and bundle container for terrain evidence,
generated reports, and external references. This is a persistence
contract: the portable project stays deterministic bounded JSON, and large or
binary artifacts move into a separate, versioned, integrity-sealed manifest
instead of being embedded repeatedly in project records.

The closed set of artifact kinds includes `dataset`, `attachment` and `reference`. Adding a kind requires a new `formatVersion`.

## Manifest schema (`rfstudio.package-manifest`, formatVersion 1)

A manifest is a single canonical-JSON document (sorted keys, `-0` normalized,
no `undefined`, trailing `\n`; serialized with `canonicalJsonStringify` from
`@ayrical-rf/import-core`).

```json
{
  "format": "rfstudio.package-manifest",
  "formatVersion": 1,
  "createdAt": "2026-08-10T00:00:00.000Z",
  "sourceProject": {
    "projectId": "project:demo",
    "projectRevision": 42,
    "namedRevisionId": "revision:sha256:…",
    "scenarioId": "scenario:baseline"
  },
  "entries": [
    {
      "path": "terrain/profile-a.json",
      "mediaType": "application/json",
      "sha256": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "sizeBytes": 1234,
      "role": "required",
      "kind": "terrain-profile",
      "storage": { "mode": "bundled" },
      "provenance": {
        "source": "terrain-package:usgs-3dep:profile-a",
        "retrievedAt": "2026-08-09T12:00:00.000Z",
        "actorId": "agent:planner",
        "actorType": "agent"
      }
    },
    {
      "path": "reports/bom.json",
      "mediaType": "application/json",
      "sha256": "sha256:…",
      "sizeBytes": 4096,
      "role": "optional",
      "kind": "report",
      "storage": { "mode": "embedded", "encoding": "base64", "content": "…" },
      "provenance": { "source": "report:bom" },
      "generator": { "id": "rfstudio-report-core", "version": "0.1.0" },
      "sourceProject": { "projectId": "project:demo", "projectRevision": 42 }
    },
    {
      "path": "references/regulatory-db.pdf",
      "mediaType": "application/pdf",
      "sha256": "sha256:…",
      "sizeBytes": 100000,
      "role": "optional",
      "kind": "reference",
      "storage": { "mode": "external", "uri": "https://example.org/regulatory-db.pdf" },
      "provenance": { "source": "external:regulatory", "retrievedAt": "2026-08-01T00:00:00.000Z" }
    }
  ],
  "integrity": { "manifestSha256": "sha256:…" }
}
```

### Top-level fields

| Field | Type | Semantics |
| --- | --- | --- |
| `format` | `"rfstudio.package-manifest"` | Fixed discriminator. |
| `formatVersion` | `1` | Integer envelope version; unknown versions are rejected, never coerced. Version 1 is deliberately frozen: validation rejects unknown fields at every level, so any growth — new fields, kinds, or storage modes — requires an explicit `formatVersion` bump rather than silent widening. |
| `createdAt` | ISO-8601 UTC string | Caller-supplied. The library never reads a clock, so identical inputs always serialize to identical bytes. |
| `sourceProject` | object, optional | Default identity for all entries: `projectId` (non-empty string), `projectRevision` (non-negative integer), optional `namedRevisionId`, optional `scenarioId`. |
| `entries` | array | Strictly sorted ascending by UTF-16 code-unit comparison of `path` (the same ordering canonical JSON uses for object keys); unsorted input is rejected. Bounded by `MANIFEST_MAX_ENTRIES`. |
| `integrity.manifestSha256` | `sha256:<64 lowercase hex>` | SHA-256 of the canonical JSON of the manifest with the `integrity` field removed (the terrain-package pattern: the seal is excluded from its own preimage). |

The seal preimage is `canonicalJsonStringify` output — a near-JCS (RFC 8785)
canonicalization that is byte-stable here because every numeric field in the
format is an integer. Introducing any non-integer numeric field requires a
`formatVersion` bump together with a named number-canonicalization rule.

### Entry fields

| Field | Type | Semantics |
| --- | --- | --- |
| `path` | string | Logical archive-relative path. Must satisfy the shared archive-path rules (`safeArchivePath` in `@ayrical-rf/import-core`): non-empty, ≤ 512 chars, no `\`, no NUL, no leading `/`, no drive prefix, no `.`/`..` segments. Must already be NFC-normalized. Unique across the manifest after NFC + case-fold normalization (`normalizedArchivePath`). |
| `mediaType` | string | RFC 6838 `type/subtype` (lowercase, validated by pattern). |
| `sha256` | `sha256:<64 lowercase hex>` | Digest of the exact content bytes. |
| `sizeBytes` | non-negative integer | Exact content byte count; verified together with the digest on every resolution. |
| `role` | `"required" \| "optional"` | Whether a consumer must fail when the entry cannot be resolved. |
| `kind` | `"terrain-profile" \| "report" \| "dataset" \| "attachment" \| "reference"` | Artifact classification. |
| `storage` | discriminated union | See modes below. |
| `provenance` | object | `source` (non-empty string, e.g. `terrain-package:<provider>:<profileId>`), optional `retrievedAt` (ISO-8601 UTC), optional `actorId`, optional `actorType` (`human`/`agent`/`system`). |
| `sourceProject` | object, optional | Per-entry override of the manifest-level source project/named revision. |
| `generator` | object | `id` + `version` (both non-empty strings). **Required when `kind` is `"report"`**, together with an effective `sourceProject` (entry-level or manifest-level): every generated report binds the generator version and the exact source revision it was produced from. |

### Storage modes

- `{ "mode": "embedded", "encoding": "base64", "content": "…" }` — embedded-small.
  Decoded bytes must match `sha256` and `sizeBytes`; the base64 must be canonical
  (re-encoding the decoded bytes reproduces `content` byte-for-byte). Bounded by
  `EMBEDDED_ENTRY_MAX_BYTES` per entry and `EMBEDDED_TOTAL_MAX_BYTES` per manifest.
- `{ "mode": "bundled" }` — bundled-relative. The bytes live inside the bundle
  container at `blobs/sha256/<hex>` (the entry digest without the prefix). Two
  entries with identical content share one blob — dedup is structural, which is
  the fix for repeated embedded terrain evidence.
- `{ "mode": "external", "uri": "…" }` — external reference. The URI is recorded
  verbatim and is **never fetched automatically** by any code path in this
  package; resolution reports the `offline` state instead.

### Resolution states

`resolvePackageEntry` returns a discriminated union so callers can distinguish
the three failure classes the issue requires:

- `{ status: "ok", bytes }` — bytes present, digest and size verified.
- `{ status: "missing", reason }` — a bundled entry whose blob is absent.
- `{ status: "corrupt", reason, expectedSha256, actualSha256? }` — bytes present
  but digest or size disagrees with the manifest (embedded or bundled).
- `{ status: "offline", uri }` — external entry; no local bytes, no fetch.

### Bundle container (`rfstudio.package-bundle`)

The bundle is a ZIP archive with a fixed layout:

```
manifest.json            canonical manifest, integrity-sealed
blobs/sha256/<hex>       one blob per unique bundled digest
```

Writing is deterministic: `manifest.json` first, blobs in ascending hex order,
fixed timestamp (`BUNDLE_FIXED_MTIME`), fixed compression level — the same
manifest and blobs always produce identical bundle bytes, on any machine in any
timezone. The ZIP DOS timestamp is a bare calendar value that fflate derives
from local time, so the writer converts `BUNDLE_FIXED_MTIME` to the local
instant carrying those same calendar fields; a raw UTC instant would stamp a
different hour per timezone and read as 1979 west of UTC.

Reading validates the ZIP central directory before any decompression (the same
EOCD-anchored technique as the hardened KMZ importer, shared via
`@ayrical-rf/import-core`), then enforces:

- entry count, compressed-byte, and expanded-byte limits (see constants
  below), with expanded sizes checked again after extraction against the
  central-directory declaration;
- rejection of absolute paths, drive prefixes, `.`/`..` segments, backslashes,
  NUL bytes, over-long paths;
- rejection of symlinks, hardlink-style duplicates, encrypted entries, and any
  non-regular-file mode bits;
- rejection of duplicate paths and paths that collide after Unicode NFC +
  case-fold normalization;
- rejection of ZIP64, multi-disk archives, and any archive member that is not
  `manifest.json` or a blob declared by the manifest (unknown members are an
  error, not a warning);
- every blob must hash to the digest in its own path.

Blob completeness follows entry role: writing and reading fail when a
`required` bundled entry's blob is absent, while `optional` bundled entries may
ship without their blob and resolve as `missing`. The writer also rejects any
bundled entry whose declared `sizeBytes` disagrees with its blob, so a
wrong-size manifest fails at authoring time rather than resolving corrupt.

There is deliberately no compression-ratio heuristic. Legitimate low-entropy
payloads — flat, ocean, or void-fill terrain tiles are routine — deflate at
ratios far beyond any plausible cutoff (a 256 KiB zero tile compresses below
300 bytes), so a ratio check rejects real data without adding safety: the bomb
defense is the absolute caps, because declared expanded sizes are bounded
before extraction and inflation output is capped at the declaration.

Bundle byte-identity holds for a fixed fflate version only: the same manifest
and blobs always produce identical bundle bytes within one build, but a
compressor upgrade may change them. Identity and integrity anchor on the
manifest text and blob content digests — no consumer may treat a hash of the
bundle file itself as identity.

### Limits

| Constant | Value |
| --- | --- |
| `MANIFEST_MAX_BYTES` | 5 MiB |
| `MANIFEST_MAX_ENTRIES` | 4 096 |
| `EMBEDDED_ENTRY_MAX_BYTES` | 256 KiB |
| `EMBEDDED_TOTAL_MAX_BYTES` | 4 MiB |
| `BUNDLE_MAX_ENTRIES` | `MANIFEST_MAX_ENTRIES + 1` |
| `BUNDLE_MAX_COMPRESSED_BYTES` | 128 MiB |
| `BUNDLE_MAX_EXPANDED_BYTES` | 512 MiB |
| `ARCHIVE_PATH_MAX_LENGTH` | 512 |

## Rejected alternatives

Overloading the core portable-project JSON was rejected: it would couple bulk
artifacts to the 50 MiB project limit, force ledger-format churn for every
artifact-shape change, and add the archive adversary surface to every project
import. A tar container was rejected because tar has no central directory, so
entry counts and expanded sizes cannot be validated before decompression, and
the repository already carries a hardened ZIP primitive (the KMZ importer) that
this package reuses. Laying bundle members out under their human-readable
logical paths was rejected in favor of content-addressed `blobs/sha256/<hex>`
paths: dedup becomes structural and the physical path-adversary surface shrinks
to a machine-checked pattern, while logical paths remain validated metadata.
Bare-hex digests (the terrain-package style) were rejected in favor of
`sha256:`-prefixed digests to match `project-core`'s `Sha256Checksum` and the
draft evaluation schema.
