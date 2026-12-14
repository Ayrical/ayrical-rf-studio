import type { Wgs84BoundingBox, Wgs84Coverage, Wgs84Polygon, Wgs84Position } from "./types.js";

export const WEB_MERCATOR_MAX_LATITUDE = 85.0511287798066;
export const EARTH_MEAN_RADIUS_METERS = 6_371_008.8;
export const MAX_POLYGON_RINGS = 128;
export const MAX_POLYGON_VERTICES = 100_000;

function finite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
}

export function assertWgs84Position(position: Wgs84Position, label = "position"): void {
  finite(position.longitude, `${label}.longitude`);
  finite(position.latitude, `${label}.latitude`);
  if (position.longitude < -180 || position.longitude > 180)
    throw new RangeError(`${label}.longitude must be between -180 and 180`);
  if (position.latitude < -90 || position.latitude > 90)
    throw new RangeError(`${label}.latitude must be between -90 and 90`);
}

export function assertWgs84BoundingBox(box: Wgs84BoundingBox): void {
  if (box.type !== "bbox") throw new TypeError("Coverage must have bbox type");
  assertWgs84Position({ longitude: box.west, latitude: box.south }, "bbox southwest");
  assertWgs84Position({ longitude: box.east, latitude: box.north }, "bbox northeast");
  if (box.south >= box.north) throw new RangeError("bbox south must be less than north");
  if (box.west === box.east || Math.abs(box.west - box.east) === 360)
    throw new RangeError("bbox west and east must differ; full-world boxes are not supported");
}

function positionsEqual(left: Wgs84Position, right: Wgs84Position): boolean {
  return left.longitude === right.longitude && left.latitude === right.latitude;
}

export function assertWgs84Polygon(
  polygon: Wgs84Polygon,
  maxVertices = MAX_POLYGON_VERTICES,
): void {
  if (polygon.type !== "polygon" || !Array.isArray(polygon.rings))
    throw new TypeError("Coverage must have polygon type and rings");
  if (!Number.isSafeInteger(maxVertices) || maxVertices < 4 || maxVertices > MAX_POLYGON_VERTICES)
    throw new RangeError(`maxVertices must be between 4 and ${MAX_POLYGON_VERTICES}`);
  if (polygon.rings.length === 0 || polygon.rings.length > MAX_POLYGON_RINGS)
    throw new RangeError(`polygon must have between 1 and ${MAX_POLYGON_RINGS} rings`);
  let count = 0;
  polygon.rings.forEach((ring, ringIndex) => {
    if (!Array.isArray(ring) || ring.length < 4)
      throw new RangeError(`polygon ring ${ringIndex} must contain at least four positions`);
    count += ring.length;
    if (count > maxVertices) throw new RangeError("polygon exceeds the vertex safety limit");
    ring.forEach((position, index) => {
      assertWgs84Position(position, `polygon.rings[${ringIndex}][${index}]`);
    });
    const first = ring[0];
    const last = ring.at(-1);
    if (!first || !last || !positionsEqual(first, last))
      throw new RangeError(`polygon ring ${ringIndex} must be closed`);
    if (
      new Set(ring.slice(0, -1).map(({ longitude, latitude }) => `${longitude}:${latitude}`)).size <
      3
    )
      throw new RangeError(`polygon ring ${ringIndex} must contain three distinct vertices`);
  });
}

export function assertWgs84Coverage(
  coverage: Wgs84Coverage,
  maxVertices = MAX_POLYGON_VERTICES,
): void {
  if (coverage.type === "bbox") assertWgs84BoundingBox(coverage);
  else if (coverage.type === "polygon") assertWgs84Polygon(coverage, maxVertices);
  else throw new TypeError("Unsupported WGS84 coverage type");
}

export function longitudeSpanDegrees(box: Wgs84BoundingBox): number {
  assertWgs84BoundingBox(box);
  return box.west < box.east ? box.east - box.west : 360 - box.west + box.east;
}

export function bboxCrossesAntimeridian(box: Wgs84BoundingBox): boolean {
  assertWgs84BoundingBox(box);
  return box.west > box.east;
}

export function normalizeLongitude(longitude: number): number {
  finite(longitude, "longitude");
  const normalized = ((((longitude + 180) % 360) + 360) % 360) - 180;
  return normalized === -180 && longitude > 0 ? 180 : normalized;
}

function unwrapNear(longitude: number, reference: number): number {
  let delta = longitude - reference;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  return reference + delta;
}

