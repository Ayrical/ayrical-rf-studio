# Browser terrain and ITM

The browser reads exact ranges from authenticated, content-addressed project COG uploads. It
computes profiles and NTIA ITM locally. The self-hosted server stores and serves bytes; it performs
no terrain sampling or RF calculation. Local CLI/MCP operation remains independent of server accounts.

COG sources need an Ayrical RF Studio server, which stores the uploads and the range evidence. In local mode
the web client acquires link profiles from USGS EPQS instead and refuses COG range evidence; reading
COGs from local files is unsupported ([web client](user-guide.md#working-on-local-files)).

## Source policy

Use **Regional data → Terrain COG sources** to upload up to eight compatible sources for a link.
The panel validates geographic WGS84, numeric elevations, uncompressed/Deflate encoding and
north-up georeferencing before upload. LZW, PackBits and other compression methods are refused
until their expansion can be bounded. Each source is limited to 100 MiB. Upload and subsequent full-byte
readback must agree with the SHA-256 in the project blob URL before the source becomes selectable.

Vertical coordinates must be NAVD88 (EPSG:5703), EGM96 (EPSG:5773), or EGM2008 (EPSG:3855), in
metres. Datum evidence is explicitly one of:

- GeoTIFF CRS/unit keys that agree with the selected datum.
- A user declaration, with the declaring account recorded separately.
- An explicit user identification of a Copernicus DEM upload, linked to the
  [official product handbook](https://dataspace.copernicus.eu/sites/default/files/media/files/2024-06/geo1988-copernicusdem-spe-002_producthandbook_i5.0.pdf).
  That descriptor records EGM2008/metres and **DSM**, including vegetation and structures. It is a
  source-identification claim, not certification of arbitrary uploaded bytes. Missing TIFF keys
  are never reported as embedded metadata; conflicting embedded values are refused.

Source-set/release labels are recorded. A mosaic must use one declared release and vertical CRS.
Overlapping sample coverage is refused rather than choosing an implicit precedence. An uncovered
sample or NoData cell stays missing and blocks ITM; no zero filling, smoothing, datum conversion,
reprojection, or overview selection is performed. Sampling always uses nearest original IFD0 cells.

Direct public sources did not qualify in the 2026-09-21 browser checks. The
[AWS Copernicus mirror](https://registry.opendata.aws/copernicus-dem/) has no CORS policy. The
[Planetary Computer catalog](https://planetarycomputer.microsoft.com/dataset/cop-dem-glo-30)
provides public short-lived read signing and accepts conditional ranges, but its Azure responses
omit `Content-Range` from exposed CORS headers. A browser therefore cannot check exact returned
intervals under this contract. Public raster proxying is absent.

## Identity and evidence

`ProjectCogSource` records cloud project ID, **full uploaded file** SHA-256, size, display name,
retrieval time, surface classification, release label and explicit datum provenance. Every range
request sends the expected signed-in user, `If-Match` with the quoted full-file SHA, and one range.
The browser requires 206, the exact ETag, exact `Content-Range`, exact length, and unchanged bytes.
Redirects, 200 responses, altered ETags, mismatched intervals and truncated bodies fail closed.
ETag is an HTTP identity check; it is not independently interpreted as a checksum.

A `cog-range-v1` evidence bundle stores the acquisition plan, descriptors, exact captured intervals,
per-interval SHA-256 values and source bytes. A separate SHA-256 covers the canonical manifest.
The profile's `cogEvidence` binds that bundle digest and its sources; each sample's legacy
`responseSha256` remains the **full file** digest established at upload, never a partial-range hash.
The profile retains original cell row/column, grid resolution, CRS, datum, resampling and void state.

Acquisition permits 512 range requests and 32 MiB total fetched bytes, at most 8 MiB in one request.
Each decoded tile is at most 16 MiB; total decoded tiles are at most 128 MiB. Deflate streams
write into a fixed tile buffer through at most 16 KiB output chunks and fail before accepting
excess output. Upstream integer/floating-point predictors run only after the exact output size
has been verified. Sparse zero-byte tiles are refused rather than synthesized as zero elevations. Encoded replay bundles
are at most 64 MiB, below the existing 100 MiB blob limit. These are explicit failure limits, not
permission to select lower-resolution overviews silently.

Before a terrain reference is committed, the browser replays the captured bytes, uploads the
bundle, and verifies a digest-checked readback. A failed upload/readback leaves the ledger unchanged.
Successful uploads followed by a cancelled or rejected ledger commit can leave unreferenced blobs;
they remain quota-accounted and can support retry. This change does not delete stored project
history or add a garbage collector. Source selection removal only changes the current selection.

After refresh, a new document downloads the bundle by digest and re-decodes its captured ranges.
The resulting complete profile digest must match the ledger package before calculations or
automatic engineering audits become available. No source raster access is needed for replay.
Missing evidence blocks recomputation. Memory cache entries are scoped to account and cloud
project; the ledger and durable byte bundle are authoritative. Imported legacy sampled-profile
packages remain usable but carry no claim of raw source-byte replay.

## RF engine and verification

`itmClient` uses `@ayrical-rf/itm-wasm` in a dedicated worker, with the shared native JSON/validation
contract. It terminates its worker after each calculation and preserves structured model failures.
There is no native or server fallback. Runtime support is required; a failed worker cannot create
a successful RF result. The recorded implementation explicitly identifies browser WebAssembly.

Run Node 22 workspace tests and build the WASM package using the isolated pinned Emscripten
instructions in `packages/itm-wasm/README.md`. Focused tests:

```sh
pnpm --filter @ayrical-rf/terrain-core test
pnpm --filter @ayrical-rf/web exec vitest run src/studio/domain/cogAcquisition.test.ts src/studio/domain/itmClient.test.ts src/studio/components/ProfileTray.evidence.test.tsx
pnpm --filter @ayrical-rf/itm-wasm test
node scripts/build-itm-native-helper.mjs
pnpm --filter @ayrical-rf/itm-wasm test:wasm
pnpm --filter @ayrical-rf/itm-wasm smoke:build
pnpm --filter @ayrical-rf/itm-wasm smoke:browser
```

The synthetic tiled fixture (`packages/terrain-core/test/fixtures/browser-cog.tif`) is generated
independently of geotiff.js by a Python standard-library script beside it. Two 16×16 tiles occupy
separate byte blocks; expected elevation is `1500 + column + 100*row`. It is qualification data,
not a real survey. Tests verify partial reads, two-source boundary crossing, missing/altered byte
replay, altered sample rejection even with recomputed package digests, CRS/unit errors, cancellation,
source scope, malformed/changed HTTP range responses, and unavailable-evidence calculation gates.

Deflate predictor2 and predictor3 fixtures and an 8 MiB expansion claiming a 1 KiB tile are
generated independently with Python zlib (`generate-compressed-cog.py`). Tests verify exact
elevations, early excess-output rejection, and refusal of sparse zero-byte source tiles.
