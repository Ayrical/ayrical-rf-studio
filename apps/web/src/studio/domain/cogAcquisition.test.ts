// @vitest-environment node
import { readFile } from "node:fs/promises";
import { canonicalJsonStringify, sha256Hex } from "@ayrical-rf/import-core";
import {
  createTerrainProfilePackage,
  type ProjectCogSource,
  planTerrainPath,
} from "@ayrical-rf/terrain-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireCogTerrain, replayCogEvidence } from "./cogAcquisition";
import { persistTerrainProfile, readCogRange } from "./terrainPersistence";

const scope = { projectId: "cloud-project", userId: "alice" };
const now = "2026-09-21T00:00:00.000Z";
async function fixture(name = "geographic-area") {
  return new Uint8Array(
    await readFile(
      new URL(`../../../../../packages/terrain-core/test/fixtures/${name}.tif`, import.meta.url),
    ),
  );
}
function source(bytes: Uint8Array): ProjectCogSource {
  return {
    kind: "project-cog-v1",
    projectId: scope.projectId,
    sha256: sha256Hex(bytes),
    byteSize: bytes.length,
    name: "independent DEM fixture",
    surface: "terrain",
    retrievedAt: now,
    release: "fixture-v1",
    vertical: { crs: 5703, units: "metre", basis: "tiff" },
  };
}
const plan = (end = -96.9965, latitude = 34.9995) =>
  planTerrainPath({
    start: { longitude: -96.9995, latitude },
    end: { longitude: end, latitude },
    targetSpacingMeters: 100,
  });
