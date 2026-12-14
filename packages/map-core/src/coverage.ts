import {
  assertWgs84Coverage,
  assertWgs84Position,
  coverageContainsPosition,
  haversineDistanceMeters,
  interpolateWgs84,
} from "./geometry.js";
import { assertOfflinePackageManifest } from "./manifest.js";
import type { CoverageGap, OfflinePackageManifest, Wgs84Coverage, Wgs84Position } from "./types.js";

const MAX_PATH_POSITIONS = 100_000;
const MAX_PATH_SAMPLES = 1_000_000;

interface PathSample {
  readonly position: Wgs84Position;
  readonly distanceMeters: number;
}

function samplePath(
  path: readonly Wgs84Position[],
  maxSpacingMeters: number,
): readonly PathSample[] {
  if (!Array.isArray(path) || path.length < 2 || path.length > MAX_PATH_POSITIONS)
    throw new RangeError(`path must contain between 2 and ${MAX_PATH_POSITIONS} positions`);
  path.forEach((position, index) => {
    assertWgs84Position(position, `path[${index}]`);
  });
  if (!Number.isFinite(maxSpacingMeters) || maxSpacingMeters < 1 || maxSpacingMeters > 100_000)
    throw new RangeError("maxSpacingMeters must be between 1 and 100000");
  const samples: PathSample[] = [{ position: path[0] as Wgs84Position, distanceMeters: 0 }];
  let cumulativeDistance = 0;
  for (let index = 1; index < path.length; index++) {
    const start = path[index - 1];
    const end = path[index];
    if (!start || !end) continue;
    const segmentDistance = haversineDistanceMeters(start, end);
    const steps = Math.max(1, Math.ceil(segmentDistance / maxSpacingMeters));
    if (samples.length + steps > MAX_PATH_SAMPLES)
      throw new RangeError(`Path sampling would exceed ${MAX_PATH_SAMPLES} samples`);
    for (let step = 1; step <= steps; step++) {
      const fraction = step / steps;
      samples.push({
        position: interpolateWgs84(start, end, fraction),
        distanceMeters: cumulativeDistance + segmentDistance * fraction,
      });
    }
    cumulativeDistance += segmentDistance;
  }
  return samples;
}

export function queryCoverageGaps(
  path: readonly Wgs84Position[],
  coverages: readonly Wgs84Coverage[],
  maxSpacingMeters = 1_000,
): readonly CoverageGap[] {
  if (!Array.isArray(coverages) || coverages.length > 100_000)
    throw new RangeError("coverages exceeds the safety limit");
  coverages.forEach((coverage) => {
    assertWgs84Coverage(coverage);
  });
  const samples = samplePath(path, maxSpacingMeters);
  const gaps: CoverageGap[] = [];
  let start: PathSample | undefined;
  let previous: PathSample | undefined;
  for (const sample of samples) {
    const covered = coverages.some((coverage) =>
      coverageContainsPosition(coverage, sample.position),
    );
    if (!covered && !start) start = sample;
    if (covered && start && previous) {
      gaps.push({
        start: start.position,
        end: previous.position,
        startDistanceMeters: start.distanceMeters,
        endDistanceMeters: previous.distanceMeters,
        edgeUncertaintyMeters: maxSpacingMeters,
      });
      start = undefined;
    }
    previous = sample;
  }
  if (start && previous) {
    gaps.push({
      start: start.position,
      end: previous.position,
      startDistanceMeters: start.distanceMeters,
      endDistanceMeters: previous.distanceMeters,
      edgeUncertaintyMeters: maxSpacingMeters,
    });
  }
  return gaps;
}

export function queryManifestCoverageGaps(
  manifest: OfflinePackageManifest,
  path: readonly Wgs84Position[],
  options: { readonly datasetIds?: readonly string[]; readonly maxSpacingMeters?: number } = {},
): readonly CoverageGap[] {
  assertOfflinePackageManifest(manifest);
  const selectedIds = options.datasetIds ? new Set(options.datasetIds) : undefined;
  const coverages = manifest.datasets
    .filter((dataset) => !selectedIds || selectedIds.has(dataset.datasetId))
    .map((dataset) => dataset.coverage);
  if (selectedIds) {
    const present = new Set(manifest.datasets.map(({ datasetId }) => datasetId));
    for (const id of selectedIds) {
      if (!present.has(id)) throw new RangeError(`Manifest does not contain dataset '${id}'`);
    }
  }
  return queryCoverageGaps(path, coverages, options.maxSpacingMeters ?? 1_000);
}
