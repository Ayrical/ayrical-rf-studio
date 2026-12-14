import {
  assertWgs84BoundingBox,
  EARTH_MEAN_RADIUS_METERS,
  longitudeSpanDegrees,
} from "./geometry.js";
import type { ByteEstimate, DiskQuotaPlan, RasterGridEstimate, Wgs84BoundingBox } from "./types.js";

function positiveSafeInteger(value: number, label: string, allowZero = false): void {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1))
    throw new RangeError(
      `${label} must be a ${allowZero ? "non-negative" : "positive"} safe integer`,
    );
}

function safeProduct(left: number, right: number, label: string): number {
  const result = left * right;
  if (!Number.isSafeInteger(result))
    throw new RangeError(`${label} exceeds safe integer precision`);
  return result;
}

export interface TileByteAssumptions {
  readonly minimumBytesPerTile: number;
  readonly expectedBytesPerTile: number;
  readonly maximumBytesPerTile: number;
}

export function estimateTileBytes(
  tileCount: number,
  assumptions: TileByteAssumptions,
): ByteEstimate {
  positiveSafeInteger(tileCount, "tileCount", true);
  positiveSafeInteger(assumptions.minimumBytesPerTile, "minimumBytesPerTile");
  positiveSafeInteger(assumptions.expectedBytesPerTile, "expectedBytesPerTile");
  positiveSafeInteger(assumptions.maximumBytesPerTile, "maximumBytesPerTile");
  if (
    assumptions.minimumBytesPerTile > assumptions.expectedBytesPerTile ||
    assumptions.expectedBytesPerTile > assumptions.maximumBytesPerTile
  )
    throw new RangeError("Tile byte assumptions must be ordered minimum <= expected <= maximum");
  return {
    minimumBytes: safeProduct(tileCount, assumptions.minimumBytesPerTile, "minimum estimate"),
    expectedBytes: safeProduct(tileCount, assumptions.expectedBytesPerTile, "expected estimate"),
    maximumBytes: safeProduct(tileCount, assumptions.maximumBytesPerTile, "maximum estimate"),
    confidence: "low",
    assumptions: [
      `${tileCount} conservatively enumerated tiles`,
      `${assumptions.minimumBytesPerTile}-${assumptions.maximumBytesPerTile} bytes per tile`,
      "Does not include indexes, metadata, retry fragments, or filesystem allocation overhead",
    ],
  };
}

export interface RasterGridAssumptions {
  readonly resolutionMeters: number;
  readonly bands: number;
  readonly bytesPerSample: number;
  readonly minimumCompressionRatio?: number;
  readonly expectedCompressionRatio?: number;
  readonly maximumCompressionRatio?: number;
}

function ratio(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0 || value > 1)
    throw new RangeError(`${label} must be greater than 0 and no more than 1`);
}

