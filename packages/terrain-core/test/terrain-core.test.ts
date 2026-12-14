import { EARTH_MEAN_RADIUS_METERS, sphericalGeodesic } from "@ayrical-rf/map-core";
import { describe, expect, it, vi } from "vitest";
import {
  acquireTerrainProfile,
  createTerrainProfilePackage,
  createUsgsEpqsProvider,
  parseTerrainProfilePackage,
  planTerrainPath,
  requireCompleteTerrainProfile,
  resampleTerrainPoints,
  serializeTerrainProfilePackage,
  sha256Text,
  type TerrainCacheStorage,
  type TerrainPointProvider,
  TerrainProfileCache,
  terrainProfileCacheKey,
  USGS_EPQS_ENDPOINT,
} from "../src/index.js";

const start = { longitude: -105.2372, latitude: 39.7321 };
const end = { longitude: -105.2272, latitude: 39.7421 };
const NOW = "2026-07-14T16:00:00.000Z";

function source(index = 1) {
  return {
    providerId: "test",
    datasetName: "Test terrain",
    serviceVersion: "test-1",
    endpoint: "https://example.test/terrain",
    retrievedAt: NOW,
    rasterId: index,
    acquisitionDate: "2024-01-01",
    resolutionMeters: 10,
    responseSha256: sha256Text(`sample:${index}`),
  };
}

function provider(missingIndex?: number): TerrainPointProvider {
  return {
    id: "test",
    async fetchPoint(request) {
      return {
        elevationMeters: request.index === missingIndex ? null : 100 + request.index,
        source: source(request.index),
      };
    },
  };
}

class MemoryStorage implements TerrainCacheStorage {
  readonly values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

describe("terrain path planning", () => {
  it("fits both endpoints with uniform bounded sampling", () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 200 });
    expect(plan.samples.length).toBeGreaterThan(3);
    expect(plan.samples[0]).toMatchObject({ index: 0, distanceMeters: 0, position: start });
    expect(plan.samples.at(-1)?.position.longitude).toBeCloseTo(end.longitude, 10);
    expect(plan.samples.at(-1)?.position.latitude).toBeCloseTo(end.latitude, 10);
    expect(plan.samples.at(-1)?.distanceMeters).toBeCloseTo(plan.pathDistanceMeters, 8);
    const intervals = plan.samples
      .slice(1)
      .map((sample, index) => sample.distanceMeters - (plan.samples[index]?.distanceMeters ?? 0));
    expect(Math.max(...intervals) - Math.min(...intervals)).toBeLessThan(1e-8);
  });

  it.each([
    ["long high-latitude", { longitude: -4, latitude: 60 }, { longitude: 4, latitude: 60 }],
    ["long oblique", { longitude: -110, latitude: 36 }, { longitude: -106, latitude: 39 }],
    ["antimeridian eastbound", { longitude: 179, latitude: 52 }, { longitude: -177, latitude: 53 }],
    ["antimeridian oblique", { longitude: -179, latitude: -18 }, { longitude: 178, latitude: -15 }],
  ])("keeps %s samples on the great circle with exact cumulative distances", (_name, from, to) => {
    const plan = planTerrainPath({ start: from, end: to, targetSpacingMeters: 10_000 });
    const full = sphericalGeodesic(from, to);
    const initialBearing = (full.initialBearingDegrees as number) * (Math.PI / 180);

    for (const sample of plan.samples) {
      const prefix = sphericalGeodesic(from, sample.position);
      const bearing =
        (prefix.initialBearingDegrees ?? full.initialBearingDegrees ?? 0) * (Math.PI / 180);
      const crossTrackMeters =
        Math.asin(Math.sin(prefix.centralAngleRadians) * Math.sin(bearing - initialBearing)) *
        EARTH_MEAN_RADIUS_METERS;
      expect(Math.abs(crossTrackMeters)).toBeLessThan(0.001);
      expect(prefix.distanceMeters).toBeCloseTo(sample.distanceMeters, 5);
    }
    expect(plan.pathDistanceMeters).toBeCloseTo(full.distanceMeters, 8);
  });

  it.each([
    { targetSpacingMeters: 0 },
    { targetSpacingMeters: 20, maxSamples: 3 },
    { targetSpacingMeters: 100, maxPathDistanceMeters: 100 },
  ])("rejects unbounded or impossible plans %#", (options) => {
    expect(() => planTerrainPath({ start, end, ...options })).toThrow();
  });
});

