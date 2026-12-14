# `@ayrical-rf/map-core`

Pure TypeScript foundations for map-provider metadata, WGS84 coverage, Web Mercator planning, offline-package manifests, disk estimates, coverage-gap analysis, lifecycle control, and deterministic portable JSON. It performs no network requests, file access, downloads, reprojection, raster decoding, or tile generation.

## Governing rules

- Google Maps data and APIs are not dependencies of this package or its registry.
- Dataset registry records are starting metadata, not permission to download or redistribute. A provider adapter must re-check current terms and resolve a concrete upstream release/item before creating a package manifest.
- Never bulk-download from the public `tile.openstreetmap.org` service. Its [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) prohibits offline/prefetch use. OSM-derived source data must come through an approved bulk source with its license and attribution preserved.
- Every package dataset entry freezes an exact version, coverage, byte size, lowercase SHA-256 payload checksum, attribution, license snapshot, and provenance. Values such as `latest`, `current`, and `unknown` are rejected.
- The bundle's FNV-1a integrity field detects accidental changes and unsophisticated tampering. It is not a digital signature and proves neither publisher identity nor authenticity. Signed release metadata belongs above this package.
- Size estimates are intentionally ranges. Vector feature density, imagery compression, overview levels, tile encoding, indexes, metadata, filesystem allocation, retries, and transformations can materially change actual disk use. Quota planning uses the maximum estimate.

## Dataset placeholders

The U.S.-first registry includes metadata and official/public discovery endpoints for:

- USGS 3DEP elevation;
- USDA NAIP aerial imagery;
- Overture source themes for a locally generated vector basemap and buildings;
- USGS/MRLC NLCD land cover for calibrated RF clutter models;
- NOAA/NCEI 1991–2020 climate normals.

Registry `versionResolution` is deliberately `adapter-must-resolve-exact-version`. A package must never silently follow a moving source.

## Adapter boundaries

The application layer should implement these separately:

1. **Catalog resolver:** network access, provider-specific discovery, current terms review, item/version selection, attribution/license capture.
2. **Coverage planner:** intersects provider availability with requested project/path coverage and passes bounded work to this package's estimators.
3. **Downloader:** authentication where required, retries, resumable transfer, rate limits, content-length checks, SHA-256 verification, and cancellation.
4. **Transformer:** reprojection, DEM/raster normalization, Overture/OSM-derived vector tile generation, style packaging, overviews, and RF clutter mapping.
5. **Storage adapter:** filesystem/OPFS/database writes, atomic activation, free-space checks, quotas, cleanup, and corruption scans.
6. **Client bridge:** exposes deliberate user actions and progress events without granting the UI broad filesystem or shell permissions.

Keep `planned` manifests separate from downloaded artifacts. Only transition through `downloading` to `ready` after every payload checksum and coverage assertion passes. Mark a ready package `stale` when a newer upstream release is known, or `corrupt` when local verification fails; both states retain provenance and can be re-downloaded or removed.

## Examples

```ts
import {
  countWebMercatorTiles,
  estimateTileBytes,
  webMercatorTileRanges,
} from "@ayrical-rf/map-core";

const coverage = {
  type: "bbox" as const,
  west: -105.3,
  south: 39.6,
  east: -104.8,
  north: 40.1,
};
const tileCount = countWebMercatorTiles(webMercatorTileRanges(coverage, 14));
const estimate = estimateTileBytes(tileCount, {
  minimumBytesPerTile: 8_000,
  expectedBytesPerTile: 35_000,
  maximumBytesPerTile: 120_000,
});
```

Web Mercator planning clips latitude to ±85.0511287798066°. WGS84 geometry itself accepts the poles. Bounding boxes crossing the antimeridian use `west > east`; equal west/east is rejected rather than ambiguously meaning either zero width or the full world.

Path coverage gaps are a bounded sampling query, not an exact polygon-overlay operation. Segments use short-direction longitude interpolation and linear latitude interpolation. Each reported edge carries `edgeUncertaintyMeters`, equal to the configured maximum sample spacing; decrease it when more precise boundaries justify the additional CPU cost.
