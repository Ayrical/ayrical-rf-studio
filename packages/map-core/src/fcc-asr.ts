import { haversineDistanceMeters } from "./geometry.js";

export const FCC_ASR_STRONG_MATCH_METERS = 25;

export interface FccAsrSourceRecord {
  readonly asrNumber: string;
  readonly name?: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly horizontalDatum: "NAD83";
  readonly structureType?: string;
  /** FCC support-structure height AGL; never antenna radiation-center height. */
  readonly supportStructureHeightM?: number;
  readonly groundElevationM?: number;
  readonly sourceRevision: string;
}

export interface NormalizedFccAsrRecord extends Omit<FccAsrSourceRecord, "horizontalDatum"> {
  readonly horizontalDatum: "WGS84";
  readonly sourceHorizontalDatum: "NAD83";
  readonly transform: string;
}

export interface FccAsrMatch {
  readonly record: NormalizedFccAsrRecord;
  readonly distanceMeters: number;
  readonly strong: boolean;
}

/**
 * Datum conversion is mandatory and injected by the reviewed dataset adapter.
 * Formatting NAD83 coordinates as decimal degrees is not a transformation.
 */
export function normalizeFccAsrRecord(
  record: FccAsrSourceRecord,
  transform: (coordinate: {
    readonly latitude: number;
    readonly longitude: number;
    readonly from: "NAD83";
    readonly to: "WGS84";
  }) => { readonly latitude: number; readonly longitude: number; readonly method: string },
): NormalizedFccAsrRecord {
  if (!/^\d{7}$/u.test(record.asrNumber))
    throw new TypeError("FCC ASR number must contain exactly seven digits");
  const normalized = transform({
    latitude: record.latitude,
    longitude: record.longitude,
    from: "NAD83",
    to: "WGS84",
  });
  if (
    !normalized.method.trim() ||
    !Number.isFinite(normalized.latitude) ||
    normalized.latitude < -90 ||
    normalized.latitude > 90 ||
    !Number.isFinite(normalized.longitude) ||
    normalized.longitude < -180 ||
    normalized.longitude > 180
  )
    throw new TypeError("FCC NAD83-to-WGS84 transform returned invalid evidence");
  return {
    ...record,
    latitude: normalized.latitude,
    longitude: normalized.longitude,
    horizontalDatum: "WGS84",
    sourceHorizontalDatum: "NAD83",
    transform: normalized.method,
  };
}

export function matchFccAsrRecords(
  coordinate: { readonly latitude: number; readonly longitude: number },
  records: readonly NormalizedFccAsrRecord[],
  thresholdMeters = FCC_ASR_STRONG_MATCH_METERS,
): FccAsrMatch[] {
  if (!Number.isFinite(thresholdMeters) || thresholdMeters <= 0)
    throw new RangeError("FCC ASR match threshold must be positive");
  const boundaryToleranceMeters = 1e-6;
  return records
    .map((record) => {
      const distanceMeters = haversineDistanceMeters(coordinate, record);
      return {
        record,
        distanceMeters,
        strong: distanceMeters <= thresholdMeters + boundaryToleranceMeters,
      };
    })
    .filter(({ distanceMeters }) => distanceMeters <= Math.max(100, thresholdMeters))
    .sort((left, right) => left.distanceMeters - right.distanceMeters);
}

export function selectedFccSiteFields(record: NormalizedFccAsrRecord) {
  return {
    name: record.name?.trim() || `FCC ASR ${record.asrNumber}`,
    ...(record.supportStructureHeightM === undefined
      ? {}
      : { structureHeightM: record.supportStructureHeightM }),
    ...(record.groundElevationM === undefined ? {} : { groundElevationM: record.groundElevationM }),
    source: `FCC ASR ${record.asrNumber}`,
    sourceRevision: record.sourceRevision,
    transform: record.transform,
  };
}