function storage(initial: Uint8Array[]) {
  const blobs = new Map(initial.map((b) => [sha256Hex(b), b]));
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const sha = String(input).split("/").at(-1)!;
    const headers = new Headers(init?.headers);
    expect(headers.get("X-RFStudio-Expected-User")).toBe(scope.userId);
    if (init?.method === "PUT") {
      const bytes = new Uint8Array(init.body as ArrayBuffer);
      expect(sha256Hex(bytes)).toBe(sha);
      blobs.set(sha, bytes);
      return Response.json({ sha256: sha });
    }
    const bytes = blobs.get(sha);
    if (!bytes) return new Response(null, { status: 404 });
    const range = headers.get("range");
    if (range) {
      expect(headers.get("if-match")).toBe(`"${sha}"`);
      const [, start, end] = range.match(/bytes=(\d+)-(\d+)/)!;
      return new Response(bytes.slice(Number(start), Number(end) + 1), {
        status: 206,
        headers: {
          etag: `"${sha}"`,
          "content-range": `bytes ${start}-${end}/${bytes.length}`,
          "content-length": String(Number(end) - Number(start) + 1),
        },
      });
    }
    return new Response(bytes.slice(), { headers: { "content-length": String(bytes.length) } });
  });
  vi.stubGlobal("fetch", fetcher);
  return { blobs, fetcher };
}
afterEach(() => vi.unstubAllGlobals());
describe("bounded browser COG evidence", () => {
  it("replays exact source bytes after cache eviction without accessing the original raster", async () => {
    const bytes = await fixture();
    const { blobs, fetcher } = storage([bytes]);
    const s = source(bytes);
    const { terrain, evidenceBytes } = await acquireCogTerrain(scope, "link", plan(), [s]);
    expect(terrain.profile.samples.map((s) => s.elevationMeters)).toEqual([0, 1, 2, 3]);
    expect(terrain.profile.samples[0]?.source.responseSha256).toBe(s.sha256);
    expect(terrain.profile.cogEvidence?.sha256).not.toBe(s.sha256);
    await persistTerrainProfile(scope, "key", terrain, evidenceBytes);
    blobs.delete(s.sha256);
    fetcher.mockClear();
    await expect(replayCogEvidence(scope, terrain)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(terrain.profile.cogEvidence!.sha256);
  });
  it("acquires across a tile boundary from one declared release and replays both tiles", async () => {
    const first = await fixture();
    const second = first.slice();
    const data = new DataView(second.buffer);
    const count = data.getUint16(8, true);
    let pixelOffset = 0;
    for (let i = 0; i < count; i++) {
      const entry = 10 + i * 12;
      const tag = data.getUint16(entry, true);
      const offset = data.getUint32(entry + 8, true);
      if (tag === 33922) data.setFloat64(offset + 24, -96.996, true);
      if (tag === 273) pixelOffset = offset;
    }
    for (let i = 0; i < 16; i++)
      if (i !== 5)
        data.setFloat32(
          pixelOffset + i * 4,
          data.getFloat32(pixelOffset + i * 4, true) + 1000,
          true,
        );
    storage([first, second]);
    const result = await acquireCogTerrain(scope, "link", plan(-96.9925), [
      source(first),
      { ...source(second), name: "second tile" },
    ]);
    expect(result.terrain.profile.diagnostics.complete).toBe(true);
    expect(new Set(result.terrain.profile.samples.map((s) => s.source.responseSha256)).size).toBe(
      2,
    );
    expect(result.terrain.profile.samples[0]?.elevationMeters).toBe(0);
    expect(result.terrain.profile.samples.at(-1)?.elevationMeters).toBe(1003);
    await expect(
      replayCogEvidence(scope, result.terrain, undefined, result.evidenceBytes),
    ).resolves.toBeUndefined();
  });
  it("reads actual tile ranges instead of downloading the full tiled COG", async () => {
    const bytes = await fixture("browser-cog");
    const { fetcher } = storage([bytes]);
    const result = await acquireCogTerrain(scope, "link", plan(-96.9795), [source(bytes)]);
    const samples = result.terrain.profile.samples;
    expect(samples[0]?.elevationMeters).toBe(1500);
    expect(samples.at(-1)?.elevationMeters).toBe(1520);
    for (const sample of samples)
      expect(sample.elevationMeters).toBe(
        1500 + (sample.source.raster?.column ?? 0) + 100 * (sample.source.raster?.row ?? 0),
      );
    const ranges = fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get("range"));
    expect(ranges.every((range) => range !== null)).toBe(true);
    const bundle = JSON.parse(new TextDecoder().decode(result.evidenceBytes));
    expect(
      bundle.ranges.reduce(
        (sum: number, range: { base64: string }) => sum + atob(range.base64).length,
        0,
      ),
    ).toBeLessThan(bytes.length);
    await expect(
      replayCogEvidence(scope, result.terrain, undefined, result.evidenceBytes),
    ).resolves.toBeUndefined();
  });
  it("rejects tampered samples even when the attacker recomputes the portable package digest", async () => {
    const bytes = await fixture();
    storage([bytes]);
    const { terrain, evidenceBytes } = await acquireCogTerrain(scope, "link", plan(), [
      source(bytes),
    ]);
    const changed = createTerrainProfilePackage({
      ...terrain.profile,
      samples: terrain.profile.samples.map((s, i) =>
        i === 1 ? { ...s, elevationMeters: 999 } : s,
      ),
    });
    await expect(replayCogEvidence(scope, changed, undefined, evidenceBytes)).rejects.toThrow(
      "disagrees",
    );
  });
  it("rejects missing byte evidence even with a recomputed manifest hash", async () => {
    const bytes = await fixture();
    storage([bytes]);
    const { terrain, evidenceBytes } = await acquireCogTerrain(scope, "link", plan(), [
      source(bytes),
    ]);
    const bundle = JSON.parse(new TextDecoder().decode(evidenceBytes));
    bundle.ranges = [];
    const altered = new TextEncoder().encode(canonicalJsonStringify(bundle));
    const changed = createTerrainProfilePackage({
      ...terrain.profile,
      cogEvidence: {
        ...terrain.profile.cogEvidence!,
        sha256: sha256Hex(altered),
        byteSize: altered.length,
      },
    });
    await expect(replayCogEvidence(scope, changed, undefined, altered)).rejects.toThrow();
  });
  it("preserves voids and uncovered endpoints rather than inventing zero elevations", async () => {
    const bytes = await fixture();
    storage([bytes]);
    const missing = await acquireCogTerrain(scope, "link", plan(-96.9945, 34.9985), [
      source(bytes),
    ]);
    expect(missing.terrain.profile.diagnostics.complete).toBe(false);
    expect(missing.terrain.profile.samples.at(-1)?.elevationMeters).toBeNull();
    expect(missing.terrain.profile.samples.some((s) => s.source.raster?.status === "nodata")).toBe(
      true,
    );
  });
  it.each([
    "nad83",
    "feet",
    "unknown-vertical",
    "oversized",
  ])("refuses unsupported %s without a terrain result", async (name) => {
    const bytes = await fixture(name);
    storage([bytes]);
    await expect(acquireCogTerrain(scope, "link", plan(), [source(bytes)])).rejects.toThrow();
  });
  it.each([200, 206, 412])("refuses changed/malformed range responses (%s)", async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array(8), {
            status,
            headers: { etag: '"wrong"', "content-range": "bytes 0-7/8", "content-length": "8" },
          }),
      ),
    );
    await expect(
      readCogRange(scope, { sha256: "a".repeat(64), byteSize: 8 }, 0, 8),
    ).rejects.toThrow("exact requested");
  });
  it("cancels before acquisition and rejects cross-project source descriptors", async () => {
    const bytes = await fixture();
    storage([bytes]);
    const s = source(bytes);
    await expect(
      acquireCogTerrain(scope, "link", plan(), [{ ...s, projectId: "another" }]),
    ).rejects.toThrow("another project");
    const controller = new AbortController();
    controller.abort();
    await expect(
      acquireCogTerrain(scope, "link", plan(), [s], { signal: controller.signal }),
    ).rejects.toThrow();
  });
});
