import {
  acquireTerrainProfile,
  createTerrainProfilePackage,
  createUsgsEpqsProvider,
  type ProjectCogSource,
  sha256Text,
  type TerrainAcquisitionOptions,
  type TerrainPathPlan,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import { acquireCogTerrain } from "./cogAcquisition";
import type { TerrainScope } from "./terrainPersistence";

export interface LinkTerrainAcquisition {
  readonly terrain: TerrainProfilePackage;
  /** COG range evidence to store before the profile is trusted; absent for sampled services. */
  readonly evidenceBytes?: Uint8Array;
}

/**
 * How the profile tray acquires a selected link's terrain profile (#542). The server workspace
 * samples uploaded project COG sources; the local workspace samples USGS EPQS directly.
 */
export interface LinkTerrainProvider {
  readonly id: string;
  /** Button label; also used in retry guidance ("Use <label> to retry"). */
  readonly actionLabel: string;
  readonly actionTitle?: string;
  /** False when acquisition cannot start yet (for example, no COG source is selected). */
  readonly ready: boolean;
  readonly progressMessage: string;
  cachedMessage(sampleCount: number): string;
  acquire(
    scope: TerrainScope,
    linkId: string,
    plan: TerrainPathPlan,
    options: TerrainAcquisitionOptions,
  ): Promise<LinkTerrainAcquisition>;
}

/** Samples uploaded, digest-verified project COG sources through authenticated byte ranges. */
export function cogTerrainProvider(sources: readonly ProjectCogSource[]): LinkTerrainProvider {
  return {
    id: "project-cog-range",
    actionLabel: "Acquire COG",
    ready: sources.length > 0,
    progressMessage: "Reading verified COG ranges and original elevation cells…",
    cachedMessage: (count) =>
      `Cached ${count} verified terrain samples with durable source evidence.`,
    acquire: (scope, linkId, plan, options) =>
      acquireCogTerrain(scope, linkId, plan, sources, options),
  };
}

type EpqsFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Samples the path from the USGS Elevation Point Query Service, straight from the browser (EPQS
 * answers with `Access-Control-Allow-Origin: *`). The request builder, response bounds,
 * per-sample provenance and package hashing are terrain-core's, shared with the CLI's terrain
 * acquire command. EPQS covers the United States; a path with any void or uncovered sample is
 * refused, as the CLI refuses it, so no incomplete profile is recorded.
 */
export function usgsEpqsTerrainProvider(
  options: { readonly fetch?: EpqsFetch; readonly now?: () => string } = {},
): LinkTerrainProvider {
  const fetch: EpqsFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ? { now: options.now } : {};
  return {
    id: "usgs-epqs",
    actionLabel: "Acquire USGS",
    actionTitle:
      "Sample this path from USGS 3DEP elevations (United States). Sends the path's coordinates to the USGS Elevation Point Query Service.",
    ready: true,
    progressMessage: "Sampling USGS 3DEP elevations along the path…",
    cachedMessage: (count) =>
      `Cached ${count} USGS 3DEP terrain samples with per-response provenance.`,
    async acquire(_scope, linkId, plan, acquisition) {
      const id = `terrain-${sha256Text(JSON.stringify([plan.start, plan.end, plan.spacingMeters])).slice(0, 24)}`;
      const profile = await acquireTerrainProfile(
        { id, linkId, plan },
        createUsgsEpqsProvider({ fetch, ...now }),
        { ...acquisition, ...now },
      );
      if (!profile.diagnostics.complete)
        throw new Error(
          `USGS EPQS returned ${profile.diagnostics.missingSampleCount} missing terrain samples (outside 3DEP coverage or a data void); nothing was recorded.`,
        );
      return { terrain: createTerrainProfilePackage(profile) };
    },
  };
}
