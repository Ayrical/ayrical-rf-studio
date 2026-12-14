import { describe, expect, it } from "vitest";
import {
  countWebMercatorTiles,
  enumerateWebMercatorTiles,
  estimateRasterGrid,
  estimateTileBytes,
  planDiskQuota,
  WEB_MERCATOR_MAX_LATITUDE,
  webMercatorTileRanges,
} from "../src/index.js";

describe("Web Mercator tiles", () => {
  it("enumerates both sides of an antimeridian crossing without duplicates", () => {
    const box = { type: "bbox" as const, west: 170, south: -10, east: -170, north: 10 };
    const ranges = webMercatorTileRanges(box, 2);
    expect(ranges).toHaveLength(2);
    expect(new Set(ranges.flatMap(({ minX, maxX }) => [minX, maxX]))).toEqual(new Set([0, 3]));
    const tiles = enumerateWebMercatorTiles(box, 2);
    expect(tiles).toHaveLength(countWebMercatorTiles(ranges));
    expect(new Set(tiles.map(({ z, x, y }) => `${z}/${x}/${y}`)).size).toBe(tiles.length);
    expect(enumerateWebMercatorTiles(box, 0)).toEqual([{ z: 0, x: 0, y: 0 }]);
  });

  it("clips polar overlap and rejects boxes wholly outside Web Mercator", () => {
    const ranges = webMercatorTileRanges(
      { type: "bbox", west: -10, south: 80, east: 10, north: 90 },
      3,
    );
    expect(ranges[0]?.minY).toBe(0);
    expect(() =>
      webMercatorTileRanges(
        {
          type: "bbox",
          west: -10,
          south: WEB_MERCATOR_MAX_LATITUDE,
          east: 10,
          north: 90,
        },
        3,
      ),
    ).toThrow(/does not intersect/);
  });

  it("enforces zoom and huge-area enumeration caps before allocation", () => {
    const huge = { type: "bbox" as const, west: -179.9, south: -80, east: 179.9, north: 80 };
    expect(() => webMercatorTileRanges(huge, -1)).toThrow(/zoom/);
    expect(() => webMercatorTileRanges(huge, 25)).toThrow(/zoom/);
    expect(() => enumerateWebMercatorTiles(huge, 18, 100)).toThrow(/above cap/);
    expect(() => enumerateWebMercatorTiles(huge, 1, 5_000_001)).toThrow(/maxTiles/);
  });

  it("keeps every generated tile inside its zoom domain", () => {
    for (let zoom = 0; zoom <= 8; zoom++) {
      const tiles = enumerateWebMercatorTiles(
        { type: "bbox", west: 170, south: -45, east: -160, north: 45 },
        zoom,
      );
      for (const tile of tiles) {
        expect(tile.x).toBeGreaterThanOrEqual(0);
        expect(tile.y).toBeGreaterThanOrEqual(0);
        expect(tile.x).toBeLessThan(2 ** zoom);
        expect(tile.y).toBeLessThan(2 ** zoom);
      }
    }
  });
});

