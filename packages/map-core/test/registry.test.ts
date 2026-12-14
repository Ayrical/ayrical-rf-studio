import { describe, expect, it } from "vitest";
import {
  datasetMetadata,
  MAP_DATA_PROVIDERS,
  MAP_DATASETS,
  type MapLayerType,
  providerMetadata,
} from "../src/index.js";

describe("U.S.-first dataset registry", () => {
  it("covers every planned layer category with unique provider-scoped IDs", () => {
    const expected = new Set<MapLayerType>([
      "vector-basemap",
      "elevation",
      "aerial-imagery",
      "buildings",
      "land-cover-clutter",
      "weather-climate",
    ]);
    expect(new Set(MAP_DATASETS.map(({ layerType }) => layerType))).toEqual(expected);
    expect(new Set(MAP_DATASETS.map(({ id }) => id)).size).toBe(MAP_DATASETS.length);
    for (const provider of MAP_DATA_PROVIDERS) {
      expect(providerMetadata(provider.id)).toBe(provider);
      for (const dataset of provider.datasets) {
        expect(dataset.providerId).toBe(provider.id);
        expect(datasetMetadata(dataset.id)).toBe(dataset);
        expect(dataset.versionResolution).toBe("adapter-must-resolve-exact-version");
      }
    }
  });

  it("contains no Google dependency or public OSM tile endpoint", () => {
    const serialized = JSON.stringify(MAP_DATA_PROVIDERS).toLowerCase();
    expect(serialized).not.toContain("google");
    expect(serialized).not.toContain("tile.openstreetmap.org");
    expect(serialized).not.toContain("openstreetmap.org/{z}");
  });

  it("records terms, provenance, attribution, and conservative license metadata", () => {
    for (const provider of MAP_DATA_PROVIDERS) {
      expect(provider.termsUrl).toMatch(/^https:\/\//);
      for (const dataset of provider.datasets) {
        expect(dataset.attribution.text.length).toBeGreaterThan(0);
        expect(dataset.license.url).toMatch(/^https:\/\//);
        expect(dataset.provenance.landingPage).toMatch(/^https:\/\//);
        expect(dataset.warnings.length).toBeGreaterThan(0);
      }
    }
    expect(datasetMetadata("overture-vector-basemap")?.license.allowsRedistribution).toBe(false);
  });
});
