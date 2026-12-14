# `@ayrical-rf/terrain-core`

Provider-neutral terrain path planning, acquisition, diagnostics, deterministic packages, and bounded local caching.

Irregular imported or raster-decoded samples can be resampled to an endpoint-fitted uniform grid. Every derived point retains its exact input-point bracket indexes so callers can join provenance, and the resampler never fills across a source void.

The bundled U.S. adapter queries only the fixed USGS Elevation Point Query Service endpoint. It samples the 3DEP dynamic elevation service and retains the EPQS API version, exact retrieval time, raster ID, source acquisition date, local resolution, request endpoint, and SHA-256 of each upstream response. EPQS values are interpolated elevation values, not surveyed control elevations.

Bulk-data planning uses the fixed TNMAccess v1 products endpoint and supports only the nationwide 1-arc-second and 1/3-arc-second GeoTIFF product families. Discovery normalizes the provider's declared byte size, footprint, update time, source ID, fixed-host download URL, and response checksum. That declared size is untrusted: TNMAccess publishes values that disagree with the object it serves, so `reconcileUsgsTnmProductSize` replaces it with the allowlisted download host's own `Content-Length` before a cache key, quota, or transfer exists, and a product the host will not measure is reported unavailable with an explicit reason. It never downloads a product automatically; overlapping historical revisions and temporary/decompressed storage requirements are explicit warnings.

Safety limits are deliberate: paths default to 500 km maximum, acquisition concurrency is at most 12, retries at most four, each request defaults to a 15-second timeout, packages are at most 5 MiB, and profiles are at most 4,096 samples. Callers can cancel with an `AbortSignal`. A profile containing voids is retained with explicit gaps but cannot be converted into an ITM/Fresnel elevation vector.