describe("storage estimates", () => {
  it("computes bounded tile estimates and detects unsafe overflow", () => {
    expect(
      estimateTileBytes(10, {
        minimumBytesPerTile: 100,
        expectedBytesPerTile: 200,
        maximumBytesPerTile: 500,
      }),
    ).toMatchObject({ minimumBytes: 1_000, expectedBytes: 2_000, maximumBytes: 5_000 });
    expect(() =>
      estimateTileBytes(Number.MAX_SAFE_INTEGER, {
        minimumBytesPerTile: 1,
        expectedBytesPerTile: 1,
        maximumBytesPerTile: 2,
      }),
    ).toThrow(/safe integer/);
  });

  it("estimates equivalent antimeridian and ordinary raster spans", () => {
    const assumptions = { resolutionMeters: 30, bands: 1, bytesPerSample: 2 };
    const crossing = estimateRasterGrid(
      { type: "bbox", west: 170, south: -5, east: -170, north: 5 },
      assumptions,
    );
    const ordinary = estimateRasterGrid(
      { type: "bbox", west: -10, south: -5, east: 10, north: 5 },
      assumptions,
    );
    expect(crossing.columns).toBe(ordinary.columns);
    expect(crossing.rows).toBe(ordinary.rows);
    expect(crossing.maximumBytes).toBeGreaterThanOrEqual(crossing.expectedBytes);
    expect(crossing.expectedBytes).toBeGreaterThanOrEqual(crossing.minimumBytes);
  });

  it("sizes an Alaska-like raster from its widest edge", () => {
    const box = {
      type: "bbox" as const,
      west: -179.231086,
      south: 51.175092,
      east: -129.9795,
      north: 71.439786,
    };
    const estimate = estimateRasterGrid(box, {
      resolutionMeters: 30,
      bands: 1,
      bytesPerSample: 1,
      minimumCompressionRatio: 1,
      expectedCompressionRatio: 1,
      maximumCompressionRatio: 1,
    });
    const midpointColumns = 87_645;
    const midpointCellCount = midpointColumns * estimate.rows;

    expect(estimate.widthMeters).toBe(3_433_472.2327926047);
    expect(estimate.columns).toBe(114_450);
    expect(estimate.rows).toBe(75_112);
    expect(estimate.cellCount).toBe(8_596_568_400);
    expect(estimate.maximumBytes).toBe(8_596_568_400);
    expect(midpointCellCount).toBe(6_583_191_240);
    // The corrected maximum is 30.5836% larger than the midpoint-based result.
    expect((estimate.maximumBytes - midpointCellCount) / midpointCellCount).toBe(
      0.30583604312852986,
    );
  });

  it("uses the equator as the widest latitude for a crossing raster", () => {
    const estimate = estimateRasterGrid(
      { type: "bbox", west: -10, south: -5, east: 10, north: 15 },
      {
        resolutionMeters: 30,
        bands: 1,
        bytesPerSample: 1,
        minimumCompressionRatio: 1,
        expectedCompressionRatio: 1,
        maximumCompressionRatio: 1,
      },
    );

    expect(estimate.widthMeters).toBe(2_223_901.6046706582);
    expect(estimate.columns).toBe(74_131);
    expect(estimate.rows).toBe(74_131);
    expect(estimate.cellCount).toBe(5_495_405_161);
    expect(estimate.maximumBytes).toBe(5_495_405_161);
  });

  it("keeps local raster sizing effectively unchanged", () => {
    const estimate = estimateRasterGrid(
      { type: "bbox", west: -105.12, south: 39.64, east: -104.82, north: 39.84 },
      {
        resolutionMeters: 30,
        bands: 1,
        bytesPerSample: 1,
        minimumCompressionRatio: 1,
        expectedCompressionRatio: 1,
        maximumCompressionRatio: 1,
      },
    );
    const midpointCellCount = 856 * estimate.rows;

    expect(estimate.widthMeters).toBe(25_688.333553103523);
    expect(estimate.columns).toBe(857);
    expect(estimate.rows).toBe(742);
    expect(estimate.cellCount).toBe(635_894);
    expect(estimate.maximumBytes).toBe(635_894);
    expect(midpointCellCount).toBe(635_152);
    // The conservative edge adds one column, a 0.1168% increase at this local scale.
    expect((estimate.maximumBytes - midpointCellCount) / midpointCellCount).toBe(
      0.0011682242990654205,
    );
  });

  it("plans quota against maximum package sizes and reserve", () => {
    expect(
      planDiskQuota({
        quotaBytes: 10_000,
        usedBytes: 2_000,
        reserveBytes: 1_000,
        packages: [{ maximumBytes: 6_000 }, { maximumBytes: 1_000 }],
      }),
    ).toMatchObject({ fits: true, shortfallBytes: 0, availableAfterReserveBytes: 7_000 });
    expect(
      planDiskQuota({
        quotaBytes: 10_000,
        usedBytes: 2_000,
        reserveBytes: 1_000,
        packages: [{ maximumBytes: 7_001 }],
      }),
    ).toMatchObject({ fits: false, shortfallBytes: 1 });
    expect(() =>
      planDiskQuota({ quotaBytes: 1, usedBytes: 2, reserveBytes: 0, packages: [] }),
    ).toThrow(/usedBytes/);
  });
});
