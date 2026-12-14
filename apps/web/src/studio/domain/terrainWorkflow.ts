import { haversineDistanceMeters } from "@ayrical-rf/map-core";
import {
  analyzeTerrainProfile,
  type DataProvenance,
  type TerrainProfileAnalysisValue,
} from "@ayrical-rf/rf-core";
import {
  parseTerrainProfilePackage,
  planTerrainPath,
  requireCompleteTerrainProfile,
  type TerrainProfile,
  type TerrainProfilePackage,
  terrainProfileCacheKey,
} from "@ayrical-rf/terrain-core";
import type { PlannedLink, Site } from "../types";
import type { ItmPointToPointInput } from "./itmClient";

export const TERRAIN_TARGET_SPACING_METERS = 100;
export const TERRAIN_MAX_LINK_SAMPLES = 512;

export interface TerrainLinkContext {
  readonly siteA: Site;
  readonly siteB: Site;
  readonly antennaHeightAMetersAgl: number;
  readonly antennaHeightBMetersAgl: number;
  readonly plan: ReturnType<typeof planTerrainPath>;
  readonly cacheKey: string;
}

function requiredAntennaHeights(link: PlannedLink): readonly [number, number] {
  const heights = link.antennaHeightsMetersAgl;
  if (
    !heights ||
    heights.some((height) => typeof height !== "number" || !Number.isFinite(height) || height < 0)
  ) {
    throw new RangeError(
      "Selected RF link is missing valid endpoint antenna mounting heights; structure height is not an RF-height fallback",
    );
  }
  return heights;
}

export function terrainLinkContext(link: PlannedLink, sites: readonly Site[]): TerrainLinkContext {
  const siteA = sites.find(({ id }) => id === link.endpointIds[0]);
  const siteB = sites.find(({ id }) => id === link.endpointIds[1]);
  if (!siteA || !siteB) throw new RangeError("Selected link endpoints are unavailable");
  const [antennaHeightAMetersAgl, antennaHeightBMetersAgl] = requiredAntennaHeights(link);
  const start = { longitude: siteA.coordinates[0], latitude: siteA.coordinates[1] };
  const end = { longitude: siteB.coordinates[0], latitude: siteB.coordinates[1] };
  const pathDistanceMeters = haversineDistanceMeters(start, end);
  const plan = planTerrainPath({
    start,
    end,
    targetSpacingMeters: Math.max(
      TERRAIN_TARGET_SPACING_METERS,
      pathDistanceMeters / (TERRAIN_MAX_LINK_SAMPLES - 1),
    ),
    maxSamples: TERRAIN_MAX_LINK_SAMPLES,
  });
  return {
    siteA,
    siteB,
    antennaHeightAMetersAgl,
    antennaHeightBMetersAgl,
    plan,
    cacheKey: terrainProfileCacheKey(link.id, start, end, plan.spacingMeters),
  };
}

function endpointNear(
  left: { readonly longitude: number; readonly latitude: number },
  right: { readonly longitude: number; readonly latitude: number },
): boolean {
  return (
    Math.abs(left.longitude - right.longitude) <= 1e-6 &&
    Math.abs(left.latitude - right.latitude) <= 1e-6
  );
}

export function importTerrainForLink(
  text: string,
  link: PlannedLink,
  sites: readonly Site[],
): TerrainProfilePackage {
  const value = parseTerrainProfilePackage(text);
  assertTerrainPackageForLink(value, link, sites);
  return value;
}

export function assertTerrainPackageForLink(
  value: TerrainProfilePackage,
  link: PlannedLink,
  sites: readonly Site[],
): void {
  const context = terrainLinkContext(link, sites);
  if (value.profile.linkId !== link.id)
    throw new RangeError("Terrain package belongs to a different RF link");
  if (
    !endpointNear(value.profile.start, context.plan.start) ||
    !endpointNear(value.profile.end, context.plan.end)
  )
    throw new RangeError("Terrain package endpoints do not match the selected RF link");
}

function profileProvenance(value: TerrainProfilePackage): readonly DataProvenance[] {
  const sources = new Map<string, TerrainProfile["samples"][number]["source"]>();
  for (const sample of value.profile.samples) {
    const key = `${sample.source.rasterId ?? "void"}:${sample.source.acquisitionDate ?? "undated"}:${sample.source.resolutionMeters ?? "unknown"}`;
    if (!sources.has(key)) sources.set(key, sample.source);
  }
  return [...sources.entries()].map(([revision, source]) => ({
    sourceId: `${source.providerId}:${revision}`,
    sourceType: "remote-dataset" as const,
    name: source.datasetName,
    version: `${source.serviceVersion}; raster/acquisition/resolution ${revision}`,
    uri: source.endpoint,
    retrievedAt: source.retrievedAt,
    checksum: value.integrity.payloadSha256,
    ...(source.resolutionMeters === null ? {} : { resolutionMeters: source.resolutionMeters }),
    notes: value.profile.cogEvidence
      ? "Original COG base-image cells; exact source ranges are bound by a separate durable evidence digest. Full-file source hashes identify uploaded rasters."
      : "Imported sampled elevations; source-byte replay is unavailable for this legacy package.",
  }));
}

export function analyzeTerrainForLink(
  value: TerrainProfilePackage,
  link: PlannedLink,
  sites: readonly Site[],
): TerrainProfileAnalysisValue {
  return analyzeTerrainResultForLink(value, link, sites).value;
}

export function analyzeTerrainResultForLink(
  value: TerrainProfilePackage,
  link: PlannedLink,
  sites: readonly Site[],
) {
  assertTerrainPackageForLink(value, link, sites);
  const context = terrainLinkContext(link, sites);
  const elevations = requireCompleteTerrainProfile(value.profile);
  return analyzeTerrainProfile({
    frequencyHz: link.frequencyGhz * 1_000_000_000,
    transmitterAntennaHeightMetersAgl: context.antennaHeightAMetersAgl,
    receiverAntennaHeightMetersAgl: context.antennaHeightBMetersAgl,
    profile: value.profile.samples.map((sample, index) => ({
      distanceFromTransmitterMeters: sample.distanceMeters,
      groundElevationMetersAmsl: elevations[index] as number,
    })),
    maximumRecommendedSampleSpacingMeters: TERRAIN_TARGET_SPACING_METERS * 1.05,
    provenance: profileProvenance(value),
  });
}

export function terrainToItmInput(
  value: TerrainProfilePackage,
  link: PlannedLink,
  sites: readonly Site[],
): ItmPointToPointInput {
  assertTerrainPackageForLink(value, link, sites);
  const context = terrainLinkContext(link, sites);
  return {
    txHeightMeters: context.antennaHeightAMetersAgl,
    rxHeightMeters: context.antennaHeightBMetersAgl,
    terrainProfile: {
      spacingMeters: value.profile.spacingMeters,
      elevationsMeters: [...requireCompleteTerrainProfile(value.profile)],
    },
    radioClimate: "continentalTemperate",
    refractivityNUnits: 301,
    frequencyMhz: link.frequencyGhz * 1_000,
    polarization: link.polarization?.toLowerCase() === "horizontal" ? "horizontal" : "vertical",
    relativePermittivity: 15,
    conductivitySPerMeter: 0.005,
    variability: {
      mode: "singleMessage",
      timePercent: 50,
      locationPercent: 50,
      situationPercent: 50,
    },
  };
}
