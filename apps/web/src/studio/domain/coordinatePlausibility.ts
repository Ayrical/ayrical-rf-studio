// Coordinate plausibility — the map's data-safety net. A misplaced site (a
// transposed longitude sign, a swapped lat/lon, an unset 0,0) silently corrupts
// every downstream distance, terrain, and link-budget result. These checks
// surface such a point in the UI at entry time instead of plotting it quietly.
//
// Geodesy is reused from @ayrical-rf/map-core (the same inverse geodesic the RF and
// terrain layers use). The on-land test ray-casts against the bundled Natural
// Earth land polygons; it is deliberately coarse (110m context data) — it exists
// to catch gross open-ocean mistakes, not to adjudicate a shoreline.

import { haversineDistanceMeters, sphericalGeodesic } from "@ayrical-rf/map-core";
import { bundledBasemap } from "../data/basemap";
import type { UnitSystem } from "./units";

const METERS_TO_MILES = 0.000_621_371_192;
const METERS_TO_KILOMETERS = 0.001;
// ~500 mi. Beyond this from every planned site, a new point is probably a sign
// error rather than a real remote site — worth a confirm, not a block.
const FAR_FROM_PROJECT_METERS = 500 / METERS_TO_MILES;
const NULL_ISLAND_DEGREES = 0.5;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

export interface PlausibilitySite {
  readonly code?: string;
  readonly name: string;
  readonly longitude: number;
  readonly latitude: number;
}

export interface PlausibilityInput {
  readonly longitude: number;
  readonly latitude: number;
  readonly sites: readonly PlausibilitySite[];
}

export type PlausibilityWarningCode = "null-island" | "open-ocean" | "far-from-project";

export interface PlausibilityWarning {
  readonly code: PlausibilityWarningCode;
  readonly message: string;
}

export interface CoordinatePlausibility {
  readonly level: "ok" | "warning";
  readonly warnings: readonly PlausibilityWarning[];
  /** Human context line, e.g. "≈ 4.2 mi NE of GLD-01 · near Denver". */
  readonly context: string | null;
}

function compassBearing(bearingDegrees: number | null): string {
  if (bearingDegrees === null) return "";
  const index = Math.round(((bearingDegrees % 360) + 360) / 45) % 8;
  return COMPASS[index] ?? "N";
}

function ringContains(ring: readonly number[][], longitude: number, latitude: number): boolean {
  let inside = false;
  for (let index = 0, prior = ring.length - 1; index < ring.length; prior = index++) {
    const current = ring[index];
    const previous = ring[prior];
    if (!current || !previous) continue;
    const [currentX, currentY] = current;
    const [previousX, previousY] = previous;
    if (
      currentX === undefined ||
      currentY === undefined ||
      previousX === undefined ||
      previousY === undefined
    )
      continue;
    const straddles = currentY > latitude !== previousY > latitude;
    if (
      straddles &&
      longitude <
        ((previousX - currentX) * (latitude - currentY)) / (previousY - currentY) + currentX
    )
      inside = !inside;
  }
  return inside;
}

function polygonContains(
  rings: readonly (readonly number[][])[],
  longitude: number,
  latitude: number,
): boolean {
  const exterior = rings[0];
  if (!exterior || !ringContains(exterior, longitude, latitude)) return false;
  // Inside the outer ring but inside a hole (an enclosed water body) → not land.
  return !rings.slice(1).some((hole) => ringContains(hole, longitude, latitude));
}

/** True when the point falls on a bundled Natural Earth land polygon. */
export function isOnLand(longitude: number, latitude: number): boolean {
  for (const feature of bundledBasemap.land.features) {
    const geometry = feature.geometry;
    if (geometry.type === "Polygon") {
      if (polygonContains(geometry.coordinates, longitude, latitude)) return true;
    } else {
      for (const polygon of geometry.coordinates) {
        if (polygonContains(polygon, longitude, latitude)) return true;
      }
    }
  }
  return false;
}

function formatDistance(meters: number, unitSystem: UnitSystem): string {
  const distance = meters * (unitSystem === "metric" ? METERS_TO_KILOMETERS : METERS_TO_MILES);
  const value = distance < 10 ? distance.toFixed(1) : String(Math.round(distance));
  return `${value} ${unitSystem === "metric" ? "km" : "mi"}`;
}

function nearestSite(input: PlausibilityInput): { site: PlausibilitySite; meters: number } | null {
  let best: { site: PlausibilitySite; meters: number } | null = null;
  for (const site of input.sites) {
    const meters = haversineDistanceMeters(
      { longitude: input.longitude, latitude: input.latitude },
      { longitude: site.longitude, latitude: site.latitude },
    );
    if (!best || meters < best.meters) best = { site, meters };
  }
  return best;
}

function siteLabel(site: PlausibilitySite): string {
  return site.code ?? site.name;
}

function nearestPlaceName(longitude: number, latitude: number): string | null {
  let bestName: string | null = null;
  let bestMeters = Number.POSITIVE_INFINITY;
  for (const feature of bundledBasemap.places.features) {
    const [placeLongitude, placeLatitude] = feature.geometry.coordinates;
    const meters = haversineDistanceMeters(
      { longitude, latitude },
      { longitude: placeLongitude, latitude: placeLatitude },
    );
    if (meters < bestMeters) {
      bestMeters = meters;
      const name = feature.properties.name;
      bestName = typeof name === "string" ? name : null;
    }
  }
  // Only worth naming when reasonably close (< ~150 mi); otherwise it misleads.
  return bestMeters < 150 / METERS_TO_MILES ? bestName : null;
}

export function evaluateCoordinatePlausibility(
  input: PlausibilityInput,
  unitSystem: UnitSystem = "imperial",
): CoordinatePlausibility {
  const { longitude, latitude } = input;
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    return { level: "warning", warnings: [], context: null };
  }

  const warnings: PlausibilityWarning[] = [];
  if (Math.abs(longitude) < NULL_ISLAND_DEGREES && Math.abs(latitude) < NULL_ISLAND_DEGREES) {
    warnings.push({
      code: "null-island",
      message: "Coordinates sit at 0°, 0° (null island) — this usually means they were never set.",
    });
  }

  const nearest = nearestSite(input);
  if (nearest && nearest.meters > FAR_FROM_PROJECT_METERS) {
    warnings.push({
      code: "far-from-project",
      message: `≈ ${formatDistance(nearest.meters, unitSystem)} from the nearest planned site (${siteLabel(nearest.site)}) — check the longitude sign or a swapped lat/lon.`,
    });
  }

  if (!isOnLand(longitude, latitude)) {
    warnings.push({
      code: "open-ocean",
      message: "This point falls in open water — check the longitude sign or the lat/lon order.",
    });
  }

  let context: string | null = null;
  if (nearest && nearest.meters <= FAR_FROM_PROJECT_METERS && nearest.meters > 0) {
    // Compass direction of the new point as seen FROM the nearest site.
    const fromSite = sphericalGeodesic(
      { longitude: nearest.site.longitude, latitude: nearest.site.latitude },
      { longitude, latitude },
    );
    const direction = compassBearing(fromSite.initialBearingDegrees);
    context = `≈ ${formatDistance(nearest.meters, unitSystem)} ${direction} of ${siteLabel(nearest.site)}`;
    const place = nearestPlaceName(longitude, latitude);
    if (place) context += ` · near ${place}`;
  } else if (!nearest) {
    const place = nearestPlaceName(longitude, latitude);
    if (place) context = `near ${place}`;
  }

  return { level: warnings.length > 0 ? "warning" : "ok", warnings, context };
}
