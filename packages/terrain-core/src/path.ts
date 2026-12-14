import {
  assertWgs84Position,
  haversineDistanceMeters,
  interpolateWgs84,
  type Wgs84Position,
} from "@ayrical-rf/map-core";
import { TERRAIN_MAX_SAMPLES, type TerrainPathPlan } from "./types.js";

export interface TerrainPathPlanInput {
  readonly start: Wgs84Position;
  readonly end: Wgs84Position;
  readonly targetSpacingMeters?: number;
  readonly maxSamples?: number;
  readonly maxPathDistanceMeters?: number;
}

export function planTerrainPath(input: TerrainPathPlanInput): TerrainPathPlan {
  assertWgs84Position(input.start, "start");
  assertWgs84Position(input.end, "end");
  const targetSpacing = input.targetSpacingMeters ?? 100;
  if (!Number.isFinite(targetSpacing) || targetSpacing < 10 || targetSpacing > 10_000) {
    throw new RangeError("targetSpacingMeters must be between 10 and 10000");
  }
  const maxSamples = input.maxSamples ?? 512;
  if (!Number.isSafeInteger(maxSamples) || maxSamples < 3 || maxSamples > TERRAIN_MAX_SAMPLES) {
    throw new RangeError(`maxSamples must be between 3 and ${TERRAIN_MAX_SAMPLES}`);
  }
  const maximumDistance = input.maxPathDistanceMeters ?? 500_000;
  if (!Number.isFinite(maximumDistance) || maximumDistance < 100 || maximumDistance > 2_000_000) {
    throw new RangeError("maxPathDistanceMeters must be between 100 and 2000000");
  }
  const distance = haversineDistanceMeters(input.start, input.end);
  if (distance < 1) throw new RangeError("Terrain path endpoints must be at least 1 metre apart");
  if (distance > maximumDistance) {
    throw new RangeError(`Terrain path exceeds the ${maximumDistance} metre acquisition limit`);
  }
  const intervalCount = Math.ceil(distance / targetSpacing);
  if (intervalCount + 1 > maxSamples) {
    throw new RangeError(
      `Terrain path requires ${intervalCount + 1} samples, exceeding the ${maxSamples} sample limit`,
    );
  }
  const spacingMeters = distance / intervalCount;
  const samples = Array.from({ length: intervalCount + 1 }, (_, index) => ({
    index,
    distanceMeters: spacingMeters * index,
    position:
      index === 0
        ? input.start
        : index === intervalCount
          ? input.end
          : interpolateWgs84(input.start, input.end, index / intervalCount),
  }));
  return {
    start: input.start,
    end: input.end,
    pathDistanceMeters: distance,
    spacingMeters,
    samples,
  };
}
