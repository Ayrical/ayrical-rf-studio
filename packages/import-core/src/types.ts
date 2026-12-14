export type StructuredImportFormat = "csv" | "geojson";
export type ImportFormat = StructuredImportFormat | "kml" | "kmz" | "lpp";
export type DiagnosticSeverity = "error" | "warning";

export interface ImportDiagnostic {
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly message: string;
  /** Zero-based data-record index, excluding a CSV header. */
  readonly recordIndex?: number;
  /** One-based physical line where the CSV record starts. */
  readonly sourceLine?: number;
  readonly field?: string;
}

export interface ImportLimits {
  readonly maxBytes: number;
  readonly maxRecords: number;
  readonly maxColumns: number;
  readonly maxFieldLength: number;
  readonly maxDiagnostics: number;
}

export interface ImportSource {
  readonly bytes: Uint8Array;
  readonly fileName?: string;
}

export interface SourceFingerprint {
  readonly sha256: string;
  readonly byteLength: number;
}

export interface BaseInspection {
  readonly format: StructuredImportFormat;
  readonly parserVersion: string;
  readonly source: SourceFingerprint;
  readonly accepted: boolean;
  readonly recordCount: number;
  readonly detectedFields: readonly string[];
  readonly diagnostics: readonly ImportDiagnostic[];
  readonly diagnosticsTruncated: boolean;
}

export interface CsvInspection extends BaseInspection {
  readonly format: "csv";
  readonly delimiter: ",";
  readonly hasUtf8Bom: boolean;
}

export type GeoJsonGeometryType =
  | "GeometryCollection"
  | "LineString"
  | "MultiLineString"
  | "MultiPoint"
  | "MultiPolygon"
  | "Point"
  | "Polygon"
  | "null"
  | "unknown";

export interface GeoJsonInspection extends BaseInspection {
  readonly format: "geojson";
  readonly geometryTypes: readonly GeoJsonGeometryType[];
}

export type ImportInspection = CsvInspection | GeoJsonInspection;

export type RecordKind = "device" | "ip" | "link" | "site";

export interface SiteFieldMapping {
  readonly kind: "site";
  readonly externalKey?: string;
  readonly name: string;
  readonly latitude?: string;
  readonly longitude?: string;
  readonly address?: string;
  readonly description?: string;
}

export interface DeviceFieldMapping {
  readonly kind: "device";
  readonly externalKey?: string;
  readonly name: string;
  readonly siteExternalKey?: string;
  readonly vendor?: string;
  readonly model?: string;
  readonly serialNumber?: string;
}

export interface IpFieldMapping {
  readonly kind: "ip";
  readonly externalKey?: string;
  readonly address: string;
  readonly prefixLength?: string;
  readonly deviceExternalKey?: string;
  readonly interfaceName?: string;
}

/**
 * Link records are produced only by the vendor-migration parsers, whose geometry and endpoint
 * identity are structural rather than column-addressable, so the mapping names the source field
 * for provenance and carries no per-column addresses.
 */
export interface LinkFieldMapping {
  readonly kind: "link";
  readonly name: string;
}

export type ImportFieldMapping =
  | DeviceFieldMapping
  | IpFieldMapping
  | LinkFieldMapping
  | SiteFieldMapping;

export type ExternalKeyOrigin = "derived" | "source";

export interface NormalizedSiteRecord {
  readonly kind: "site";
  readonly externalKey: string;
  readonly externalKeyOrigin: ExternalKeyOrigin;
  readonly sourceExternalKey?: string;
  readonly name: string;
  readonly latitudeDegrees?: number;
  readonly longitudeDegrees?: number;
  readonly address?: string;
  readonly description?: string;
  readonly sourceRecordIndex: number;
}