const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const ANGULAR_EPSILON_RADIANS = 1e-12;

export interface SphericalGeodesic {
  readonly centralAngleRadians: number;
  readonly distanceMeters: number;
  readonly initialBearingDegrees: number | null;
  readonly finalBearingDegrees: number | null;
}

function normalizedBearing(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

function bearingRadians(
  fromLatitude: number,
  fromLongitude: number,
  toLatitude: number,
  toLongitude: number,
): number {
  const longitudeDelta = toLongitude - fromLongitude;
  return Math.atan2(
    Math.sin(longitudeDelta) * Math.cos(toLatitude),
    Math.cos(fromLatitude) * Math.sin(toLatitude) -
      Math.sin(fromLatitude) * Math.cos(toLatitude) * Math.cos(longitudeDelta),
  );
}

/** Spherical inverse geodesic used by map, RF, and terrain calculations. */
export function sphericalGeodesic(
  start: Wgs84Position,
  end: Wgs84Position,
  earthRadiusMeters = EARTH_MEAN_RADIUS_METERS,
): SphericalGeodesic {
  assertWgs84Position(start, "start");
  assertWgs84Position(end, "end");
  if (!Number.isFinite(earthRadiusMeters) || earthRadiusMeters <= 0)
    throw new RangeError("earthRadiusMeters must be greater than zero");
  const latitude1 = start.latitude * DEGREES_TO_RADIANS;
  const latitude2 = end.latitude * DEGREES_TO_RADIANS;
  const longitude1 = start.longitude * DEGREES_TO_RADIANS;
  const longitude2 = unwrapNear(end.longitude, start.longitude) * DEGREES_TO_RADIANS;
  const latitudeDelta = latitude2 - latitude1;
  const longitudeDelta = longitude2 - longitude1;
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2;
  const centralAngleRadians =
    2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(Math.max(0, 1 - haversine)));
  const bearingsDefined =
    centralAngleRadians > ANGULAR_EPSILON_RADIANS &&
    Math.abs(Math.PI - centralAngleRadians) > ANGULAR_EPSILON_RADIANS;
  return {
    centralAngleRadians,
    distanceMeters: earthRadiusMeters * centralAngleRadians,
    initialBearingDegrees: bearingsDefined
      ? normalizedBearing(
          bearingRadians(latitude1, longitude1, latitude2, longitude2) * RADIANS_TO_DEGREES,
        )
      : null,
    finalBearingDegrees: bearingsDefined
      ? normalizedBearing(
          bearingRadians(latitude2, longitude2, latitude1, longitude1) * RADIANS_TO_DEGREES + 180,
        )
      : null,
  };
}

/**
 * Direct (forward) spherical geodesic: the position reached by travelling
 * `distanceMeters` from `start` along `bearingDegrees`. The exact inverse of
 * `sphericalGeodesic`, on the same sphere, so anything drawn with it (range
 * rings, bearing ticks) agrees with the distances the RF path reports.
 *
 * Screen-space circles are NOT an acceptable substitute: Web Mercator's scale
 * factor is 1/cos(latitude), so a pixel circle drawn at 60°N understates the
 * north–south extent of a true constant-distance ring by a factor of two.
 */
export function sphericalDestination(
  start: Wgs84Position,
  bearingDegrees: number,
  distanceMeters: number,
  earthRadiusMeters = EARTH_MEAN_RADIUS_METERS,
): Wgs84Position {
  assertWgs84Position(start, "start");
  finite(bearingDegrees, "bearingDegrees");
  finite(distanceMeters, "distanceMeters");
  if (distanceMeters < 0) throw new RangeError("distanceMeters must not be negative");
  if (!Number.isFinite(earthRadiusMeters) || earthRadiusMeters <= 0)
    throw new RangeError("earthRadiusMeters must be greater than zero");
  const angularDistance = distanceMeters / earthRadiusMeters;
  if (angularDistance <= ANGULAR_EPSILON_RADIANS) return { ...start };
  const latitude1 = start.latitude * DEGREES_TO_RADIANS;
  const longitude1 = start.longitude * DEGREES_TO_RADIANS;
  const bearing = bearingDegrees * DEGREES_TO_RADIANS;
  const sinLatitude2 =
    Math.sin(latitude1) * Math.cos(angularDistance) +
    Math.cos(latitude1) * Math.sin(angularDistance) * Math.cos(bearing);
  const latitude2 = Math.asin(Math.min(1, Math.max(-1, sinLatitude2)));
  const longitude2 =
    longitude1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude1),
      Math.cos(angularDistance) - Math.sin(latitude1) * sinLatitude2,
    );
  return {
    longitude: normalizeLongitude(longitude2 * RADIANS_TO_DEGREES),
    latitude: latitude2 * RADIANS_TO_DEGREES,
  };
}

