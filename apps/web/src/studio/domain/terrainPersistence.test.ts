import {
  createTerrainProfilePackage,
  sha256Text,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import { describe, expect, it } from "vitest";

import { loadTerrainProfile, persistTerrainProfile } from "./terrainPersistence";

const NOW = "2026-07-14T18:00:00.000Z";

function terrainPackage(): TerrainProfilePackage {
  const source = {
    providerId: "fixture",
    datasetName: "Fixture terrain",
    serviceVersion: "1",
    endpoint: "https://example.test/terrain",
    retrievedAt: NOW,
    rasterId: 1,
    acquisitionDate: "2025-01-01",
    resolutionMeters: 10,
    responseSha256: sha256Text("fixture"),
  };
  return createTerrainProfilePackage({
    id: "terrain:test",
    linkId: "link:test",
    generatedAt: NOW,
    providerId: "fixture",
    start: { longitude: -105, latitude: 39 },
    end: { longitude: -104.99, latitude: 39 },
    pathDistanceMeters: 100,
    spacingMeters: 100,
    samples: [
      {
        index: 0,
        distanceMeters: 0,
        position: { longitude: -105, latitude: 39 },
        elevationMeters: 1_000,
        source,
      },
      {
        index: 1,
        distanceMeters: 100,
        position: { longitude: -104.99, latitude: 39 },
        elevationMeters: 1_010,
        source,
      },
    ],
    diagnostics: {
      complete: true,
      missingSampleCount: 0,
      coverageGaps: [],
      warnings: [],
    },
  });
}

describe("scoped terrain profile memory cache", () => {
  it("verifies packages and prevents another account or project from reading a cached profile", async () => {
    const scope = { userId: "editor", projectId: "cloud-terrain" };
    const value = terrainPackage();
    await persistTerrainProfile(scope, "link:test", value);
    await expect(loadTerrainProfile(scope, "link:test")).resolves.toEqual(value);
    await expect(
      loadTerrainProfile({ ...scope, userId: "another-editor" }, "link:test"),
    ).resolves.toBeUndefined();
    await expect(
      loadTerrainProfile({ ...scope, projectId: "another-project" }, "link:test"),
    ).resolves.toBeUndefined();
  });
  it("bounds memory without replacing the durable project history", async () => {
    const scope = { userId: "editor", projectId: "bounded-terrain" };
    const value = terrainPackage();
    for (let i = 0; i < 17; i++) await persistTerrainProfile(scope, `link:${i}`, value);
    await expect(loadTerrainProfile(scope, "link:0")).resolves.toBeUndefined();
    await expect(loadTerrainProfile(scope, "link:16")).resolves.toEqual(value);
  });
});
