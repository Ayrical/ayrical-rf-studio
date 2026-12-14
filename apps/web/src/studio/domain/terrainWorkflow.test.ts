import {
  acquireTerrainProfile,
  createTerrainProfilePackage,
  sha256Text,
  type TerrainPointProvider,
} from "@ayrical-rf/terrain-core";
import { describe, expect, it } from "vitest";
import { createDemoProjectView } from "../test/demoProject";
import {
  analyzeTerrainForLink,
  importTerrainForLink,
  terrainLinkContext,
  terrainToItmInput,
} from "./terrainWorkflow";

const NOW = "2026-07-14T16:00:00.000Z";

async function packageForDemo() {
  const view = createDemoProjectView();
  if (!view.link) throw new Error("Expected demo link");
  const context = terrainLinkContext(view.link, view.sites);
  const provider: TerrainPointProvider = {
    id: "fixture",
    async fetchPoint(request) {
      return {
        elevationMeters: 1_800 + Math.sin(request.index / 8) * 20,
        source: {
          providerId: "fixture",
          datasetName: "Fixture DEM",
          serviceVersion: "1",
          endpoint: "https://example.test/dem",
          retrievedAt: NOW,
          rasterId: 7,
          acquisitionDate: "2025-01-01",
          resolutionMeters: 10,
          responseSha256: sha256Text(`fixture:${request.index}`),
        },
      };
    },
  };
  const profile = await acquireTerrainProfile(
    { id: "terrain:fixture", linkId: view.link.id, plan: context.plan },
    provider,
    { now: () => NOW },
  );
  return { view, packageValue: createTerrainProfilePackage(profile) };
}

describe("desktop terrain engineering workflow", () => {
  it("turns a verified selected-link profile into Fresnel and uniform ITM inputs", async () => {
    const { view, packageValue } = await packageForDemo();
    if (!view.link) throw new Error("Expected demo link");
    const analysis = analyzeTerrainForLink(packageValue, view.link, view.sites);
    const itm = terrainToItmInput(packageValue, view.link, view.sites);

    expect(analysis.points).toHaveLength(packageValue.profile.samples.length);
    expect(analysis.pathDistanceMeters).toBeCloseTo(packageValue.profile.pathDistanceMeters, 6);
    expect(itm.terrainProfile.elevationsMeters).toHaveLength(packageValue.profile.samples.length);
    expect(itm.terrainProfile.spacingMeters).toBeCloseTo(packageValue.profile.spacingMeters, 9);
    expect(itm.frequencyMhz).toBe(view.link.frequencyGhz * 1_000);
    expect(itm).toMatchObject({
      radioClimate: "continentalTemperate",
      refractivityNUnits: 301,
      relativePermittivity: 15,
      conductivitySPerMeter: 0.005,
    });
  });

  it("uses endpoint antenna mounting heights and never support-structure heights", async () => {
    const { view, packageValue } = await packageForDemo();
    if (!view.link) throw new Error("Expected demo link");
    const sites = view.sites.map((site, index) => ({
      ...site,
      structureHeightMeters: index === 0 ? 301 : 417,
    }));
    const link = { ...view.link, antennaHeightsMetersAgl: [17, 23] as [number, number] };

    const analysis = analyzeTerrainForLink(packageValue, link, sites);
    const itm = terrainToItmInput(packageValue, link, sites);

    expect(itm.txHeightMeters).toBe(17);
    expect(itm.rxHeightMeters).toBe(23);
    const firstElevation = packageValue.profile.samples[0]?.elevationMeters;
    const lastElevation = packageValue.profile.samples.at(-1)?.elevationMeters;
    if (firstElevation === null || firstElevation === undefined)
      throw new Error("test profile is missing the first endpoint elevation");
    if (lastElevation === null || lastElevation === undefined)
      throw new Error("test profile is missing the last endpoint elevation");
    expect(analysis.transmitterElevationMetersAmsl).toBeCloseTo(firstElevation + 17, 9);
    expect(analysis.receiverElevationMetersAmsl).toBeCloseTo(lastElevation + 23, 9);
  });

  it("fails loudly when RF endpoint antenna heights are unavailable", async () => {
    const { view, packageValue } = await packageForDemo();
    if (!view.link) throw new Error("Expected demo link");
    const { antennaHeightsMetersAgl: _missing, ...link } = view.link;

    expect(() => analyzeTerrainForLink(packageValue, link, view.sites)).toThrow(
      /missing valid endpoint antenna mounting heights/u,
    );
    expect(() => terrainToItmInput(packageValue, link, view.sites)).toThrow(
      /missing valid endpoint antenna mounting heights/u,
    );
  });

  it("accepts only checksum-valid packages for the exact selected link and endpoints", async () => {
    const { view, packageValue } = await packageForDemo();
    const link = view.link;
    if (!link) throw new Error("Expected demo link");
    const serialized = JSON.stringify(packageValue);
    expect(importTerrainForLink(serialized, link, view.sites)).toEqual(packageValue);

    expect(() =>
      importTerrainForLink(serialized, { ...link, id: "link:other" }, view.sites),
    ).toThrow(/different RF link/);

    const tampered = serialized.replace("1800", "9999");
    expect(() => importTerrainForLink(tampered, link, view.sites)).toThrow(/checksum/);
  });

  it("revalidates the terrain package identity at analysis and ITM invocation time", async () => {
    const { view, packageValue } = await packageForDemo();
    const link = view.link;
    if (!link) throw new Error("Expected demo link");
    const otherLink = { ...link, id: "link:other", frequencyGhz: 23 };

    expect(() => analyzeTerrainForLink(packageValue, otherLink, view.sites)).toThrow(
      /different RF link/,
    );
    expect(() => terrainToItmInput(packageValue, otherLink, view.sites)).toThrow(
      /different RF link/,
    );
  });
});
