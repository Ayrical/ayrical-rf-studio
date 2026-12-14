import { TERRAIN_MAX_SAMPLES } from "./types.js";

export interface TerrainResampleInputPoint {
  readonly distanceMeters: number;
  readonly elevationMeters: number | null;
}

export interface TerrainResampledPoint extends TerrainResampleInputPoint {
  /** Indexes of the exact input or interpolation bracket retained for provenance joins. */
  readonly sourcePointIndexes: readonly number[];
}

export interface TerrainResampleResult {
  readonly pathDistanceMeters: number;
  readonly spacingMeters: number;
  readonly points: readonly TerrainResampledPoint[];
  readonly missingSampleCount: number;
}

/**
 * Linearly resamples an ordered terrain series onto an endpoint-fitted uniform grid.
 * It never interpolates across a void: a null value in either bracket yields a null output.
 */
export function resampleTerrainPoints(
  input: readonly TerrainResampleInputPoint[],
  options: { readonly targetSpacingMeters: number; readonly maxSamples?: number },
): TerrainResampleResult {
  if (!Array.isArray(input) || input.length < 2 || input.length > TERRAIN_MAX_SAMPLES)
    throw new RangeError(`input must contain 2 to ${TERRAIN_MAX_SAMPLES} terrain points`);
  if (
    !Number.isFinite(options.targetSpacingMeters) ||
    options.targetSpacingMeters < 1 ||
    options.targetSpacingMeters > 10_000
  )
    throw new RangeError("targetSpacingMeters must be between 1 and 10000");
  const maxSamples = options.maxSamples ?? TERRAIN_MAX_SAMPLES;
  if (!Number.isSafeInteger(maxSamples) || maxSamples < 2 || maxSamples > TERRAIN_MAX_SAMPLES)
    throw new RangeError(`maxSamples must be between 2 and ${TERRAIN_MAX_SAMPLES}`);
  let prior = -1;
  input.forEach((point, index) => {
    if (
      !Number.isFinite(point.distanceMeters) ||
      point.distanceMeters < 0 ||
      point.distanceMeters <= prior
    )
      throw new RangeError(`input[${index}].distanceMeters must be finite and strictly increasing`);
    if (point.elevationMeters !== null && !Number.isFinite(point.elevationMeters))
      throw new TypeError(`input[${index}].elevationMeters must be finite or null`);
    prior = point.distanceMeters;
  });
  if (input[0]?.distanceMeters !== 0)
    throw new RangeError("First terrain point must begin at zero");
  const pathDistanceMeters = input.at(-1)?.distanceMeters as number;
  const intervals = Math.ceil(pathDistanceMeters / options.targetSpacingMeters);
  if (intervals < 1 || intervals + 1 > maxSamples)
    throw new RangeError(
      `Resampling requires ${intervals + 1} samples, exceeding the ${maxSamples} sample limit`,
    );
  const spacingMeters = pathDistanceMeters / intervals;
  let lowerIndex = 0;
  const points = Array.from({ length: intervals + 1 }, (_, index): TerrainResampledPoint => {
    const distanceMeters = spacingMeters * index;
    while (
      lowerIndex + 1 < input.length - 1 &&
      (input[lowerIndex + 1]?.distanceMeters ?? Number.POSITIVE_INFINITY) < distanceMeters
    ) {
      lowerIndex += 1;
    }
    const lower = input[lowerIndex] as TerrainResampleInputPoint;
    const upperIndex = Math.min(lowerIndex + 1, input.length - 1);
    const upper = input[upperIndex] as TerrainResampleInputPoint;
    if (Math.abs(distanceMeters - lower.distanceMeters) <= 1e-9) {
      return {
        distanceMeters,
        elevationMeters: lower.elevationMeters,
        sourcePointIndexes: [lowerIndex],
      };
    }
    if (Math.abs(distanceMeters - upper.distanceMeters) <= 1e-9) {
      return {
        distanceMeters,
        elevationMeters: upper.elevationMeters,
        sourcePointIndexes: [upperIndex],
      };
    }
    if (lower.elevationMeters === null || upper.elevationMeters === null) {
      return {
        distanceMeters,
        elevationMeters: null,
        sourcePointIndexes: [lowerIndex, upperIndex],
      };
    }
    const fraction =
      (distanceMeters - lower.distanceMeters) / (upper.distanceMeters - lower.distanceMeters);
    return {
      distanceMeters,
      elevationMeters:
        lower.elevationMeters + (upper.elevationMeters - lower.elevationMeters) * fraction,
      sourcePointIndexes: [lowerIndex, upperIndex],
    };
  });
  return {
    pathDistanceMeters,
    spacingMeters,
    points,
    missingSampleCount: points.filter(({ elevationMeters }) => elevationMeters === null).length,
  };
}
