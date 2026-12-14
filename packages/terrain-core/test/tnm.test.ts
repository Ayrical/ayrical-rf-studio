import { describe, expect, it, vi } from "vitest";
import {
  discoverUsgsTnmElevationProducts,
  USGS_TNMACCESS_PRODUCTS_ENDPOINT,
} from "../src/index.js";

const NOW = "2026-07-14T18:30:00.000Z";

function responseBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    total: 6,
    items: [
      {
        sourceId: "620de4b0d34e6c7e83ba9fde",
        title: "USGS 1/3 Arc Second n40w106 20220216",
        format: "GeoTIFF",
        sizeInBytes: 410_392_672,
        downloadURL:
          "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/historical/n40w106/example.tif",
        lastUpdated: "2023-06-06T23:01:45.121-06:00",
        boundingBox: {
          minX: -106.0005555564,
          maxX: -104.9994444434,
          minY: 38.9994444442,
          maxY: 40.0005555563,
        },
      },
    ],
    ...overrides,
  });
}

describe("USGS TNMAccess discovery", () => {
  it("uses a fixed endpoint and normalizes size, coverage, revision, and provenance", async () => {
    const fetchMock = vi.fn(
      async (_input: string | URL, _init?: RequestInit) => new Response(responseBody()),
    );
    const result = await discoverUsgsTnmElevationProducts(
      {
        minimumLongitude: -105.3,
        minimumLatitude: 39.7,
        maximumLongitude: -105.2,
        maximumLatitude: 39.8,
        dataset: "1/3-arc-second",
        maximumResults: 2,
      },
      { fetch: fetchMock, now: () => NOW },
    );
    const [rawUrl, init] = fetchMock.mock.calls[0] ?? [];
    const url = new URL(String(rawUrl));
    expect(`${url.origin}${url.pathname}`).toBe(USGS_TNMACCESS_PRODUCTS_ENDPOINT);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      datasets: "National Elevation Dataset (NED) 1/3 arc-second",
      bbox: "-105.3,39.7,-105.2,39.8",
      prodFormats: "GeoTIFF",
      max: "2",
    });
    expect(init).toMatchObject({ method: "GET", credentials: "omit", cache: "no-store" });
    expect(result).toMatchObject({
      providerId: "usgs-tnmaccess",
      serviceVersion: "v1",
      totalMatches: 6,
      returnedMatches: 1,
      returnedBytes: 410_392_672,
      products: [
        {
          format: "GeoTIFF",
          sizeBytes: 410_392_672,
          lastUpdated: "2023-06-07T05:01:45.121Z",
        },
      ],
    });
    expect(result.responseSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.warnings.join(" ")).toMatch(/historical revisions/);
  });

  it("rejects unbounded queries and non-allowlisted downloads", async () => {
    const malicious = responseBody({
      total: 1,
      items: [
        {
          sourceId: "bad",
          title: "bad",
          format: "GeoTIFF",
          sizeInBytes: 1,
          downloadURL: "https://example.test/payload.tif",
          lastUpdated: "2026-01-01T00:00:00Z",
          boundingBox: { minX: -106, maxX: -105, minY: 39, maxY: 40 },
        },
      ],
    });
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        { fetch: async () => new Response(malicious) },
      ),
    ).rejects.toThrow(/non-allowlisted/);
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        {
          fetch: async () =>
            new Response(
              responseBody({
                total: 1,
                items: [
                  {
                    sourceId: "bad-path",
                    title: "bad path",
                    format: "GeoTIFF",
                    sizeInBytes: 1,
                    downloadURL: "https://prd-tnm.s3.amazonaws.com/untrusted.tif",
                    lastUpdated: "2026-01-01T00:00:00Z",
                    boundingBox: { minX: -106, maxX: -105, minY: 39, maxY: 40 },
                  },
                ],
              }),
            ),
        },
      ),
    ).rejects.toThrow(/non-allowlisted/);
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.2,
          minimumLatitude: 39.8,
          maximumLongitude: -105.3,
          maximumLatitude: 39.7,
          dataset: "1/3-arc-second",
        },
        { fetch: vi.fn() },
      ),
    ).rejects.toThrow(/positive width/);
  });

  it("fails closed on HTTP, oversized result sets, and malformed items", async () => {
    const input = {
      minimumLongitude: -105.3,
      minimumLatitude: 39.7,
      maximumLongitude: -105.2,
      maximumLatitude: 39.8,
      dataset: "1-arc-second" as const,
      maximumResults: 1,
    };
    await expect(
      discoverUsgsTnmElevationProducts(input, {
        fetch: async () => new Response(null, { status: 503 }),
      }),
    ).rejects.toThrow(/HTTP 503/);
    await expect(
      discoverUsgsTnmElevationProducts(input, {
        fetch: async () => new Response(responseBody({ items: [{}, {}] })),
      }),
    ).rejects.toThrow(/requested safety bound/);
  });

  it("passes cancellation through to fetch and stops an aborted response read", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      controller.abort(new DOMException("Stopped", "AbortError"));
      return new Response(responseBody());
    });
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        { fetch: fetchMock, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects an oversized response from headers before reading its body", async () => {
    let opened = false;
    const response = {
      ok: true,
      status: 200,
      headers: new Headers({ "Content-Length": String(5 * 1024 * 1024 + 1) }),
      body: {
        getReader() {
          opened = true;
          throw new Error("body must not be opened");
        },
      },
    } as unknown as Pick<Response, "ok" | "status" | "body" | "headers">;
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        { fetch: async () => response },
      ),
    ).rejects.toThrow(/5 MiB safety limit/);
    expect(opened).toBe(false);
  });

  it("bounds a streamed response even without Content-Length", async () => {
    const oversized = new Uint8Array(5 * 1024 * 1024 + 1);
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        { fetch: async () => new Response(oversized) },
      ),
    ).rejects.toThrow(/5 MiB safety limit/);
  });

  it("rejects malformed UTF-8 before JSON parsing", async () => {
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        { fetch: async () => new Response(Uint8Array.from([0xff])) },
      ),
    ).rejects.toThrow(/valid UTF-8/);
  });

  it("collapses exact provider duplicates but rejects sourceId reuse", async () => {
    const raw = JSON.parse(responseBody()) as { total: number; items: unknown[] };
    const item = raw.items[0];
    const duplicate = await discoverUsgsTnmElevationProducts(
      {
        minimumLongitude: -105.3,
        minimumLatitude: 39.7,
        maximumLongitude: -105.2,
        maximumLatitude: 39.8,
        dataset: "1/3-arc-second",
      },
      {
        fetch: async () =>
          new Response(JSON.stringify({ total: 2, items: [item, { ...(item as object) }] })),
        now: () => NOW,
      },
    );
    expect(duplicate.products).toHaveLength(1);
    expect(duplicate.warnings.join(" ")).toMatch(/duplicate provider row/);

    const conflicting = {
      ...(item as Record<string, unknown>),
      downloadURL: String((item as Record<string, unknown>).downloadURL).replace(
        "/historical/",
        "/current/",
      ),
    };
    await expect(
      discoverUsgsTnmElevationProducts(
        {
          minimumLongitude: -105.3,
          minimumLatitude: 39.7,
          maximumLongitude: -105.2,
          maximumLatitude: 39.8,
          dataset: "1/3-arc-second",
        },
        {
          fetch: async () => new Response(JSON.stringify({ total: 2, items: [item, conflicting] })),
        },
      ),
    ).rejects.toThrow(/reused a sourceId/);
  });
});