export interface NormalizedDeviceRecord {
  readonly kind: "device";
  readonly externalKey: string;
  readonly externalKeyOrigin: ExternalKeyOrigin;
  readonly sourceExternalKey?: string;
  readonly name: string;
  readonly siteExternalKey?: string;
  /** Bounded normalized source value retained for human relationship review. */
  readonly sourceSiteExternalKey?: string;
  readonly vendor?: string;
  readonly model?: string;
  readonly serialNumber?: string;
  readonly sourceRecordIndex: number;
}

export interface NormalizedIpRecord {
  readonly kind: "ip";
  readonly externalKey: string;
  readonly externalKeyOrigin: ExternalKeyOrigin;
  readonly sourceExternalKey?: string;
  readonly address: string;
  readonly addressFamily: 4 | 6;
  readonly prefixLength?: number;
  readonly deviceExternalKey?: string;
  /** Bounded normalized source value retained for human relationship review. */
  readonly sourceDeviceExternalKey?: string;
  readonly interfaceName?: string;
  readonly sourceRecordIndex: number;
}

/**
 * One RF link input the source named but could not resolve, or could not supply at all.
 * `path` is an RF link field path the project model validates against its closed list, so a
 * parser cannot excuse a missing engineering value with free text.
 */
export interface NormalizedUnresolvedInput {
  readonly path: string;
  readonly reason: string;
  /** Verbatim source token that failed to resolve. Evidence only; never interpreted. */
  readonly sourceValue?: string;
}

export interface NormalizedLinkEndpoint {
  /** External key of the imported site this endpoint resolves to. */
  readonly siteExternalKey: string;
  /** Vendor-supplied antenna centreline height, only when the source states a usable value. */
  readonly antennaHeightM?: number;
}

/**
 * A vendor link reduced to what the source genuinely asserts: identity, endpoint geometry, and
 * any engineering value actually present. Everything else is enumerated in `unresolvedInputs`
 * rather than defaulted, so the preview shows exactly what an apply would and would not resolve.
 */
export interface NormalizedLinkRecord {
  readonly kind: "link";
  readonly externalKey: string;
  readonly externalKeyOrigin: ExternalKeyOrigin;
  readonly sourceExternalKey?: string;
  readonly name: string;
  /** Absent when the source's endpoint identity is ambiguous; such a record cannot be applied. */
  readonly endpointA?: NormalizedLinkEndpoint;
  readonly endpointB?: NormalizedLinkEndpoint;
  readonly frequencyMHz?: number;
  readonly channelWidthMHz?: number;
  readonly unresolvedInputs: readonly NormalizedUnresolvedInput[];
  /** Bounded source evidence retained verbatim for human review. */
  readonly description?: string;
  readonly sourceRecordIndex: number;
}

export type NormalizedImportRecord =
  | NormalizedDeviceRecord
  | NormalizedIpRecord
  | NormalizedLinkRecord
  | NormalizedSiteRecord;

export interface ImportPreview {
  readonly format: ImportFormat;
  readonly parserVersion: string;
  readonly normalizationVersion: string;
  readonly source: SourceFingerprint;
  readonly mapping: ImportFieldMapping;
  readonly accepted: boolean;
  readonly records: readonly NormalizedImportRecord[];
  readonly diagnostics: readonly ImportDiagnostic[];
  readonly diagnosticsTruncated: boolean;
  readonly statistics: {
    readonly candidateRecords: number;
    readonly acceptedRecords: number;
    readonly rejectedRecords: number;
    readonly duplicateRecords: number;
  };
}

export interface InspectOptions {
  readonly limits?: Partial<ImportLimits>;
}

export interface PreviewOptions extends InspectOptions {
  readonly mapping: ImportFieldMapping;
}

export interface ImportConfigurationIssue {
  readonly field: string;
  readonly message: string;
}

export class ImportConfigurationError extends Error {
  readonly issues: readonly ImportConfigurationIssue[];

  constructor(issues: readonly ImportConfigurationIssue[]) {
    super(issues.map((issue) => `${issue.field}: ${issue.message}`).join("; "));
    this.name = "ImportConfigurationError";
    this.issues = [...issues];
  }
}
