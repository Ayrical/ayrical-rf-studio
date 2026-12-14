# LINKPlanner LPP migration

Ayrical RF Studio Phase 1 reads native LINKPlanner `.lpp` projects as bounded bzip2-compressed SQLite. The
parser fingerprints the exact compressed bytes, expands at most 64 MiB, opens SQLite from memory,
and reads only the `project`, `places`, `subscriber_places`, `links`, and `ends` tables. It accepts
file format 3.x, rejects unknown major versions, and warns on unseen 3.x minor versions.

## Field survival

| LINKPlanner source | Ayrical RF Studio migration result |
| --- | --- |
| `project.metadata.app_version`, `file_version` | Producer hints and source provenance |
| `places.attrs.unique_id` | Stable external site identity |
| `places.attrs.name`, `latitude`, `longitude` | Applied site name and WGS84 location |
| `places.attrs.maximum_height`, `height_asl`, `node_type` | Inert site migration evidence in notes |
| `subscriber_places.attrs.unique_id` | Stable external site identity |
| `subscriber_places.attrs.name`, `latitude`, `longitude` | Applied site name and WGS84 location |
| `subscriber_places.attrs.maximum_height`, `height_asl`, `node_type` | Inert site migration evidence in notes |
| `links.attrs.name` and `ends.place_id` | RF link identity and endpoint site keys |
| Per-end `antenna_height` | Antenna centreline height in metres when the file states a usable value |
| Per-end `transmit_frequency` | Link frequency only when both ends state the same usable value |
| Per-end `equipment` JSON and `antenna` GUID | Exact opaque vendor provenance; never catalog-resolved |

Apply a `{"kind": "site", "name": "places.attrs.name"}` mapping first, then the same file with
`{"kind": "link", "name": "links.attrs.name"}` and an application that states the link kind:
a link resolves its endpoints against sites that already exist in the project.
Subscriber places are ordinary sites only when explicitly selected with
`{"kind": "site", "name": "subscriber_places.attrs.name"}`; the default places mapping ignores
them.

An imported link asserts only what the file states. Everything else is persisted as an
**explicitly unresolved input** on the link, carrying the reason and the verbatim source token:

| Unresolved input | Why |
| --- | --- |
| `frequencyMHz` | The ends state `None`, or the two ends disagree. Both are recorded verbatim; neither end is preferred |
| `channelWidthMHz` | LINKPlanner carries it only inside the opaque per-end equipment blob, which is never interpreted |
| `endpointA/B.antennaEquipmentId` | The antenna GUID matches no Ayrical RF Studio catalog record. The GUID is retained as the source token |
| `endpointA/B.deviceId` | The end equipment selection is opaque vendor provenance and names no Ayrical RF Studio device |
| `endpointA/B.antennaHeightM` | Only when the file states no usable height |

An unresolved reference is not the same as an absent one: it means the file named something that
could not be resolved. Nothing is defaulted, and RF calculations over a link with unresolved
required inputs are blocked with those inputs named. To bind an antenna, pass an explicit
`equipmentIds` map from the vendor GUID to a project equipment record in the apply application —
matches are never made by name. Keep the original LPP file for reinspection.

## Deliberate losses and deferrals

| Content | Phase 1 treatment |
| --- | --- |
| Vendor calculation results and product performance | Not imported and never inferred |
| BOM and licensing data | Not imported |
| PMP hubs, access points, subscriber associations, and estimates | Subscriber place locations may be imported as ordinary sites; PMP structure and estimates remain deferred |
| Channel plans and channel assignments | Deferred to Phase 3 |
| Terrain profiles, clutter, viewsheds, and obstructions | Deferred to Phase 3 |
| Presentation state, save log, customer information | Not imported |

When a known unread table (`subscriber_places`, `hubs`, `access_points`, `pmp_estimates`,
`channel_plans`, or `profiles`) exists and contains rows, inspection and preview report its name
and row count with a `SOURCE_CONTENT_NOT_IMPORTED` warning. For `subscriber_places` the warning
names the site mapping that imports them, and it is omitted when the preview's mapping already
selects that table.

Malformed JSON fails its individual place, link, or end closed and emits a record diagnostic. A
missing/unreadable project or places table, malformed container, non-SQLite payload, row-limit
violation, or unsupported file-version major rejects the document. JSON keys such as `__proto__`
and `constructor` remain inert because source objects are never merged into application objects.

The `sql.js` WebAssembly binary is embedded in `import-core` and passed as `wasmBinary`. Node
(CLI/MCP) and the browser (web client) therefore use the same in-memory SQLite runtime with no filesystem,
asset fetch, or network request during parsing.

## Native export (Phase 2)

Ayrical RF Studio can write native `.lpp` projects from the web client's Export panel, with
`rf-studio project export --format lpp -o project.lpp`, or through MCP
`export_project_package` with `format: "lpp"`. The pure in-memory writer creates all 28 LINKPlanner
3.1 SQLite tables, inserts sites and unambiguous point-to-point links, then compresses the database
with bzip2. Stable external keys determine row order, JSON scalars are strings, and no timestamp or
random identifier is generated, so identical project state produces identical bytes.

For a Phase 1 migration preview, place `unique_id` values and each end's opaque antenna GUID and
equipment JSON pass through verbatim. Ordinary Ayrical RF Studio records do not contain those vendor fields.
The writer emits only schema defaults and reports `lpp-export-minimal-vendor-fields`; it never
selects a product, regulation, modulation, antenna, or radio parameter on the user's behalf.

LINKPlanner is expected to recalculate profiles, path performance, availability, BOM, channel
plans, and other derived/vendor results on open. Those tables are deliberately empty rather than
populated with guesses. Automated tests cover all 28 tables, string attrs, deterministic bytes,
direct export and a synthetic fixture round trip. LINKPlanner Web requires the 14-class default
clutter dictionary, subscriber variant rows and named indexes in the output file.
