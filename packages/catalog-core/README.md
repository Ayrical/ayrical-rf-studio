# `@ayrical-rf/catalog-core`

Pure, vendor-neutral catalog records and validation for user- or agent-contributed equipment data.
The package has no filesystem, network, database, credential, or project-state access.

## Records and lifecycle

Version `1.0.0` defines manufacturers, products, firmware variants, radio performance profiles,
antennas and azimuth/elevation pattern points, regulatory variants, orderable items, and BOM rules.
Every record requires one or more source references. The enforced publication path is:

`draft → validated → reviewed → published → superseded`

Validation or review rejection is explicit: `validated → draft` and `reviewed → draft` are allowed
and record the rejecting actor, strict ISO-8601 timestamp, and reason in lifecycle history. Published
records cannot regress or be withdrawn silently. They must transition to `superseded` and identify an
existing replacement record; this preserves an auditable published history and avoids a withdrawal
state whose operational meaning has not yet been designed. These functions never generate timestamps
or mutate their inputs. Every non-draft record must retain a continuous history beginning at `draft`
and ending at its declared lifecycle, so published or superseded records cannot omit earlier review
events.

`validateCatalogRecord` checks identity, provenance, frequency ranges, checksums, antenna patterns,
beamwidths, radio channel/modulation/capacity rows, duplicate table entries, center frequencies, and
channel widths. Gain/beamwidth and spectral-efficiency checks are warnings because they are useful
unit-error indicators, not substitutes for manufacturer engineering data.

`resolveBom` evaluates a product configuration against BOM rules and returns sourced orderable-item
quantities plus structured unresolved diagnostics. It does not guess missing configuration or
procurement data.

## Antenna pattern ingestion

- CSV requires explicit `angleUnit`, `valueUnit: "dB"`, and whether values are attenuation or
  relative gain. Common shared and separate azimuth/elevation column names are detected.
- JSON carries those units and conventions inside the document.
- Angles are normalized into `[0, 360)`, so `0`, `360`, and `-360` are correctly detected as
  duplicates within a cut.
- Parsing is bounded in characters and rows, reports row diagnostics, and rejects malformed quotes,
  non-finite values, missing value pairs, and unsupported shapes.
- `interpolatePattern` performs circular linear interpolation in dB, including across north/zero.
- `prepareAntennaPattern` validates and sorts both cuts once, and `interpolatePreparedPattern` reuses
  that compiled form in link-budget loops without repeating ingestion work.

An antenna may omit `patternPoints` when its manufacturer publishes no numeric pattern. Pattern
helpers return `null` for that absent case. Consumers must treat discrimination as unknown; they
must not substitute an omnidirectional or synthetic pattern. Beamwidth cuts are likewise omitted
when they are unpublished rather than inferred from gain or dish diameter.

## Interchange and boundaries

`exportCatalogJson` validates the complete bundle before sorting records and object keys for
deterministic, reviewable JSON. Invalid records, duplicate exact revisions, or dangling/type-invalid
references cause export to throw. Bundles may retain multiple revisions of one record identity;
uniqueness is enforced on schema version, record type, ID, and revision together. `importCatalogJson`
applies size/record bounds, strict field allowlists, bundle uniqueness and reference checks,
lifecycle-history validation, and returns only individually valid records. Import never publishes or
commits data.

Calculation layers should call `catalogUsageWarnings(record)` whenever catalog data is consumed. It
returns structured low-confidence, provisional, or obsolete warnings for draft, validated, and
superseded records respectively; reviewed and published records return no usage warning.

`pinCatalogRecord` creates an exact schema/type/ID/revision pin and `resolveCatalogPin` resolves only
that revision. A different available revision is reported as a mismatch rather than being silently
substituted, which keeps RF and BOM results reproducible.

The synthetic examples live in `@ayrical-rf/catalog-data`. Contributors must use the [data
contribution template](./DATA_CONTRIBUTION_TEMPLATE.md) and attach authoritative sources.

Not yet modeled: multi-polarization 3D pattern surfaces, adaptive-modulation policy, TDD frame
scheduling, licensed feature keys, pricing, and vendor manager synchronization. Those should be
additive schemas backed by source evidence.
