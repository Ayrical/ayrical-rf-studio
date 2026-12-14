# Offline GeoTIFF terrain profiles

`rf-studio terrain extract` converts a bounded, already prepared GeoTIFF crop into the same checksummed terrain-profile package consumed by `profile analyze`, height sweeps, and the web client's terrain package import. It does not contact a provider or alter a project. The output is create-only: existing files are never replaced. Inspect `complete`, `missing_sample_count`, and `diagnostics` before using the package for engineering.

This is an initial offline extraction path. It **does not yet extract directly from the native USGS dataset cache**. Most staged USGS DEMs use NAD83, and full tiles exceed this path's input limits.

## Supported source contract

- One geographic WGS84 (EPSG:4326) base image, one numeric elevation band, angular units in degrees. The decoder reads image 0; overviews and additional images are not selected or mosaicked.
- Explicit vertical CRS: NAVD88 height (EPSG:5703), EGM96 height (EPSG:5773), or EGM2008 height (EPSG:3855); explicit metre units (EPSG:9001). The caller's `expected_vertical_crs` must match the embedded GeoKey. Elevations retain this datum. No geoid correction or height conversion occurs.
- North-up ModelPixelScale and one ModelTiepoint, including nonzero raster tiepoint indexes. PixelIsArea and PixelIsPoint are handled distinctly. Raster bounds must stay within ordinary geographic limits without crossing the antimeridian.
- Lossless raw, LZW, Deflate, and PackBits compression. Integers use 8, 16, or 32 bits; floating samples use 32 or 64 bits. GDAL scale, offset, or unit overrides, rotated/matrix georeferencing, non-top-left TIFF orientation, and redundant/custom datum definitions are rejected rather than guessed.
- At most 7 MiB of source bytes (base64 inside the existing 10 MiB CLI JSON limit), 4,194,304 pixels, and 32 MiB of nominal decoded samples or one nominal decoded block. These are workload admission bounds, not an isolation sandbox for a malicious decompressor payload. Use reviewed source data.
- The common path planner enforces 10–10,000 m requested spacing, a default 500 km path limit, and at most 4,096 samples (512 by default). Both endpoints are retained, so actual uniform spacing may be shorter than requested.

NAD83 and WGS84 are not interchangeable. [USGS documents the horizontal and vertical datums of its products](https://www.usgs.gov/faqs/what-projection-horizontal-datum-vertical-datum-and-resolution-a-usgs-digital-elevation-model), and [NOAA documents metre-scale differences between WGS84 and NAD83](https://ngs.noaa.gov/PUBS_LIB/NGSRealTimeUserGuidelines.v1.1.pdf). This extractor rejects NAD83 and projected CRSs. Preparing a supported crop requires a separate, explicit GIS transformation with appropriate source/target datum and epoch handling; changing a CRS label is not reprojection. Retain that processing evidence with the project. We do not claim a built-in NAD83 transformation or an error bound for treating its coordinates as WGS84.

## Sampling and missing-data policy

Extraction takes the nearest stored elevation at each planned coordinate. For PixelIsArea, grid cells are referenced at their centers; for PixelIsPoint, integer grid coordinates already represent point locations. Ties select the higher pixel index. Samples outside the raster footprint are missing, not clamped to its edges. Non-finite elevations and explicit GDAL NoData values remain missing. Float32 NoData sentinels are rounded to the stored sample precision before comparison, so fractional ASCII sentinel values remain voids after decoding. No void is filled or interpolated across.

The package remains inspectable when incomplete; common Fresnel/ITM conversion rejects missing samples. Nearest-neighbor sampling avoids introducing smoothed elevations but is **not a conservative maximum-obstruction algorithm**: it can miss narrow features between cells or along-path sample positions. Raster sample spacing is not a claim of terrain accuracy. This path does not establish surface/clutter coverage or replace surveyed endpoints and clearance checks.

Every sample retains the exact source-byte SHA-256, supplied dataset label and retrieval time, base-image index, source horizontal/vertical CRS, datum policy, pixel sizes in degrees, raster dimensions, pixel row/column, resampling method, and value/NoData/outside-coverage status. Outside-coverage samples have null pixel indexes. A metre resolution is not invented for angular cells. The existing package checksum covers this provenance, and package validation checks it against sample content. Retrieval time is when the caller obtained the bytes, not when terrain was surveyed. A supplied source checksum verifies identity, not publisher authenticity.

GeoTIFF coordinate/raster semantics follow the [OGC GeoTIFF specification](https://docs.ogc.org/is/19-008r4/19-008r4.html). TIFF decoding uses [geotiff.js](https://github.com/geotiffjs/geotiff.js), pinned to 3.0.5. Tests include independently generated TIFF 6.0/GeoTIFF fixtures, with known Float32 pixel elevations and both raw and Deflate encoding; fixture generation uses Python's standard library rather than the decoder's writer.

## Agent workflow

First read the installed command contract:

```sh
rf-studio terrain extract --help --json
```

Create `terrain-request.json` with this shape. `source.content` must contain the **actual canonical base64 bytes** of the prepared crop, not a file path. `source.sha256` is optional and, when supplied, must match those bytes. The example coordinates correspond to the repository's tiny synthetic test crop; replace them with your link's WGS84 endpoints and identify the actual source in production.

```json
{
  "source": {
    "format": "geotiff",
    "encoding": "base64",
    "content": "<base64 TIFF bytes>",
    "name": "Reviewed WGS84 DEM crop",
    "retrieved_at": "2026-09-04T00:00:00.000Z"
  },
  "from": { "longitude": -96.9995, "latitude": 34.9995 },
  "to": { "longitude": -96.9965, "latitude": 34.9995 },
  "link_id": "link-a-b",
  "expected_vertical_crs": 5703,
  "target_spacing_m": 100,
  "max_samples": 512
}
```

```sh
rf-studio terrain extract --input terrain-request.json --output link.rfstudio-terrain --json
```

The same extractor is exported as `extractGeoTiffTerrainProfile` from `@ayrical-rf/terrain-core` for in-process callers. The web client's profile tray can import the resulting package. The standalone MCP server has no new raster-byte tool in this slice; CLI agents can use the command and feed its package into existing profile operations.

## Remaining production gate

Native cache range reads for large TIFFs; trusted horizontal transformations (including NAD83 realization/epoch handling); projected grids; vertical datum transformations or sourced missing-datum metadata; tiled/multi-source selection and precedence; independent production-raster/profile comparisons; surveyed endpoint validation; and clean-machine offline verification remain required.

## Verification retained for this slice

On 2026-09-04 with Node 22.23.1: terrain-core passed 66 tests; CLI passed 224 tests under its default suite (which excludes `stdio-integration.test.ts`). Both package typechecks, the CLI build (including its native dataset helper), and the standalone MCP build passed. The separately run built-artifact stdio suites passed 6 standalone MCP tests and 3 CLI-hosted MCP tests. Biome and `git diff --check` passed for changed files.

Run the real-byte smoke after building:

```sh
pnpm --filter @ayrical-rf/cli build
node scripts/smoke-geotiff-extract.mjs
```

It executes the built CLI and verifies Deflate TIFF extraction, known elevations and pixel/source-byte provenance, raw stdout, overwrite refusal, retained voids, NAD83 rejection, and successful consumption by the existing `profile analyze` command. The fixture is a known-value synthetic raster, not evidence of accuracy on a real landscape or an installed wireless link.