export function estimateRasterGrid(
  box: Wgs84BoundingBox,
  assumptions: RasterGridAssumptions,
): RasterGridEstimate {
  assertWgs84BoundingBox(box);
  if (!Number.isFinite(assumptions.resolutionMeters) || assumptions.resolutionMeters <= 0)
    throw new RangeError("resolutionMeters must be positive and finite");
  positiveSafeInteger(assumptions.bands, "bands");
  positiveSafeInteger(assumptions.bytesPerSample, "bytesPerSample");
  const minimumRatio = assumptions.minimumCompressionRatio ?? 0.2;
  const expectedRatio = assumptions.expectedCompressionRatio ?? 0.5;
  const maximumRatio = assumptions.maximumCompressionRatio ?? 0.9;
  ratio(minimumRatio, "minimumCompressionRatio");
  ratio(expectedRatio, "expectedCompressionRatio");
  ratio(maximumRatio, "maximumCompressionRatio");
  if (minimumRatio > expectedRatio || expectedRatio > maximumRatio)
    throw new RangeError("Compression ratios must be ordered minimum <= expected <= maximum");

  const latitudeSpanRadians = ((box.north - box.south) * Math.PI) / 180;
  const widestLatitude =
    box.south <= 0 && box.north >= 0 ? 0 : Math.min(Math.abs(box.south), Math.abs(box.north));
  const widestLatitudeRadians = (widestLatitude * Math.PI) / 180;
  const longitudeSpanRadians = (longitudeSpanDegrees(box) * Math.PI) / 180;
  const heightMeters = EARTH_MEAN_RADIUS_METERS * latitudeSpanRadians;
  const widthMeters =
    EARTH_MEAN_RADIUS_METERS * Math.cos(widestLatitudeRadians) * longitudeSpanRadians;
  const columns = Math.max(1, Math.ceil(widthMeters / assumptions.resolutionMeters));
  const rows = Math.max(1, Math.ceil(heightMeters / assumptions.resolutionMeters));
  const cellCount = safeProduct(columns, rows, "raster cell count");
  const bytesPerCell = safeProduct(assumptions.bands, assumptions.bytesPerSample, "bytes per cell");
  const uncompressedBytes = safeProduct(cellCount, bytesPerCell, "uncompressed raster size");
  const compressed = (compressionRatio: number, label: string): number => {
    const value = Math.ceil(uncompressedBytes * compressionRatio);
    if (!Number.isSafeInteger(value))
      throw new RangeError(`${label} exceeds safe integer precision`);
    return value;
  };
  return {
    columns,
    rows,
    cellCount,
    uncompressedBytes,
    widthMeters,
    heightMeters,
    minimumBytes: compressed(minimumRatio, "minimum estimate"),
    expectedBytes: compressed(expectedRatio, "expected estimate"),
    maximumBytes: compressed(maximumRatio, "maximum estimate"),
    confidence: "low",
    assumptions: [
      "Equirectangular extent approximation at the bounding-box latitude closest to the equator",
      `${assumptions.resolutionMeters} meter square grid cells`,
      `${assumptions.bands} bands at ${assumptions.bytesPerSample} bytes per sample`,
      `Compression ratio range ${minimumRatio}-${maximumRatio}`,
    ],
  };
}

export function planDiskQuota(input: {
  readonly quotaBytes: number;
  readonly usedBytes: number;
  readonly reserveBytes: number;
  readonly packages: readonly Pick<ByteEstimate, "maximumBytes">[];
}): DiskQuotaPlan {
  positiveSafeInteger(input.quotaBytes, "quotaBytes", true);
  positiveSafeInteger(input.usedBytes, "usedBytes", true);
  positiveSafeInteger(input.reserveBytes, "reserveBytes", true);
  if (input.usedBytes > input.quotaBytes)
    throw new RangeError("usedBytes cannot exceed quotaBytes");
  let requestedMaximumBytes = 0;
  for (const [index, estimate] of input.packages.entries()) {
    positiveSafeInteger(estimate.maximumBytes, `packages[${index}].maximumBytes`, true);
    if (!Number.isSafeInteger(requestedMaximumBytes + estimate.maximumBytes))
      throw new RangeError("Requested package sizes exceed safe integer precision");
    requestedMaximumBytes += estimate.maximumBytes;
  }
  const availableAfterReserveBytes = Math.max(
    0,
    input.quotaBytes - input.usedBytes - input.reserveBytes,
  );
  const projectedUsedBytes = input.usedBytes + requestedMaximumBytes;
  if (!Number.isSafeInteger(projectedUsedBytes))
    throw new RangeError("Projected disk use exceeds safe integer precision");
  const shortfallBytes = Math.max(0, requestedMaximumBytes - availableAfterReserveBytes);
  return {
    quotaBytes: input.quotaBytes,
    usedBytes: input.usedBytes,
    reserveBytes: input.reserveBytes,
    requestedMaximumBytes,
    availableAfterReserveBytes,
    projectedUsedBytes,
    fits: shortfallBytes === 0,
    shortfallBytes,
  };
}
