export const MAP_PACKAGE_SCHEMA_VERSION = "1.0.0" as const;
export const MAP_PACKAGE_FORMAT = "rfstudio-offline-map-package" as const;
export const MAP_PACKAGE_FORMAT_VERSION = "1.0.0" as const;

export type MapLayerType =
  | "aerial-imagery"
  | "buildings"
  | "elevation"
  | "land-cover-clutter"
  | "vector-basemap"
  | "weather-climate";

export interface Wgs84Position {
  readonly longitude: number;
  readonly latitude: number;
}

/** `west > east` explicitly represents an antimeridian-crossing box. */
export interface Wgs84BoundingBox {
  readonly type: "bbox";
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

/** First ring is the exterior; remaining rings are holes. Rings must be closed. */
export interface Wgs84Polygon {
  readonly type: "polygon";
  readonly rings: readonly (readonly Wgs84Position[])[];
}

export type Wgs84Coverage = Wgs84BoundingBox | Wgs84Polygon;

export interface AttributionMetadata {
  readonly text: string;
  readonly url: string;
}

export interface LicenseMetadata {
  readonly name: string;
  readonly url: string;
  readonly spdxId?: string;
  readonly requiresAttribution: boolean;
  readonly allowsRedistribution: boolean;
  readonly notes: string;
}

export interface ProvenanceMetadata {
  readonly publisher: string;
  readonly landingPage: string;
  readonly metadataEndpoint?: string;
  readonly downloadEndpoint?: string;
  readonly accessedAt?: string;
  readonly notes: string;
}

export interface DatasetAccessMetadata {
  readonly kind:
    | "arcgis-image-service"
    | "bulk-files"
    | "cloud-object-store"
    | "metadata-api"
    | "ogc-service";
  readonly uri: string;
  readonly purpose: "download" | "metadata";
}

export interface DatasetMetadata {
  readonly id: string;
  readonly providerId: string;
  readonly name: string;
  readonly layerType: MapLayerType;
  readonly description: string;
  readonly geography: "CONUS" | "United States" | "global";
  readonly attribution: AttributionMetadata;
  readonly license: LicenseMetadata;
  readonly provenance: ProvenanceMetadata;
  readonly access: readonly DatasetAccessMetadata[];
  /** A manifest builder must resolve and freeze a concrete version before download. */
  readonly versionResolution: "adapter-must-resolve-exact-version";
  readonly nominalResolutionMeters?: number;
  readonly warnings: readonly string[];
}

export interface ProviderMetadata {
  readonly id: string;
  readonly name: string;
  readonly website: string;
  readonly termsUrl: string;
  readonly datasets: readonly DatasetMetadata[];
}

export interface WebMercatorTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface TileRange {
  readonly z: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface ByteEstimate {
  readonly minimumBytes: number;
  readonly expectedBytes: number;
  readonly maximumBytes: number;
  readonly confidence: "low" | "medium";
  readonly assumptions: readonly string[];
}

export interface RasterGridEstimate extends ByteEstimate {
  readonly columns: number;
  readonly rows: number;
  readonly cellCount: number;
  readonly uncompressedBytes: number;
  readonly widthMeters: number;
  readonly heightMeters: number;
}

export type OfflinePackageStatus =
  | "corrupt"
  | "downloading"
  | "planned"
  | "ready"
  | "removed"
  | "stale";

export interface OfflinePackageStateEvent {
  readonly from: OfflinePackageStatus;
  readonly to: OfflinePackageStatus;
  readonly occurredAt: string;
  readonly actorId: string;
  readonly reason: string;
}

export interface OfflineDatasetManifestEntry {
  readonly datasetId: string;
  readonly providerId: string;
  /** Concrete upstream revision/date/release identifier; never `latest` or `current`. */
  readonly datasetVersion: string;
  readonly layerType: MapLayerType;
  readonly coverage: Wgs84Coverage;
  readonly sizeBytes: number;
  /** Lowercase SHA-256 digest of the exact downloaded dataset payload. */
  readonly checksumSha256: string;
  readonly attribution: AttributionMetadata;
  readonly license: LicenseMetadata;
  readonly provenance: ProvenanceMetadata;
}

export interface OfflinePackageManifest {
  readonly schemaVersion: typeof MAP_PACKAGE_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: OfflinePackageStatus;
  readonly datasets: readonly OfflineDatasetManifestEntry[];
  readonly totalSizeBytes: number;
  readonly stateHistory: readonly OfflinePackageStateEvent[];
}

export interface OfflinePackageBundle {
  readonly format: typeof MAP_PACKAGE_FORMAT;
  readonly formatVersion: typeof MAP_PACKAGE_FORMAT_VERSION;
  readonly manifest: OfflinePackageManifest;
  /** Deterministic corruption/tamper signal, not an authenticity signature. */
  readonly integrity: `fnv1a64:${string}`;
}

export interface DiskQuotaPlan {
  readonly quotaBytes: number;
  readonly usedBytes: number;
  readonly reserveBytes: number;
  readonly requestedMaximumBytes: number;
  readonly availableAfterReserveBytes: number;
  readonly projectedUsedBytes: number;
  readonly fits: boolean;
  readonly shortfallBytes: number;
}

export interface CoverageGap {
  readonly start: Wgs84Position;
  readonly end: Wgs84Position;
  readonly startDistanceMeters: number;
  readonly endDistanceMeters: number;
  /** Sampling resolution bounds the location accuracy of each reported edge. */
  readonly edgeUncertaintyMeters: number;
}

export interface MapPackageImportLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxArrayItems: number;
  readonly maxObjectKeys: number;
  readonly maxDatasets: number;
  readonly maxPolygonVertices: number;
}
