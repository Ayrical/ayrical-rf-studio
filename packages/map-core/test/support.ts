import {
  createOfflinePackageManifest,
  type OfflineDatasetManifestEntry,
  type OfflinePackageManifest,
} from "../src/index.js";

export function datasetFixture(
  overrides: Partial<OfflineDatasetManifestEntry> = {},
): OfflineDatasetManifestEntry {
  return {
    datasetId: "usgs-3dep-elevation",
    providerId: "usgs",
    datasetVersion: "tnm-product-2026-06-18-abc123",
    layerType: "elevation",
    coverage: { type: "bbox", west: -106, south: 39, east: -104, north: 41 },
    sizeBytes: 1_024,
    checksumSha256: "a".repeat(64),
    attribution: { text: "U.S. Geological Survey", url: "https://www.usgs.gov/" },
    license: {
      name: "U.S. federal public data",
      url: "https://www.usa.gov/government-copyright",
      requiresAttribution: false,
      allowsRedistribution: true,
      notes: "Verify each source item.",
    },
    provenance: {
      publisher: "U.S. Geological Survey",
      landingPage: "https://www.usgs.gov/3d-elevation-program",
      metadataEndpoint: "https://tnmaccess.nationalmap.gov/api/v1/products",
      downloadEndpoint: "https://example.usgs.gov/exact-product.tif",
      accessedAt: "2026-07-14T12:00:00.000Z",
      notes: "Exact product selected by a provider adapter.",
    },
    ...overrides,
  };
}

export function manifestFixture(
  datasets: readonly OfflineDatasetManifestEntry[] = [datasetFixture()],
): OfflinePackageManifest {
  return createOfflinePackageManifest({
    id: "pkg-colorado-front-range",
    name: "Colorado Front Range",
    createdAt: "2026-07-14T12:00:00.000Z",
    datasets,
  });
}
