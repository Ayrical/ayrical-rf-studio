import type { Wgs84Position } from "@ayrical-rf/map-core";
import type { CogProfileEvidence } from "./cog-types.js";

export const TERRAIN_PACKAGE_FORMAT = "rfstudio.terrain-profile" as const;
export const TERRAIN_PACKAGE_VERSION = "1.0.0" as const;
export const TERRAIN_PACKAGE_MAX_BYTES = 5 * 1024 * 1024;
export const TERRAIN_MAX_SAMPLES = 4_096;

export interface TerrainPathSampleRequest {
  readonly index: number;
  readonly distanceMeters: number;
  readonly position: Wgs84Position;
}

export interface TerrainPathPlan {
  readonly start: Wgs84Position;
  readonly end: Wgs84Position;
  readonly pathDistanceMeters: number;
  /** Actual uniform spacing after fitting both endpoints exactly. */
  readonly spacingMeters: number;
  readonly samples: readonly TerrainPathSampleRequest[];
}

export interface TerrainSampleSource {
  readonly providerId: string;
  readonly datasetName: string;
  readonly serviceVersion: string;
  readonly endpoint: string;
  readonly retrievedAt: string;
  readonly rasterId: number | null;
  readonly acquisitionDate: string | null;
  readonly resolutionMeters: number | null;
  /** SHA-256 of the exact upstream response body or offline source bytes. */
  readonly responseSha256: string;
  readonly raster?: TerrainRasterSampleSource;
}

/** Provenance for a single sample extracted from an offline geographic DEM. */
export interface TerrainRasterSampleSource {
  readonly horizontalCrs: 4326;
  readonly verticalCrs: 5703 | 5773 | 3855;
  readonly verticalUnits: "metre";
  readonly datumPolicy: "preserve-source-no-transformation";
  readonly resampling: "nearest-neighbor";
  readonly rasterType: "pixel-is-area" | "pixel-is-point";
  readonly pixelWidthDegrees: number;
  readonly pixelHeightDegrees: number;
  readonly width: number;
  readonly height: number;
  readonly column: number | null;
  readonly row: number | null;
  readonly status: "value" | "nodata" | "outside-coverage";
}

export interface TerrainElevationObservation {
  readonly elevationMeters: number | null;
  readonly source: TerrainSampleSource;
  readonly diagnostic?: "missing" | "provider-void";
}

export interface TerrainProfileSample extends TerrainPathSampleRequest {
  readonly elevationMeters: number | null;
  readonly source: TerrainSampleSource;
}

export interface TerrainCoverageGap {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startDistanceMeters: number;
  readonly endDistanceMeters: number;
}

export interface TerrainProfileDiagnostics {
  readonly complete: boolean;
  readonly missingSampleCount: number;
  readonly coverageGaps: readonly TerrainCoverageGap[];
  readonly warnings: readonly string[];
}

export interface TerrainProfile {
  /** Digest of captured source ranges; never a substitute for the full source file digest. */
  readonly cogEvidence?: CogProfileEvidence;
  readonly id: string;
  readonly linkId: string;
  readonly generatedAt: string;
  readonly providerId: string;
  readonly start: Wgs84Position;
  readonly end: Wgs84Position;
  readonly pathDistanceMeters: number;
  readonly spacingMeters: number;
  readonly samples: readonly TerrainProfileSample[];
  readonly diagnostics: TerrainProfileDiagnostics;
}

export interface TerrainProfilePackage {
  readonly format: typeof TERRAIN_PACKAGE_FORMAT;
  readonly formatVersion: typeof TERRAIN_PACKAGE_VERSION;
  readonly profile: TerrainProfile;
  readonly integrity: {
    readonly algorithm: "sha256";
    readonly payloadSha256: string;
  };
}

export interface TerrainFetchContext {
  readonly signal?: AbortSignal;
  readonly attempt: number;
}

export interface TerrainPointProvider {
  readonly id: string;
  fetchPoint(
    request: TerrainPathSampleRequest,
    context: TerrainFetchContext,
  ): Promise<TerrainElevationObservation>;
}

export interface TerrainAcquisitionProgress {
  readonly completed: number;
  readonly total: number;
  readonly index: number;
}

export interface TerrainAcquisitionOptions {
  readonly signal?: AbortSignal;
  readonly retries?: number;
  readonly concurrency?: number;
  readonly retryDelayMs?: number;
  readonly requestTimeoutMs?: number;
  readonly now?: () => string;
  readonly onProgress?: (progress: TerrainAcquisitionProgress) => void;
  readonly wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

export interface TerrainCacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TerrainCacheEntry {
  readonly key: string;
  readonly profileId: string;
  readonly linkId: string;
  readonly storedAt: string;
  readonly sizeBytes: number;
}

export interface TerrainCacheSummary {
  readonly quotaBytes: number;
  readonly usedBytes: number;
  readonly entries: readonly TerrainCacheEntry[];
}

export type UsgsTnmElevationDataset = "1-arc-second" | "1/3-arc-second";

export interface UsgsTnmProduct {
  readonly sourceId: string;
  readonly title: string;
  readonly format: "GeoTIFF";
  readonly downloadUrl: string;
  readonly sizeBytes: number;
  readonly lastUpdated: string;
  readonly boundingBox: {
    readonly minimumLongitude: number;
    readonly minimumLatitude: number;
    readonly maximumLongitude: number;
    readonly maximumLatitude: number;
  };
}

export interface UsgsTnmProductDiscovery {
  readonly providerId: "usgs-tnmaccess";
  readonly serviceVersion: "v1";
  readonly endpoint: string;
  readonly dataset: UsgsTnmElevationDataset;
  readonly retrievedAt: string;
  readonly responseSha256: string;
  readonly totalMatches: number;
  readonly returnedMatches: number;
  readonly returnedBytes: number;
  readonly products: readonly UsgsTnmProduct[];
  readonly warnings: readonly string[];
}
