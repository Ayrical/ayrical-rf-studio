# `@ayrical-rf/import-core`

A pure, domain-neutral inspection and preview boundary for untrusted external exports. The package
accepts in-memory bytes and returns diagnostics and normalized records. It performs no filesystem,
network, database, project mutation, or credential access.

## Flow

1. The caller reads a file and passes its bytes as `ImportSource`.
2. `inspectCsv`, `inspectGeoJson`, or `inspectImport` checks the byte limit, validates UTF-8,
   fingerprints the exact source bytes with SHA-256, parses the format, and reports fields,
   geometries, record counts, and row-level diagnostics.
3. The caller supplies an explicit site, device, or IP field mapping.
4. `previewCsv`, `previewGeoJson`, or `previewImport` returns normalized records, stable external
   keys, duplicates, rejected rows, diagnostics, and version identifiers.
5. A project/application layer decides whether and how to commit the preview.

`accepted: true` on a preview means the source and mapping are structurally usable. Individual bad
or duplicate rows can still be rejected; callers must display diagnostics and statistics before
commit. No preview function writes data.

## Safety properties

- Exact source-byte SHA-256, parser version, and normalized-schema version are included in results.
- Size, record, column/property, field-length, and diagnostic-count limits have non-removable hard
  ceilings.
- Invalid UTF-8, malformed CSV quoting, ambiguous CSV headers, malformed GeoJSON roots, invalid
  Point coordinates, NUL characters, and non-scalar mapped values are diagnosed.
- Spreadsheet formula markers are warned about but not rewritten. Any later CSV/XLSX exporter must
  escape those values for its output format.
- Source external IDs are normalized and hashed into namespaced stable keys. When IDs are absent,
  keys are deterministically derived from normalized identity fields.
- IPv4 and IPv6 addresses are validated and canonicalized. Conflicting CIDR and mapped prefixes are
  rejected.
- Parsing uses `Map` and own JSON properties; adversarial names such as `__proto__` are data, not
  object assignment targets.

## Supported scope and boundaries

- CSV is comma-delimited RFC 4180-style UTF-8 with a required header. Delimiter guessing and legacy
  character encodings are intentionally unsupported.
- GeoJSON input must be a UTF-8 `FeatureCollection`. Top-level feature properties can be mapped;
  nested property paths are intentionally unsupported in version 1.
- Site normalization can use Point geometry or mapped latitude/longitude. Other declared geometry
  types are reported by inspection but are not converted into or retained as topology geometry.
- Normalized records cover sites, devices, and IP assignments. They do not create relationships,
  resolve foreign keys against a project, infer vendors, or mutate project state.
- There are no live cnMaestro, NetBox, billing, vendor-manager, or GIS integrations. Export files
  supplied by users or MCP clients use the same inspect/preview boundary.
- Large-file streaming is not implemented in version 1. Inputs are bounded and parsed in memory;
  callers should use the size limit and show file-size expectations before loading offline exports.
