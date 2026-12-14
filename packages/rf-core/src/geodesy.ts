import { MEAN_EARTH_RADIUS_METERS, SPHERICAL_GEODESY_WGS84_ERROR_ASSUMPTION } from "./constants.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, DataProvenance, GeographicCoordinate } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

const ANGULAR_EPSILON_RADIANS = 1e-12;

export interface GeodesicInput {
  readonly from: GeographicCoordinate;
  readonly to: GeographicCoordinate;
  readonly earthRadiusMeters?: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface GeodesicValue {
  readonly distanceMeters: number;
  /** Clockwise from true north. Null when direction is mathematically undefined. */
  readonly initialBearingDegrees: number | null;
  /** Arrival bearing, clockwise from true north. Null when direction is undefined. */
  readonly finalBearingDegrees: number | null;
  readonly centralAngleRadians: number;
}

/**
 * Calculates great-circle distance and bearings using a spherical-Earth haversine model.
 * This is not an ellipsoidal WGS 84 inverse-geodesic calculation.
 */
export function calculateGeodesic(input: GeodesicInput): CalculationResult<GeodesicValue> {
  const validation = new ValidationCollector();
  validation.range("from.latitudeDegrees", input.from.latitudeDegrees, -90, 90);
  validation.range("from.longitudeDegrees", input.from.longitudeDegrees, -180, 180);
  validation.range("to.latitudeDegrees", input.to.latitudeDegrees, -90, 90);
  validation.range("to.longitudeDegrees", input.to.longitudeDegrees, -180, 180);
  if (input.earthRadiusMeters !== undefined) {
    validation.greaterThan("earthRadiusMeters", input.earthRadiusMeters, 0);
  }
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  const radius = input.earthRadiusMeters ?? MEAN_EARTH_RADIUS_METERS;
  const geodesic = sphericalGeodesic(
    { latitude: input.from.latitudeDegrees, longitude: input.from.longitudeDegrees },
    { latitude: input.to.latitudeDegrees, longitude: input.to.longitudeDegrees },
    radius,
  );
  const centralAngle = geodesic.centralAngleRadians;

  const warnings = [...missingProvenanceWarning(input.provenance)];
  const { initialBearingDegrees, finalBearingDegrees } = geodesic;
  if (
    centralAngle <= ANGULAR_EPSILON_RADIANS ||
    Math.abs(Math.PI - centralAngle) <= ANGULAR_EPSILON_RADIANS
  ) {
    warnings.push({
      code: centralAngle <= ANGULAR_EPSILON_RADIANS ? "COINCIDENT_POINTS" : "ANTIPODAL_POINTS",
      severity: "warning",
      message:
        centralAngle <= ANGULAR_EPSILON_RADIANS
          ? "The points coincide, so bearings are undefined."
          : "The points are antipodal, so there is no unique great-circle bearing.",
    });
  }

  return calculationResult(
    {
      distanceMeters: geodesic.distanceMeters,
      initialBearingDegrees,
      finalBearingDegrees,
      centralAngleRadians: centralAngle,
    },
    {
      id: "spherical-haversine",
      version: "1.0.0",
      assumptions: [
        `Spherical Earth with radius ${radius} m`,
        SPHERICAL_GEODESY_WGS84_ERROR_ASSUMPTION,
        "Bearings are referenced to true north",
      ],
    },
    input.provenance,
    warnings,
  );
}

import { sphericalGeodesic } from "@ayrical-rf/map-core";
