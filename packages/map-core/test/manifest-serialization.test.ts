import { describe, expect, it } from "vitest";
import {
  allowedOfflinePackageTransitions,
  assertOfflinePackageManifest,
  createOfflinePackageManifest,
  exportOfflinePackageJson,
  importOfflinePackageJson,
  transitionOfflinePackage,
} from "../src/index.js";
import { datasetFixture, manifestFixture } from "./support.js";

describe("offline package manifest", () => {
  it("moves through the explicit lifecycle and preserves audit history", () => {
    let manifest = manifestFixture();
    manifest = transitionOfflinePackage(manifest, "downloading", {
      occurredAt: "2026-07-14T12:01:00.000Z",
      actorId: "user:operator",
      reason: "Approved download",
    });
    manifest = transitionOfflinePackage(manifest, "ready", {
      occurredAt: "2026-07-14T12:02:00.000Z",
      actorId: "system:downloader",
      reason: "All SHA-256 checksums verified",
    });
    manifest = transitionOfflinePackage(manifest, "stale", {
      occurredAt: "2026-07-15T12:00:00.000Z",
      actorId: "system:catalog",
      reason: "New upstream release discovered",
    });
    expect(manifest.status).toBe("stale");
    expect(manifest.stateHistory).toHaveLength(3);
    expect(allowedOfflinePackageTransitions("stale")).toEqual(["downloading", "removed"]);
    expect(() =>
      transitionOfflinePackage(manifest, "ready", {
        occurredAt: "2026-07-15T12:01:00.000Z",
        actorId: "user:operator",
        reason: "Skip verification",
      }),
    ).toThrow(/cannot transition/);
  });

  it("rejects moving versions, bad checksums, total-size tampering, and invalid timelines", () => {
    expect(() => manifestFixture([datasetFixture({ datasetVersion: "latest" })])).toThrow(
      /concrete upstream version/,
    );
    expect(() => manifestFixture([datasetFixture({ checksumSha256: "A".repeat(64) })])).toThrow(
      /lowercase/,
    );
    const manifest = manifestFixture();
    expect(() => assertOfflinePackageManifest({ ...manifest, totalSizeBytes: 999 })).toThrow(
      /size sum/,
    );
    expect(() =>
      transitionOfflinePackage(manifest, "downloading", {
        occurredAt: "2026-07-14T11:59:59.000Z",
        actorId: "user:operator",
        reason: "Backdated",
      }),
    ).toThrow(/must not precede/);
  });
});

describe("deterministic package JSON", () => {
  it("normalizes dataset order and round trips deterministically", () => {
    const second = datasetFixture({
      providerId: "noaa-ncei",
      datasetId: "noaa-us-climate-normals-1991-2020",
      datasetVersion: "1.0.1-2023-correction",
      layerType: "weather-climate",
      checksumSha256: "b".repeat(64),
      sizeBytes: 2_048,
    });
    const left = manifestFixture([second, datasetFixture()]);
    const right = manifestFixture([datasetFixture(), second]);
    expect(exportOfflinePackageJson(left)).toBe(exportOfflinePackageJson(right));
    const exported = exportOfflinePackageJson(left);
    expect(exportOfflinePackageJson(importOfflinePackageJson(exported))).toBe(exported);
  });

  it("detects manifest tampering", () => {
    const bundle = JSON.parse(exportOfflinePackageJson(manifestFixture())) as Record<
      string,
      unknown
    >;
    const manifest = bundle.manifest as Record<string, unknown>;
    manifest.name = "Tampered name";
    expect(() => importOfflinePackageJson(JSON.stringify(bundle))).toThrow(/integrity mismatch/);
  });

  it("enforces byte, depth, unsafe-key, and polygon safety limits", () => {
    const exported = exportOfflinePackageJson(manifestFixture());
    expect(() => importOfflinePackageJson(exported, { maxBytes: 10 })).toThrow(/byte limit/);
    expect(() => importOfflinePackageJson(exported, { maxDepth: 2 })).toThrow(/nested too deeply/);
    expect(() =>
      importOfflinePackageJson(
        '{"format":"rfstudio-offline-map-package","formatVersion":"1.0.0","__proto__":{},"manifest":{},"integrity":"fnv1a64:0000000000000000"}',
      ),
    ).toThrow(/unsafe object key/);

    const polygonDataset = datasetFixture({
      coverage: {
        type: "polygon",
        rings: [
          [
            { longitude: 0, latitude: 0 },
            { longitude: 1, latitude: 0 },
            { longitude: 1, latitude: 1 },
            { longitude: 0, latitude: 0 },
          ],
        ],
      },
    });
    const polygonExport = exportOfflinePackageJson(manifestFixture([polygonDataset]));
    expect(() => importOfflinePackageJson(polygonExport, { maxPolygonVertices: 3 })).toThrow(
      /maxVertices|import limit/,
    );
  });

  it("rejects duplicate dataset identities", () => {
    expect(() =>
      createOfflinePackageManifest({
        id: "duplicate",
        name: "Duplicate",
        createdAt: "2026-07-14T12:00:00.000Z",
        datasets: [datasetFixture(), datasetFixture({ checksumSha256: "b".repeat(64) })],
      }),
    ).toThrow(/Duplicate manifest dataset/);
  });
});
