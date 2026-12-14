# Sourced ITU climate inputs

`rf-studio climate lookup` and MCP `lookup_climate_grid` use the same offline
`lookupItuClimate` function in terrain-core. They interpolate original, user-supplied
ITU grid files and return compatible calculator fields plus durable source evidence.
They do not download grids, select a link's sampling point, or infer missing RF facts.
The datasets feature authorizes this read; no project or managed cache is modified.

## Supported files and revisions

Download the supplementary ZIP through the linked recommendation page, unpack it,
and supply the named **original text file**, not a ZIP, rendered image, or resaved
spreadsheet. No grid data is distributed with Ayrical RF Studio. ITU's
[copyright terms](https://www.itu.int/home/copyright/index.html) permit consultation
and internal development use but do not establish permission for external map
redistribution; users must obtain and use files under the applicable terms.

| Dataset ID | Official source and file | Grid, row order, longitude | Output / mapping |
| --- | --- | --- | --- |
| `p837-8-r001` | [P.837-8 (09/2025)](https://www.itu.int/rec/R-REC-P.837-8-202509-I/en), supplementary `R-REC-P.837-8-Maps.zip` → `P.837_R001_Maps.zip` → `R001.TXT` | 1441 × 2881, whitespace; latitude −90 to +90; longitude −180 to +180; 0.125° | R0.01, mm/h → `rain_rate_exceeded_001_mm_h` |
| `p530-19-logk` | [P.530-19 (09/2025)](https://www.itu.int/rec/R-REC-P.530-19-202509-I/en), `LogK.csv` | 721 × 1441, comma; latitude +90 to −90; longitude −180 to +180; 0.25° | Interpolated log10(K); exponentiate once → `geoclimatic_factor_worst_month_percent` |
| `p530-19-dn75` | Same P.530-19 ZIP, `dN75.csv` | Same axes as LogK | Refractivity increase over lowest 75 m, N-units → `refractivity_increase_dnd75_n_units` |
| `p453-14-dn1km-50` | [P.453-14 (08/2019)](https://www.itu.int/rec/R-REC-P.453-14-201908-I/en), `DN_50d00_v1.txt` in supplementary maps | 241 × 481, whitespace; latitude +90 to −90; longitude 0 to 360; 0.75° | Signed annual 50% 1-km gradient map, N-units/km; **no current calculator substitution** |

Axes were checked against official companion coordinate files, P.530 Table 1, and
the P.837/P.453 supplement readmes. Every format has a duplicate final longitude
column. Only the listed revisions and complete dimensions are supported. P.837-7
also has a file called R001.TXT; selecting the P.837-8 adapter does not authenticate
an older file. Earlier recommendations and P.453 65-m/other-percentile maps need
their own reviewed descriptors and tests.

Reviewed SHA-256 manifest (original bytes retrieved 2026-09-04):

```text
90bfda07292a942322f6ab3052cd7bacc4122e43b4445baf72334ded16db9f38  LogK.csv        8197168 bytes
ed5235ce3ef401a40f7ad86f5ec441bd6e29f7ac97640b73f00da8708a6ee364  dN75.csv        7355307 bytes
360cc6fa81df0403ba00a881cc2e0d58cd67123187dd3244f79273bdb330e553  R001.TXT       28182430 bytes
da06713217b9bfbce02769442c2e5045c2a4d35e13bcf6dbed1c4d780ef9de06  DN_50d00_v1.txt 1507214 bytes
```

`source.sha256`, if supplied, is an exact byte-integrity check. Independently,
`lookup.source_verification` says whether the bytes match this reviewed manifest.
A structurally valid file with different bytes can be inspected, but is explicitly
reported as `unverified-user-supplied-file`; its recommendation/version is a user
claim. Review that warning before engineering use. Hashes identify content, not a
license grant. Line endings are included in the hash.

## Installed CLI workflow

Use an existing portable project (required by the CLI service context). On macOS,
`shasum -a 256 /path/LogK.csv` verifies the manifest before use; on Linux use
`sha256sum`. Keep the original file name and supply your actual retrieval time.

```sh
rf-studio climate lookup --help --json
rf-studio climate lookup -p project.rfstudio.json \
  --source /path/LogK.csv \
  --input-json '{"dataset":"p530-19-logk","latitude":40.1875,"longitude":-104.375,"source":{"retrieved_at":"2026-09-04T00:00:00.000Z","sha256":"90bfda07292a942322f6ab3052cd7bacc4122e43b4445baf72334ded16db9f38"}}' \
  --json > logk-lookup.json
```

`--source` supplies `source.content`, `source.file_name` and `source.encoding=utf8`.
Its dedicated limit is **40 MiB**, enough for the full 28.2-MB R001 file; ordinary
JSON input still has its existing 10-MiB limit. The file must be regular, nonsymlink,
valid UTF-8. Do not also supply `source.content` in JSON. No positional file is accepted.
The reader checks the path before opening and checks the opened handle again;
platform flags prevent following symlinks and blocking on FIFOs where supported.
This is not a general hostile-filesystem sandbox: on platforms without atomic
no-follow support, a concurrent path replacement remains a TOCTOU limitation.
Use the corresponding dataset ID/file in the table for rainfall, dN75 or P.453.

MCP `lookup_climate_grid` takes the same request, but `source` must contain
`file_name`, `encoding: "utf8"`, `content` (the entire text), and `retrieved_at`.
MCP never accepts local paths. The existing 64-MiB stdio transport limit supports
these grids, but a consumer with a smaller request limit must use the CLI.
Standalone MCP needs the `datasets` feature; this offline tool requires no native
dataset adapter and is available on a read-only connection.

Copy `data.model_inputs` from the CLI result (MCP: `model_inputs`) into the matching
rain or multipath calculation request, and copy **all** `input_provenance` entries.
For multipath, concatenate the LogK and dN75 provenance arrays. Rain and multipath
persist this evidence in their calculation inputs; a changed checksum changes
idempotency semantics. Provenance is caller-supplied evidence, not an attestation
that a caller kept the returned value or chose the correct point. Other model
inputs and write-envelope fields remain required; inspect each command's help.

## Numerical policy and limits

- Point coordinates are geographic latitude/longitude degrees, bounded to ±90/±180;
  no projected-coordinate or horizontal-datum transformation is performed.
- Bilinear interpolation uses the four enclosing grid nodes. P.530-19 §1.1 and
  §2.3.1 prescribe path-centre lookup and interpolation of **LogK before 10^LogK**.
  K is in percent. dN75 is the 0.1% average-worst-month 75-m increase statistic,
  not a per-kilometre gradient. All four values, indices, coordinates and weights
  are returned and embedded with the checksum in provenance notes.
- P.837 R0.01 is an average-year one-minute rainfall-rate statistic. It does not
  establish precipitation phase or worst-month availability. Zero is preserved;
  the current rain calculator requires a positive rate, so zero produces no model
  input. No replacement climatology is invented.
- P.453 file values are signed (the reviewed annual median grid is negative).
  Preserve the stored gradient and its explicit quantity; do not silently turn it
  into the positive refractivity-decrease notation used elsewhere, ITM surface
  refractivity, or P.530-19 dN75. A separately reviewed physical mapping is required.
- NaN or an explicitly supplied finite `source.no_data_value` marks a void.
  Any positive-weight void yields `missing-data`, null value, and no model input.
  A zero-weight neighboring void does not spoil an exact node. No gap filling or
  extrapolation occurs. Malformed dimensions/numbers are rejected.
- Both poles and both antimeridian spellings are supported. Exact ±180 is
  canonicalized to −180 for western-origin grids and 180 for P.453. Original
  endpoint values remain intact. Actual P.530 LogK has 16 differing seam rows
  (maximum 0.0034); dN75 has one (0.002). The response reports seam difference
  count/max and warns about approaching the seam from different sides. No seam
  repair or polar averaging is imposed on the official files.
- The official dN75 file contains tiny negative values (minimum −0.0000021039).
  They are preserved and, if a lookup yields a negative result, withheld from the
  nonnegative-input multipath calculator with a warning. The calculator retains
  its own fitting-range checks for otherwise compatible values.
- Each lookup validates and scans one entire bounded file. There is no persistent
  climate cache, batch path sampling, download manager, or automatic scenario
  attachment in this slice. Returned coverage is the grid extent, not proof of
  engineering validity at every location. Range guards are parser bounds, not
  model validation or source certification.

## Reproducible validation

Synthetic tests use the actual full dimensions but distribute no ITU values. They
exercise independent weights (3/8, 3/8, 1/8, 1/8), row direction, dateline, poles,
voids, malformed files, checksums and model mapping. Service tests cover read-only
MCP and persisted rain provenance/idempotency. After building the CLI:

```sh
node scripts/smoke-climate-grid.mjs /path/LogK.csv /path/dN75.csv /path/R001.TXT /path/DN_50d00_v1.txt
```

This smoke requires all four original files and verifies known hashes, independent
Python-decimal point references, evidence, rejected trailing arguments, and
unchanged project bytes. References: LogK −5.180825 and dN75 13.71875 at
(40.1875, −104.375); R001 24.979875 at (40.15625, −104.4375); signed P.453
−29.250975 at (40.3125, −103.875). These test points demonstrate lookup mechanics;
they are not defaults for an engineering project.

## Current limitations

The issue remains open. This delivers sourced rainfall, the current P.530 climate
pair, and a bounded P.453 map reader. It does not complete clutter/gas automation:

- **NLCD → P.2108:** the [NLCD legend](https://www.mrlc.gov/data/legends/annual-nlcd-land-cover-legend)
  describes land-cover classes and impervious percentages. That alone cannot prove
  the terminal-below-clutter and urban/suburban applicability required by
  [P.2108-1](https://www.itu.int/rec/R-REC-P.2108-1-202109-I/en). An NLCD categorical
  raster reader plus sourced representative clutter/terminal heights and a reviewed
  model applicability mapping remain necessary. No automatic class-to-loss claim
  is made. Existing clutter calculations still require explicit evidence.
- **Gaseous attenuation:** [NOAA normals](https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals)
  include station-based products with different periods and variables. A station
  adapter needs quality/missing flags, station distance/elevation and period
  selection, pressure-type handling, and reviewed humidity conversion before it
  can supply the P.676 dry-air pressure/temperature/water-vapour inputs.
  [P.2145](https://www.itu.int/rec/R-REC-P.2145-0-202208-I/en) is another official
  data source to evaluate; its interpolation and altitude adjustments need their
  own implementation and reference tests. Neither adapter is implemented here.
  Manual sourced inputs remain possible; guessed weather defaults are not added.
- **Distribution:** automatic bundled regional data awaits an applicable grant or
  packaging arrangement for copyrighted sources. User-supplied files unblock the
  four implemented maps today. This is a distribution constraint, not evidence
  that future gas/clutter software is impossible to implement.
