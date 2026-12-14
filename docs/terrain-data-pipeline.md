# Terrain data pipeline

## Current selected-link workflow

CLI `terrain acquire` and MCP `acquire_terrain_profile` acquire a uniformly sampled profile for an RF link from the U.S. Geological Survey Elevation Point Query Service (EPQS). The web client's profile tray imports a previously generated `.rfstudio-terrain`/JSON package. On a server it also samples uploaded project COG sources ([browser terrain](browser-terrain.md)); in local mode it calls EPQS directly from the browser through the same terrain-core adapter, bounds and package hashing ([web client](user-guide.md#working-on-local-files)). The same verified profile drives the Fresnel/curvature analysis and is transformed directly into the uniformly spaced elevation vector accepted by NTIA ITM: the CLI's native helper or the browser WebAssembly engine.

Acquisition is caller-initiated and sends the link's sampled latitude/longitude coordinates to the public USGS service. Opening a project, viewing a link, importing a package, and reusing a cached profile do not contact EPQS.

EPQS is an official U.S. National Map interface documented at <https://epqs.nationalmap.gov/v1/docs>. USGS describes it as interpolating elevations from the 3DEP dynamic elevation service: <https://www.usgs.gov/faqs/how-accurate-are-elevations-generated-elevation-point-query-service-national-map>. These interpolated values are useful planning inputs but are not surveyed control elevations and must not be represented as such.

The adapter constructs requests only for `https://epqs.nationalmap.gov/v1/json`; callers cannot supply an arbitrary URL. Every sample records:

- EPQS API version and fixed endpoint
- exact UTC retrieval time
- upstream raster ID
- raster acquisition date, when reported
- reported local resolution
- SHA-256 of the exact EPQS response body

The package adds a SHA-256 over a canonical serialization of the complete normalized profile. Import and cache reads reject tampering, unsupported versions, malformed coordinates, non-finite numbers, inconsistent distances, and diagnostics that disagree with sample content.

## Bounds and failure behavior

- selected-link acquisition uses 100 m target spacing when possible and increases spacing for long paths to stay within 512 samples; actual spacing remains visible and is retained with the profile
- the provider-neutral core supports at most 4,096 samples and a 500 km default path bound
- at most 12 requests may be concurrent; the default is six
- at most four retries are allowed; the default is two with bounded exponential delay, and CLI `terrain acquire` uses none
- each point request has a 15-second timeout
- an `AbortSignal` cancels pending fetches and retry waits
- an upstream response is limited to 64 KiB and a terrain package to 5 MiB
- missing/void samples are retained as explicit coverage gaps and block both Fresnel and ITM conversion
- verified packages carry a link/endpoints/spacing cache identity

No arbitrary network request, background bulk download, silent void interpolation, or unproven terrain result is allowed. The app labels every calculation as preliminary until other required engineering models and review gates are satisfied.

## Bounded offline GeoTIFF extraction

The CLI now supports `terrain extract` for reviewed geographic WGS84 crops with an explicit supported metre vertical CRS. It creates the same verified profile package, retains nearest-neighbor pixel provenance and coverage gaps, and rejects unsupported coordinate/datum assumptions. See [the supported scope and agent recipe](offline-geotiff-profiles.md). This does not yet consume full native USGS cache tiles: typical NAD83 products and large rasters require further work.

## Remaining terrain work

EPQS point sampling is appropriate for bounded link profiles, but it is not the final bulk offline terrain system. The core can now discover nationwide 1-arc-second and 1/3-arc-second GeoTIFF products through the fixed TNMAccess v1 endpoint, retain response provenance, and expose exact download byte estimates and overlapping historical revisions before a user selects anything. A representative 1/3-arc-second 1-degree product discovered near the demo path on 2026-07-14 was approximately 410 MB, demonstrating why bulk downloads require deliberate quota and disk-space UX.

The native dataset cache (`packages/dataset-cache-native`, shipped as the CLI helper) handles explicitly initiated staged-product downloads. It accepts only HTTPS GeoTIFF URLs on `prd-tnm.s3.amazonaws.com`, requires one exact expected byte size, disables redirects and content decoding, streams into an app-scoped partial file, and promotes the file atomically only after the byte count and computed SHA-256 pass. A caller can supply an expected SHA-256 when an independent manifest provides one; TNMAccess discovery currently supplies size but not a content digest, so the computed digest records downloaded-byte identity rather than independent publisher authenticity.

