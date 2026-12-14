import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  createTerrainProfilePackage,
  extractGeoTiffTerrainProfile,
  parseTerrainProfilePackage,
  requireCompleteTerrainProfile,
  serializeTerrainProfilePackage,
  TERRAIN_GEOTIFF_MAX_BYTES,
} from "../src/index.js";

const now = "2026-09-04T00:00:00.000Z";
async function request(name = "geographic-area") {
  return {
    id: "fixture-profile",
    linkId: "fixture-link",
    datasetName: "independent 4x4 fixture",
    retrievedAt: now,
    expectedVerticalCrs: 5703 as const,
    bytes: new Uint8Array(await readFile(new URL(`./fixtures/${name}.tif`, import.meta.url))),
    start: { longitude: -96.9995, latitude: 34.9995 },
    end: { longitude: -96.9965, latitude: 34.9995 },
    targetSpacingMeters: 100,
  };
}
const extract = async (name: string) =>
  extractGeoTiffTerrainProfile(await request(name), { now: () => now });

describe("offline GeoTIFF terrain extraction", () => {
  it.each([
    "geographic-area",
    "geographic-deflate",
    "geographic-shifted-tiepoint",
  ])("extracts known elevations and pixel provenance from independently generated %s bytes", async (name) => {
    const profile = await extract(name);
    expect(profile.samples.map((s) => s.elevationMeters)).toEqual([0, 1, 2, 3]);
    expect(profile.samples.map((s) => s.source.raster?.column)).toEqual([0, 1, 2, 3]);
    expect(profile.diagnostics.complete).toBe(true);
    expect(profile.samples[0]?.source.raster).toMatchObject({
      horizontalCrs: 4326,
      verticalCrs: 5703,
      verticalUnits: "metre",
      row: 0,
      datumPolicy: "preserve-source-no-transformation",
      resampling: "nearest-neighbor",
    });
    expect(
      parseTerrainProfilePackage(
        serializeTerrainProfilePackage(createTerrainProfilePackage(profile)),
      ).profile,
    ).toEqual(profile);
  });
  it("distinguishes point centers from area corners", async () => {
    const input = await request("geographic-point");
    const profile = await extractGeoTiffTerrainProfile({
      ...input,
      start: { longitude: -96.9994, latitude: 34.9999 },
      end: { longitude: -96.9974, latitude: 34.9999 },
    });
    expect(profile.samples.map((s) => s.elevationMeters)).toEqual([1, 2, 3]);
    expect(profile.samples[0]?.source.raster?.rasterType).toBe("pixel-is-point");
  });
  it.each([
    "geographic-area",
    "geographic-nan-void",
    "geographic-fractional-void",
  ])("keeps %s voids and blocks engineering conversion", async (name) => {
    const input = await request(name);
    const profile = await extractGeoTiffTerrainProfile({
      ...input,
      start: { longitude: -96.9995, latitude: 34.9985 },
      end: { longitude: -96.9965, latitude: 34.9985 },
    });
    expect(profile.samples.map((s) => s.elevationMeters)).toEqual([100, null, 102, 103]);
    expect(profile.samples[1]?.source.raster?.status).toBe("nodata");
    expect(profile.diagnostics.missingSampleCount).toBe(1);
    expect(() => requireCompleteTerrainProfile(profile)).toThrow(/missing/);
    expect(() => createTerrainProfilePackage(profile)).not.toThrow();
  });
  it("records out-of-bounds samples as missing instead of clamping to an edge", async () => {
    const input = await request();
    const profile = await extractGeoTiffTerrainProfile({
      ...input,
      end: { longitude: -96.9945, latitude: 34.9995 },
    });
    expect(profile.samples.at(-1)?.elevationMeters).toBeNull();
    expect(profile.samples.at(-1)?.source.raster).toMatchObject({
      status: "outside-coverage",
      column: null,
      row: null,
    });
    expect(() => requireCompleteTerrainProfile(profile)).toThrow(/missing/);
  });
  it.each([
    ["nad83", /WGS84/],
    ["unknown-vertical", /vertical CRS/],
    ["feet", /metre units/],
    ["oversized", /pixels/],
  ])("rejects unsupported %s instead of silently assuming compatible coordinates", async (name, message) => {
    await expect(extract(name as string)).rejects.toThrow(message as RegExp);
  });
  it("rejects a caller's wrong datum and source checksum", async () => {
    const input = await request();
    await expect(
      extractGeoTiffTerrainProfile({ ...input, expectedVerticalCrs: 5773 }),
    ).rejects.toThrow(/vertical CRS/);
    await expect(
      extractGeoTiffTerrainProfile({ ...input, expectedSha256: "0".repeat(64) }),
    ).rejects.toThrow(/checksum/);
  });
  it("bounds bytes and sampling work, and honors cancellation before parsing", async () => {
    const input = await request();
    await expect(
      extractGeoTiffTerrainProfile({
        ...input,
        bytes: new Uint8Array(TERRAIN_GEOTIFF_MAX_BYTES + 1),
      }),
    ).rejects.toThrow(/bytes/);
    await expect(
      extractGeoTiffTerrainProfile({ ...input, targetSpacingMeters: 10, maxSamples: 3 }),
    ).rejects.toThrow(/sample limit/);
    await expect(
      extractGeoTiffTerrainProfile(input, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
  });
  it("checks raster provenance when packages are created, not just when extracting", async () => {
    const profile = await extract("geographic-area");
    const damaged = structuredClone(profile);
    const damagedRaster = damaged.samples[0]?.source.raster;
    if (!damagedRaster) throw new Error("fixture raster missing");
    Object.assign(damagedRaster, { verticalCrs: 32767 });
    expect(() => createTerrainProfilePackage(damaged)).toThrow(/CRS/);
    Object.assign(damagedRaster, { verticalCrs: 5773 });
    expect(() => createTerrainProfilePackage(damaged)).toThrow(/mix raster vertical datums/);
    const badPixel = structuredClone(profile);
    const badRaster = badPixel.samples[0]?.source.raster;
    if (!badRaster) throw new Error("fixture raster missing");
    Object.assign(badRaster, { column: 4 });
    expect(() => createTerrainProfilePackage(badPixel)).toThrow(/dimensions/);
  });
});
