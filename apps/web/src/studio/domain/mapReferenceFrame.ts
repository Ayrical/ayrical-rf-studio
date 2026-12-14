// RF-native reference frame (design review section B). The bundled Natural Earth
// basemap is deliberately sparse, so the map cannot lean on cartography for scale.
// It earns its scale instead: range rings around the selected site, distance and
// bearing on the selected path, and an honest note where the basemap runs out.
//
// Every distance here is a geodesic distance from @ayrical-rf/map-core — the same
// sphere the RF path solution and the coordinate-plausibility check use — so a
// ring labelled "10 km" is 10 km on the ground, not 10 km of screen at the
// equator. Pure geometry and formatting; MapCanvas renders the result.

import { sphericalDestination } from "@ayrical-rf/map-core";
import type { BasemapMode } from "./mapContext";
import { formatDistance, type UnitSystem } from "./units";

export interface RangeRing {
  readonly radiusMeters: number;
  readonly label: string;
}

/** Four rings read as a scale; three read as decoration, five as clutter. */
export const RANGE_RING_COUNT = 4;

const METERS_PER_MILE = 1_609.344;

// Round numbers in the reader's own unit system. An engineer reading "2.5 km"
// or "5 mi" can multiply by eye; "2.34 km" forces arithmetic.
const METRIC_STEPS_METERS = [
  25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000,
  1_000_000,
] as const;
const IMPERIAL_STEPS_MILES = [
  0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500,
] as const;

function stepLadder(system: UnitSystem): readonly number[] {
  return system === "imperial"
    ? IMPERIAL_STEPS_MILES.map((miles) => miles * METERS_PER_MILE)
    : METRIC_STEPS_METERS;
}

/**
 * Choose ring radii for the current camera: the largest round step whose full set
 * of four rings still fits inside `visibleRadiusMeters` (half the shorter viewport
 * dimension). Zoomed further out than the coarsest step, the ladder saturates
 * rather than inventing a number nobody would draw.
 */
export function planRangeRings(
  visibleRadiusMeters: number,
  system: UnitSystem = "metric",
): readonly RangeRing[] {
  if (!Number.isFinite(visibleRadiusMeters) || visibleRadiusMeters <= 0) return [];
  const ladder = stepLadder(system);
  const target = visibleRadiusMeters / RANGE_RING_COUNT;
  let step = ladder[0] as number;
  for (const candidate of ladder) {
    if (candidate <= target) step = candidate;
  }
  return Array.from({ length: RANGE_RING_COUNT }, (_, index) => {
    const radiusMeters = step * (index + 1);
    return { radiusMeters, label: formatDistance(radiusMeters, system) };
  });
}

export interface RingPosition {
  readonly longitude: number;
  readonly latitude: number;
}

/** Vertices per ring: 1 every 5° of azimuth reads as a smooth circle at any zoom. */
const RING_VERTICES = 72;

function unwrapNear(longitude: number, reference: number): number {
  let delta = longitude - reference;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  return reference + delta;
}

export interface RingFeatureCollection {
  readonly type: "FeatureCollection";
  readonly features: ReadonlyArray<{
    readonly type: "Feature";
    readonly properties: { readonly radiusMeters: number };
    readonly geometry: { readonly type: "LineString"; readonly coordinates: number[][] };
  }>;
}

/**
 * Geodesically correct rings as GeoJSON. Longitudes are unwrapped relative to the
 * centre rather than normalized to ±180 so a ring straddling the antimeridian draws
 * as a ring instead of smearing across the whole world.
 */
export function buildRangeRings(
  center: RingPosition,
  rings: readonly RangeRing[],
): RingFeatureCollection {
  return {
    type: "FeatureCollection",
    features: rings.map(({ radiusMeters }) => ({
      type: "Feature" as const,
      properties: { radiusMeters },
      geometry: {
        type: "LineString" as const,
        coordinates: Array.from({ length: RING_VERTICES + 1 }, (_, index) => {
          const bearing = (index % RING_VERTICES) * (360 / RING_VERTICES);
          const point = sphericalDestination(center, bearing, radiusMeters);
          return [unwrapNear(point.longitude, center.longitude), point.latitude];
        }),
      },
    })),
  };
}

/**
 * Where each ring's label sits: due north of the centre, the convention on every
 * radar and range-scale display, and the one bearing the site's own name chip
 * (which flies east or west) never occupies.
 */
export function rangeRingLabelAnchor(center: RingPosition, radiusMeters: number): RingPosition {
  const point = sphericalDestination(center, 0, radiusMeters);
  return { longitude: unwrapNear(point.longitude, center.longitude), latitude: point.latitude };
}

/**
 * The compact path chip: distance and initial bearing, the two numbers the
 * inspector already reports for the selected link, on the line itself.
 */
export function formatPathFurniture(
  distanceMeters: number,
  initialBearingDegrees: number | null,
  system: UnitSystem,
): string {
  const distance = formatDistance(distanceMeters, system);
  if (initialBearingDegrees === null) return distance;
  return `${distance} · ${initialBearingDegrees.toFixed(1)}° true`;
}

/**
 * Natural Earth 1:110m carries no feature below scalerank 4 (see build-basemap.mjs),
 * which runs out of content around z8. Past that the bundled basemap is honestly
 * empty rather than broken, and the UI should say so instead of letting an engineer
 * conclude the area is unmapped.
 */
export const BUNDLED_BASEMAP_DETAIL_MAX_ZOOM = 8;

export function bundledBasemapOutOfDetail(basemap: BasemapMode, zoom: number): boolean {
  return basemap === "offline" && Number.isFinite(zoom) && zoom > BUNDLED_BASEMAP_DETAIL_MAX_ZOOM;
}