export function bboxContainsPosition(box: Wgs84BoundingBox, position: Wgs84Position): boolean {
  assertWgs84BoundingBox(box);
  assertWgs84Position(position);
  const insideLongitude =
    box.west < box.east
      ? position.longitude >= box.west && position.longitude <= box.east
      : position.longitude >= box.west || position.longitude <= box.east;
  return insideLongitude && position.latitude >= box.south && position.latitude <= box.north;
}

function ringContainsPosition(ring: readonly Wgs84Position[], position: Wgs84Position): boolean {
  let inside = false;
  const referenceLongitude = ring[0]?.longitude;
  if (referenceLongitude === undefined) return false;
  const x = unwrapNear(position.longitude, referenceLongitude);
  const y = position.latitude;
  for (let index = 0, prior = ring.length - 1; index < ring.length; prior = index++) {
    const current = ring[index];
    const previous = ring[prior];
    if (!current || !previous) continue;
    const currentX = unwrapNear(current.longitude, referenceLongitude);
    const previousX = unwrapNear(previous.longitude, referenceLongitude);
    const intersects =
      current.latitude > y !== previous.latitude > y &&
      x <
        ((previousX - currentX) * (y - current.latitude)) / (previous.latitude - current.latitude) +
          currentX;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function polygonContainsPosition(polygon: Wgs84Polygon, position: Wgs84Position): boolean {
  assertWgs84Polygon(polygon);
  assertWgs84Position(position);
  const exterior = polygon.rings[0];
  if (!exterior || !ringContainsPosition(exterior, position)) return false;
  return !polygon.rings.slice(1).some((hole) => ringContainsPosition(hole, position));
}

export function coverageContainsPosition(
  coverage: Wgs84Coverage,
  position: Wgs84Position,
): boolean {
  return coverage.type === "bbox"
    ? bboxContainsPosition(coverage, position)
    : polygonContainsPosition(coverage, position);
}

export function haversineDistanceMeters(start: Wgs84Position, end: Wgs84Position): number {
  return sphericalGeodesic(start, end).distanceMeters;
}

export function interpolateWgs84(
  start: Wgs84Position,
  end: Wgs84Position,
  fraction: number,
): Wgs84Position {
  assertWgs84Position(start, "start");
  assertWgs84Position(end, "end");
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
    throw new RangeError("fraction must be between 0 and 1");
  if (fraction === 0) return { ...start };
  if (fraction === 1) return { ...end };
  const latitude1 = start.latitude * DEGREES_TO_RADIANS;
  const longitude1 = start.longitude * DEGREES_TO_RADIANS;
  const latitude2 = end.latitude * DEGREES_TO_RADIANS;
  const longitude2 = unwrapNear(end.longitude, start.longitude) * DEGREES_TO_RADIANS;
  const angle = sphericalGeodesic(start, end).centralAngleRadians;
  if (angle <= ANGULAR_EPSILON_RADIANS) return { ...start };
  if (Math.abs(Math.PI - angle) <= ANGULAR_EPSILON_RADIANS)
    throw new RangeError("Cannot interpolate antipodal positions without choosing a great circle");
  const sinAngle = Math.sin(angle);
  const startWeight = Math.sin((1 - fraction) * angle) / sinAngle;
  const endWeight = Math.sin(fraction * angle) / sinAngle;
  const x =
    startWeight * Math.cos(latitude1) * Math.cos(longitude1) +
    endWeight * Math.cos(latitude2) * Math.cos(longitude2);
  const y =
    startWeight * Math.cos(latitude1) * Math.sin(longitude1) +
    endWeight * Math.cos(latitude2) * Math.sin(longitude2);
  const z = startWeight * Math.sin(latitude1) + endWeight * Math.sin(latitude2);
  const interpolatedLongitude = normalizeLongitude(Math.atan2(y, x) * RADIANS_TO_DEGREES);
  return {
    longitude:
      Math.abs(Math.abs(interpolatedLongitude) - 180) <= 1e-12 ? 180 : interpolatedLongitude,
    latitude: Math.atan2(z, Math.hypot(x, y)) * RADIANS_TO_DEGREES,
  };
}