TNMAccess `sizeInBytes` is not that expected size. The service publishes values that disagree with the object it serves — one response showed 47,210 bytes advertised for a 48,340,007-byte GeoTIFF — which left the affected products selectable but permanently rejected by the fail-closed length guard. Every caller therefore reconciles a product before anything else happens to it: a native `HEAD` to the same allowlisted URL, over the same no-redirect client the transfer uses, reads the host's own `Content-Length`. That single number becomes the cache key, the quota and free-space reservation, the resume total, the progress maximum, the displayed size, and the length the transfer must match exactly. Nothing else may override discovery metadata, the transfer still accepts no other response length, and SHA-256 remains the final authority over the bytes. A product the host will not measure — no `Content-Length`, a non-200 answer, or a length outside 1 byte to 20 GiB — is reported unavailable with that reason instead of being downloaded against a size known to be wrong.

Reconciliation fails closed for transfers and degrades for read-only views, because the planner has to keep working offline. `dataset download` and MCP `download_dataset` refuse without an authoritative length. `dataset status` and MCP `dataset_status` instead fall back to the product's provider-declared identity, exit successfully, and label what they report: the size is marked unverified, no authoritative byte count is emitted, and a cache miss is described as undetermined rather than empty, because bytes cached under a host-corrected size cannot be ruled out without reaching the host. `dataset discard` degrades the same way and for the same reason — refusing to clean up a cache while offline would strand disk an operator is trying to reclaim. It reports `cache_state` as `determined` when the host confirmed the size, `partially-determined` when bytes under the provider-declared size were removed but a copy under a host-corrected size cannot be ruled out, and `undetermined` when nothing was removed and neither can be ruled out. An unreconciled discard that removes nothing is never reported as a clean cache.

`dataset inventory` and MCP `dataset_inventory` need no reconciliation at all: they read what is on disk rather than asking about a product, so they describe every entry — including ones whose products have fallen out of discovery — without contacting any provider.

Valid partial files retain exact request metadata plus ETag or Last-Modified validators. A retry sends `Range` and `If-Range`, accepts only a matching `206 Content-Range`, and safely restarts from zero on a validated `200` response. Cancellation is cooperative between streamed chunks and retains the partial file; an outstanding network read can delay cancellation until it returns or the bounded HTTP request timeout expires. Startup inspection repairs the narrow crash window between atomic file promotion and the final metadata checkpoint. Corrupt, mismatched, oversized, symlinked, or metadata-free partial state is rejected until explicitly discarded.

The native boundary enforces a 20 GiB per-file maximum, a caller-selected quota no larger than 100 GiB, aggregate-cache accounting, and a 64 MiB free-space headroom when the operating system reports available space. Downloads are serialized so concurrent admissions cannot race past the aggregate quota. No download starts from project open, discovery, inspection, or cache reuse.

Cache inventory now exists. Metadata schema 2 records the provider facts (source ID, title, covered bounds) alongside the bytes, so an entry can describe itself once its product has fallen out of discovery; schema 1 entries stay readable and report those facts as unknown rather than inventing them. The inventory reads the cache directory alone, classifies entries complete, partial, or abandoned, and lists stranded files instead of hiding them, because those are exactly what needs cleaning up. It never creates the cache directory, so an empty inventory means nothing is cached. The managed destination is disclosed and is deliberately not user-selectable: the native layer must own the path to enforce quota, keep every write inside the managed directory, and promote atomically.

Production terrain work still includes a cache eviction policy, clean-machine interrupted-download tests, publisher-signed manifests where available, GeoTIFF structural validation, tiled raster indexing, CRS and horizontal/vertical datum handling, NoData/void policy, resampling, elevation extraction, and comparison against trusted terrain profiles and surveyed endpoints. A verified native cached file remains labeled as opaque source bytes; the new bounded crop extractor does not silently promote it into usable terrain engineering data.