describe("provider-neutral acquisition", () => {
  it("reports progress and preserves order under concurrent completion", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 300 });
    const progress = vi.fn();
    const profile = await acquireTerrainProfile(
      { id: "profile:test", linkId: "link:test", plan },
      provider(),
      { concurrency: 4, now: () => NOW, onProgress: progress },
    );
    expect(profile.samples.map(({ index }) => index)).toEqual(
      Array.from({ length: plan.samples.length }, (_, index) => index),
    );
    expect(profile.diagnostics).toMatchObject({ complete: true, missingSampleCount: 0 });
    expect(progress).toHaveBeenCalledTimes(plan.samples.length);
    expect(requireCompleteTerrainProfile(profile)).toHaveLength(plan.samples.length);
  });

  it("retries transient failures and is cancellation friendly", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 500 });
    let calls = 0;
    const flaky: TerrainPointProvider = {
      id: "flaky",
      async fetchPoint(request) {
        calls += 1;
        if (request.index === 0 && calls === 1) throw new Error("temporary");
        return { elevationMeters: 100, source: source(request.index) };
      },
    };
    const result = await acquireTerrainProfile(
      { id: "profile:retry", linkId: "link:test", plan },
      flaky,
      { retries: 1, wait: async () => undefined, now: () => NOW },
    );
    expect(result.diagnostics.complete).toBe(true);
    expect(calls).toBe(plan.samples.length + 1);

    const controller = new AbortController();
    controller.abort();
    await expect(
      acquireTerrainProfile({ id: "profile:cancel", linkId: "link:test", plan }, provider(), {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("detects contiguous voids and blocks calculation conversion", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 400 });
    const profile = await acquireTerrainProfile(
      { id: "profile:void", linkId: "link:test", plan },
      provider(1),
      { now: () => NOW },
    );
    expect(profile.diagnostics).toMatchObject({
      complete: false,
      missingSampleCount: 1,
      coverageGaps: [{ startIndex: 1, endIndex: 1 }],
    });
    expect(() => requireCompleteTerrainProfile(profile)).toThrow(/cannot drive engineering/);
  });

  it("rejects request timeouts outside the bounded safety range", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 500 });
    await expect(
      acquireTerrainProfile({ id: "profile:timeout", linkId: "link:test", plan }, provider(), {
        requestTimeoutMs: 999,
      }),
    ).rejects.toThrow(/between 1000 and 60000/);
  });

  it("enforces request timeouts when a provider ignores cancellation", async () => {
    vi.useFakeTimers();
    try {
      const plan = planTerrainPath({ start, end, targetSpacingMeters: 500 });
      const stalled: TerrainPointProvider = {
        id: "stalled",
        fetchPoint: async () => new Promise(() => undefined),
      };
      const acquisition = acquireTerrainProfile(
        { id: "profile:timeout", linkId: "link:test", plan },
        stalled,
        { retries: 0, requestTimeoutMs: 1_000 },
      );
      const rejection = expect(acquisition).rejects.toThrow(/timed out after 1000 ms/);
      await vi.advanceTimersByTimeAsync(1_000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels promptly when a provider ignores cancellation", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 500 });
    const stalled: TerrainPointProvider = {
      id: "stalled",
      fetchPoint: async () => new Promise(() => undefined),
    };
    const controller = new AbortController();
    const acquisition = acquireTerrainProfile(
      { id: "profile:cancel-stalled", linkId: "link:test", plan },
      stalled,
      { retries: 0, signal: controller.signal },
    );
    controller.abort();
    await expect(acquisition).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("bounded terrain resampling", () => {
  it("fits an irregular profile to a uniform grid and retains source brackets", () => {
    const result = resampleTerrainPoints(
      [
        { distanceMeters: 0, elevationMeters: 100 },
        { distanceMeters: 300, elevationMeters: 130 },
        { distanceMeters: 1_000, elevationMeters: 200 },
      ],
      { targetSpacingMeters: 250 },
    );
    expect(result).toMatchObject({ pathDistanceMeters: 1_000, spacingMeters: 250 });
    expect(result.points.map(({ distanceMeters }) => distanceMeters)).toEqual([
      0, 250, 500, 750, 1_000,
    ]);
    expect(result.points[1]).toMatchObject({ elevationMeters: 125, sourcePointIndexes: [0, 1] });
    expect(result.points[2]).toMatchObject({ elevationMeters: 150, sourcePointIndexes: [1, 2] });
  });

  it("never fills across a source void", () => {
    const result = resampleTerrainPoints(
      [
        { distanceMeters: 0, elevationMeters: 100 },
        { distanceMeters: 500, elevationMeters: null },
        { distanceMeters: 1_000, elevationMeters: 200 },
      ],
      { targetSpacingMeters: 250 },
    );
    expect(result.points.map(({ elevationMeters }) => elevationMeters)).toEqual([
      100,
      null,
      null,
      null,
      200,
    ]);
    expect(result.missingSampleCount).toBe(3);
  });

  it.each([
    {
      points: [
        { distanceMeters: 1, elevationMeters: 1 },
        { distanceMeters: 2, elevationMeters: 2 },
      ],
    },
    {
      points: [
        { distanceMeters: 0, elevationMeters: 1 },
        { distanceMeters: 0, elevationMeters: 2 },
      ],
    },
    {
      points: [
        { distanceMeters: 0, elevationMeters: 1 },
        { distanceMeters: 2, elevationMeters: Number.NaN },
      ],
    },
  ])("rejects malformed input %#", ({ points }) => {
    expect(() => resampleTerrainPoints(points, { targetSpacingMeters: 1 })).toThrow();
  });
});

describe("USGS EPQS adapter", () => {
  it("uses only the fixed allowlisted endpoint and preserves exact response provenance", async () => {
    const calls: Array<[string | URL, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push([url, init]);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            value: "2222.997802734",
            rasterId: 85567,
            resolution: 1,
            attributes: { AcquisitionDate: "2/6/2021" },
          }),
      };
    });
    const adapter = createUsgsEpqsProvider({ fetch: fetchMock, now: () => NOW });
    const result = await adapter.fetchPoint(
      { index: 0, distanceMeters: 0, position: start },
      { attempt: 0 },
    );
    const [rawUrl, init] = calls[0] ?? [];
    const url = new URL(String(rawUrl));
    expect(`${url.origin}${url.pathname}`).toBe(USGS_EPQS_ENDPOINT);
    expect([...url.searchParams.keys()].sort()).toEqual(["includeDate", "units", "wkid", "x", "y"]);
    expect(init).toMatchObject({ method: "GET", credentials: "omit", cache: "no-store" });
    expect(result).toMatchObject({
      elevationMeters: 2222.997802734,
      source: {
        rasterId: 85567,
        resolutionMeters: 1,
        acquisitionDate: "2/6/2021",
        retrievedAt: NOW,
      },
    });
    expect(result.source.responseSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    { ok: false, status: 503, body: "" },
    { ok: true, status: 200, body: "{" },
    {
      ok: true,
      status: 200,
      body: JSON.stringify({ value: "1", rasterId: -1, resolution: 1, attributes: {} }),
    },
    { ok: true, status: 200, body: "x".repeat(65 * 1024) },
  ])("rejects adversarial upstream response %#", async ({ ok, status, body }) => {
    const adapter = createUsgsEpqsProvider({
      fetch: async () => ({ ok, status, text: async () => body }),
      now: () => NOW,
    });
    await expect(
      adapter.fetchPoint({ index: 0, distanceMeters: 0, position: start }, { attempt: 0 }),
    ).rejects.toThrow();
  });
});

describe("deterministic terrain package and cache", () => {
  it("uses standard SHA-256 test vectors", () => {
    expect(sha256Text("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Text("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
  it("round trips, detects tampering, and is byte deterministic", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 300 });
    const profile = await acquireTerrainProfile(
      { id: "profile:package", linkId: "link:test", plan },
      provider(),
      { now: () => NOW },
    );
    const packageValue = createTerrainProfilePackage(profile);
    const first = serializeTerrainProfilePackage(packageValue);
    const second = serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
    expect(first).toBe(second);
    expect(parseTerrainProfilePackage(first)).toEqual(packageValue);

    const tampered = first.replace("100", "999");
    expect(() => parseTerrainProfilePackage(tampered)).toThrow(/checksum/);
    expect(() => parseTerrainProfilePackage("x".repeat(5 * 1024 * 1024 + 1))).toThrow(/5 MiB/);
  });

  it("reuses verified packages offline and enforces explicit quotas", async () => {
    const plan = planTerrainPath({ start, end, targetSpacingMeters: 500 });
    const profile = await acquireTerrainProfile(
      { id: "profile:cache", linkId: "link:test", plan },
      provider(),
      { now: () => NOW },
    );
    const value = createTerrainProfilePackage(profile);
    const storage = new MemoryStorage();
    const cache = new TerrainProfileCache(storage, 64 * 1024);
    const key = terrainProfileCacheKey("link:test", start, end, plan.spacingMeters);
    cache.put(key, value, NOW);
    expect(cache.get(key)).toEqual(value);
    expect(cache.summary()).toMatchObject({ entries: [{ key, linkId: "link:test" }] });
    cache.remove(key);
    expect(cache.get(key)).toBeUndefined();

    const tiny = new TerrainProfileCache(new MemoryStorage(), 64 * 1024);
    const baseSample = profile.samples[0];
    if (!baseSample) throw new Error("Expected terrain sample");
    const hugeProfile = {
      ...profile,
      samples: Array.from({ length: 600 }, (_, index) => ({
        ...baseSample,
        index,
        distanceMeters: index,
        elevationMeters: index,
        position: index === 0 ? start : index === 599 ? end : baseSample.position,
      })),
    };
    const hugeValue = createTerrainProfilePackage({
      ...hugeProfile,
      pathDistanceMeters: 599,
      spacingMeters: 1,
      diagnostics: { complete: true, missingSampleCount: 0, coverageGaps: [], warnings: [] },
    });
    expect(() => tiny.put("too-large", hugeValue, NOW)).toThrow(/quota/);
  });
});
