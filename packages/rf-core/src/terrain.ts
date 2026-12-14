import {
  MAXIMUM_REQUIRED_FRESNEL_CLEARANCE_RATIO,
  MEAN_EARTH_RADIUS_METERS,
  SPEED_OF_LIGHT_METERS_PER_SECOND,
  SPHERICAL_GEODESY_WGS84_ERROR_ASSUMPTION,
  STANDARD_EFFECTIVE_EARTH_RADIUS_FACTOR,
} from "./constants.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, CalculationWarning, DataProvenance } from "./types.js";
import { deduplicateProvenance, ValidationCollector, validateProvenance } from "./validation.js";

export interface TerrainProfilePoint {
  readonly distanceFromTransmitterMeters: number;
  readonly groundElevationMetersAmsl: number;
  readonly obstructionHeightMetersAgl?: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface TerrainProfileAnalysisInput {
  readonly frequencyHz: number;
  readonly transmitterAntennaHeightMetersAgl: number;
  readonly receiverAntennaHeightMetersAgl: number;
  readonly profile: readonly TerrainProfilePoint[];
  readonly effectiveEarthRadiusFactor?: number;
  /** Planning-policy multiplier from 0 through 3, inclusive. Defaults to 0.6. */
  readonly requiredFresnelClearanceRatio?: number;
  readonly maximumRecommendedSampleSpacingMeters?: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface AnalyzedTerrainPoint {
  readonly distanceFromTransmitterMeters: number;
  readonly groundElevationMetersAmsl: number;
  readonly obstructionHeightMetersAgl: number;
  readonly earthCurvatureBulgeMeters: number;
  readonly effectiveObstructionElevationMetersAmsl: number;
  readonly lineOfSightElevationMetersAmsl: number;
  readonly lineOfSightClearanceMeters: number;
  readonly firstFresnelRadiusMeters: number;
  readonly fresnelClearanceRatio: number | null;
  readonly requiredFresnelClearanceMeters: number;
  readonly clearanceDeficitMeters: number;
}

export interface TerrainProfileAnalysisValue {
  readonly pathDistanceMeters: number;
  readonly transmitterElevationMetersAmsl: number;
  readonly receiverElevationMetersAmsl: number;
  readonly effectiveEarthRadiusMeters: number;
  readonly lineOfSightClear: boolean;
  readonly meetsRequiredFresnelClearance: boolean;
  readonly minimumLineOfSightClearanceMeters: number | null;
  readonly minimumFresnelClearanceRatio: number | null;
  readonly maximumClearanceDeficitMeters: number;
  readonly criticalPointIndex: number | null;
  readonly points: readonly AnalyzedTerrainPoint[];
}

function collectProvenance(input: TerrainProfileAnalysisInput): readonly DataProvenance[] {
  return deduplicateProvenance([
    ...(input.provenance ?? []),
    ...input.profile.flatMap((point) => point.provenance ?? []),
  ]);
}

function validateTerrainInput(input: TerrainProfileAnalysisInput): void {
  const validation = new ValidationCollector();
  validation.greaterThan("frequencyHz", input.frequencyHz, 0);
  validation.atLeast(
    "transmitterAntennaHeightMetersAgl",
    input.transmitterAntennaHeightMetersAgl,
    0,
  );
  validation.atLeast("receiverAntennaHeightMetersAgl", input.receiverAntennaHeightMetersAgl, 0);
  if (input.effectiveEarthRadiusFactor !== undefined) {
    validation.greaterThan("effectiveEarthRadiusFactor", input.effectiveEarthRadiusFactor, 0);
  }
  if (input.requiredFresnelClearanceRatio !== undefined) {
    validation.range(
      "requiredFresnelClearanceRatio",
      input.requiredFresnelClearanceRatio,
      0,
      MAXIMUM_REQUIRED_FRESNEL_CLEARANCE_RATIO,
    );
  }
  if (input.maximumRecommendedSampleSpacingMeters !== undefined) {
    validation.greaterThan(
      "maximumRecommendedSampleSpacingMeters",
      input.maximumRecommendedSampleSpacingMeters,
      0,
    );
  }
  if (input.profile.length < 2) {
    validation.add({
      field: "profile",
      code: "TOO_SHORT",
      message: "must contain at least transmitter and receiver points",
      value: input.profile.length,
    });
  }

  input.profile.forEach((point, index) => {
    validation.atLeast(
      `profile[${index}].distanceFromTransmitterMeters`,
      point.distanceFromTransmitterMeters,
      0,
    );
    validation.finite(
      `profile[${index}].groundElevationMetersAmsl`,
      point.groundElevationMetersAmsl,
    );
    if (point.obstructionHeightMetersAgl !== undefined) {
      validation.atLeast(
        `profile[${index}].obstructionHeightMetersAgl`,
        point.obstructionHeightMetersAgl,
        0,
      );
    }
    validateProvenance(point.provenance, validation);
    const previous = input.profile[index - 1];
    if (
      previous !== undefined &&
      point.distanceFromTransmitterMeters <= previous.distanceFromTransmitterMeters
    ) {
      validation.add({
        field: `profile[${index}].distanceFromTransmitterMeters`,
        code: "NOT_STRICTLY_INCREASING",
        message: "must be greater than the preceding profile distance",
        value: point.distanceFromTransmitterMeters,
      });
    }
  });
  const first = input.profile[0];
  if (first !== undefined && first.distanceFromTransmitterMeters !== 0) {
    validation.add({
      field: "profile[0].distanceFromTransmitterMeters",
      code: "INVALID_PROFILE_ORIGIN",
      message: "must be 0 at the transmitter",
      value: first.distanceFromTransmitterMeters,
    });
  }
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
}

/**
 * Analyzes sampled terrain and above-ground obstructions against a straight radio line of sight.
 * Earth curvature is represented as a bulge using an effective spherical-Earth radius.
 */
export function analyzeTerrainProfile(
  input: TerrainProfileAnalysisInput,
): CalculationResult<TerrainProfileAnalysisValue> {
  validateTerrainInput(input);

  const first = input.profile[0] as TerrainProfilePoint;
  const last = input.profile[input.profile.length - 1] as TerrainProfilePoint;
  const pathDistanceMeters = last.distanceFromTransmitterMeters;

  const effectiveEarthRadiusFactor =
    input.effectiveEarthRadiusFactor ?? STANDARD_EFFECTIVE_EARTH_RADIUS_FACTOR;
  const effectiveEarthRadiusMeters = MEAN_EARTH_RADIUS_METERS * effectiveEarthRadiusFactor;
  const requiredClearanceRatio = input.requiredFresnelClearanceRatio ?? 0.6;
  const wavelengthMeters = SPEED_OF_LIGHT_METERS_PER_SECOND / input.frequencyHz;
  const transmitterElevationMetersAmsl =
    first.groundElevationMetersAmsl + input.transmitterAntennaHeightMetersAgl;
  const receiverElevationMetersAmsl =
    last.groundElevationMetersAmsl + input.receiverAntennaHeightMetersAgl;

  const analyzedPoints = input.profile.map((point): AnalyzedTerrainPoint => {
    const d1 = point.distanceFromTransmitterMeters;
    const d2 = pathDistanceMeters - d1;
    const positionRatio = d1 / pathDistanceMeters;
    const lineOfSightElevationMetersAmsl =
      transmitterElevationMetersAmsl +
      (receiverElevationMetersAmsl - transmitterElevationMetersAmsl) * positionRatio;
    const earthCurvatureBulgeMeters = (d1 * d2) / (2 * effectiveEarthRadiusMeters);
    const obstructionHeightMetersAgl = point.obstructionHeightMetersAgl ?? 0;
    const effectiveObstructionElevationMetersAmsl =
      point.groundElevationMetersAmsl + obstructionHeightMetersAgl + earthCurvatureBulgeMeters;
    const lineOfSightClearanceMeters =
      lineOfSightElevationMetersAmsl - effectiveObstructionElevationMetersAmsl;
    const firstFresnelRadiusMeters =
      d1 === 0 || d2 === 0 ? 0 : Math.sqrt((wavelengthMeters * d1 * d2) / pathDistanceMeters);
    const fresnelClearanceRatio =
      firstFresnelRadiusMeters === 0 ? null : lineOfSightClearanceMeters / firstFresnelRadiusMeters;
    const requiredFresnelClearanceMeters = firstFresnelRadiusMeters * requiredClearanceRatio;
    return {
      distanceFromTransmitterMeters: d1,
      groundElevationMetersAmsl: point.groundElevationMetersAmsl,
      obstructionHeightMetersAgl,
      earthCurvatureBulgeMeters,
      effectiveObstructionElevationMetersAmsl,
      lineOfSightElevationMetersAmsl,
      lineOfSightClearanceMeters,
      firstFresnelRadiusMeters,
      fresnelClearanceRatio,
      requiredFresnelClearanceMeters,
      clearanceDeficitMeters: Math.max(
        0,
        requiredFresnelClearanceMeters - lineOfSightClearanceMeters,
      ),
    };
  });

  const indexedPoints = analyzedPoints.map((point, index) => ({ point, index }));
  const interiorPoints = indexedPoints.slice(1, -1);
  const endpointObstructionPoints = indexedPoints.filter(({ index }) => {
    const isEndpoint = index === 0 || index === analyzedPoints.length - 1;
    return isEndpoint && (input.profile[index]?.obstructionHeightMetersAgl ?? 0) > 0;
  });
  const verdictPoints = indexedPoints.filter(({ index }) => {
    const isInterior = index > 0 && index < analyzedPoints.length - 1;
    return isInterior || (input.profile[index]?.obstructionHeightMetersAgl ?? 0) > 0;
  });
  let criticalPointIndex: number | null = null;
  let criticalClearanceRatio = Number.POSITIVE_INFINITY;
  let maximumClearanceDeficitMeters = 0;
  for (const candidate of verdictPoints) {
    maximumClearanceDeficitMeters = Math.max(
      maximumClearanceDeficitMeters,
      candidate.point.clearanceDeficitMeters,
    );
  }
  for (const candidate of interiorPoints) {
    const ratio = candidate.point.fresnelClearanceRatio;
    if (ratio !== null && ratio < criticalClearanceRatio) {
      criticalPointIndex = candidate.index;
      criticalClearanceRatio = ratio;
    }
  }
  const minimumLineOfSightClearanceMeters =
    verdictPoints.length === 0
      ? null
      : Math.min(...verdictPoints.map(({ point }) => point.lineOfSightClearanceMeters));
  const ratios = interiorPoints.flatMap(({ point }) =>
    point.fresnelClearanceRatio === null ? [] : [point.fresnelClearanceRatio],
  );
  const minimumFresnelClearanceRatio = ratios.length === 0 ? null : Math.min(...ratios);
  const blockingEndpointObstructions = endpointObstructionPoints.filter(
    ({ point }) => point.lineOfSightClearanceMeters < 0,
  );

  const provenance = collectProvenance(input);
  const warnings: CalculationWarning[] = [...missingProvenanceWarning(provenance)];
  for (const { index } of blockingEndpointObstructions) {
    warnings.push({
      code: "ENDPOINT_OBSTRUCTION_INFLUENCES_VERDICT",
      severity: "warning",
      field: `profile[${index}].obstructionHeightMetersAgl`,
      message:
        "An endpoint obstruction extends above its antenna phase center and is included in line-of-sight and Fresnel-clearance verdicts; endpoint ground remains excluded.",
    });
  }
  if (effectiveEarthRadiusFactor < 0.5 || effectiveEarthRadiusFactor > 2) {
    warnings.push({
      code: "UNUSUAL_EARTH_RADIUS_FACTOR",
      severity: "warning",
      field: "effectiveEarthRadiusFactor",
      message: `The effective-Earth-radius factor ${effectiveEarthRadiusFactor} is outside the typical planning range of 0.5 to 2.`,
    });
  }
  if (input.maximumRecommendedSampleSpacingMeters !== undefined) {
    const maximumSpacing = Math.max(
      ...input.profile.slice(1).map((point, index) => {
        const previous = input.profile[index] as TerrainProfilePoint;
        return point.distanceFromTransmitterMeters - previous.distanceFromTransmitterMeters;
      }),
    );
    if (maximumSpacing > input.maximumRecommendedSampleSpacingMeters) {
      warnings.push({
        code: "SPARSE_TERRAIN_PROFILE",
        severity: "warning",
        field: "profile",
        message: `Maximum sample spacing is ${maximumSpacing} m, exceeding the recommended ${input.maximumRecommendedSampleSpacingMeters} m. Narrow obstructions may be missed.`,
      });
    }
  }

  return calculationResult(
    {
      pathDistanceMeters,
      transmitterElevationMetersAmsl,
      receiverElevationMetersAmsl,
      effectiveEarthRadiusMeters,
      lineOfSightClear:
        minimumLineOfSightClearanceMeters === null || minimumLineOfSightClearanceMeters >= 0,
      meetsRequiredFresnelClearance:
        blockingEndpointObstructions.length === 0 &&
        (minimumFresnelClearanceRatio === null ||
          minimumFresnelClearanceRatio >= requiredClearanceRatio),
      minimumLineOfSightClearanceMeters,
      minimumFresnelClearanceRatio,
      maximumClearanceDeficitMeters,
      criticalPointIndex,
      points: analyzedPoints,
    },
    {
      id: "terrain-los-effective-earth",
      version: "1.0.0",
      assumptions: [
        `Spherical Earth with effective-radius factor ${effectiveEarthRadiusFactor}`,
        SPHERICAL_GEODESY_WGS84_ERROR_ASSUMPTION,
        "Terrain elevations are AMSL and obstruction heights are AGL",
        `Required first-Fresnel-zone clearance is ${requiredClearanceRatio * 100}%`,
        "The radio line of sight is a straight line between antenna phase centers",
      ],
    },
    provenance,
    warnings,
  );
}
