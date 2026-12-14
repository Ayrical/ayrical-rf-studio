import type { PlannedLink, Site } from "../types";

export type MapViewport =
  | { readonly kind: "empty"; readonly center: [number, number]; readonly zoom: number }
  | { readonly kind: "single"; readonly center: [number, number]; readonly zoom: number }
  | {
      readonly kind: "bounds";
      readonly southwest: [number, number];
      readonly northeast: [number, number];
    };

export interface MapBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

/**
 * Return the equivalent longitude closest to a reference longitude. The result
 * may intentionally fall outside [-180, 180] so a renderer follows the short
 * path across the antimeridian instead of drawing around the world.
 */
export function unwrapLongitudeNear(longitude: number, reference: number): number {
  return longitude + 360 * Math.round((reference - longitude) / 360);
}

export interface LongitudeArc {
  /** Western end of the arc, one of the supplied longitudes. */
  readonly west: number;
  /** Eastern end of the arc, one of the supplied longitudes; below `west` when the arc wraps. */
  readonly east: number;
  /** Arc width in degrees, from 0 to 360. */
  readonly spanDegrees: number;
}

/**
 * Minimum arc covering every longitude. Longitude is circular, so the arc is the
 * whole circle minus its widest empty gap: sites straddling the antimeridian yield a
 * wrapped arc (`west > east`) rather than a near-global span. Ties keep the arc that
 * does not wrap, so ordinary projects return their exact minimum and maximum inputs.
 */
export function minimumLongitudeArc(longitudes: readonly number[]): LongitudeArc {
  const sorted = [...longitudes].sort((a, b) => a - b);
  const first = sorted[0];
  const last = sorted.at(-1);
  if (first === undefined || last === undefined) return { west: 0, east: 0, spanDegrees: 0 };
  let west = first;
  let east = last;
  // Seed with the gap that spans the antimeridian, so a non-crossing set keeps min/max.
  let widestGap = 360 - (last - first);
  for (let index = 1; index < sorted.length; index += 1) {
    const gap = (sorted[index] as number) - (sorted[index - 1] as number);
    if (gap > widestGap) {
      widestGap = gap;
      west = sorted[index] as number;
      east = sorted[index - 1] as number;
    }
  }
  return { west, east, spanDegrees: 360 - widestGap };
}

function minimumLongitudeBounds(longitudes: readonly number[]): readonly [number, number] {
  const { west, spanDegrees } = minimumLongitudeArc(longitudes);
  return [west, west + spanDegrees];
}

export function projectMapViewport(sites: readonly Site[]): MapViewport {
  if (sites.length === 0) return { kind: "empty", center: [-98.5, 39.5], zoom: 3 };
  const first = sites[0];
  if (!first) return { kind: "empty", center: [-98.5, 39.5], zoom: 3 };
  if (sites.length === 1) return { kind: "single", center: first.coordinates, zoom: 13 };
  const bounds = sitesBounds(sites);
  if (!bounds) return { kind: "single", center: first.coordinates, zoom: 13 };
  if (bounds.west === bounds.east && bounds.south === bounds.north)
    return { kind: "single", center: first.coordinates, zoom: 13 };
  return {
    kind: "bounds",
    southwest: [bounds.west, bounds.south],
    northeast: [bounds.east, bounds.north],
  };
}

/** Axis-aligned bounds enclosing every site, or null when there are none. */
export function sitesBounds(sites: readonly Site[]): MapBounds | null {
  const first = sites[0];
  if (!first) return null;
  const [west, east] = minimumLongitudeBounds(sites.map(({ coordinates }) => coordinates[0]));
  let south = first.coordinates[1];
  let north = south;
  for (const site of sites.slice(1)) {
    south = Math.min(south, site.coordinates[1]);
    north = Math.max(north, site.coordinates[1]);
  }
  return { west, south, east, north };
}

/** Bounds enclosing a link's two endpoints, or null when either is missing. */
export function linkBounds(sites: readonly Site[], link: PlannedLink): MapBounds | null {
  const a = sites.find((site) => site.id === link.endpointIds[0]);
  const b = sites.find((site) => site.id === link.endpointIds[1]);
  if (!a || !b) return null;
  const bLongitude = unwrapLongitudeNear(b.coordinates[0], a.coordinates[0]);
  return {
    west: Math.min(a.coordinates[0], bLongitude),
    south: Math.min(a.coordinates[1], b.coordinates[1]),
    east: Math.max(a.coordinates[0], bLongitude),
    north: Math.max(a.coordinates[1], b.coordinates[1]),
  };
}

/** Stable signature of the SET of site ids — changes only on add/remove. */
export function siteIdSignature(sites: readonly Site[]): string {
  return sites
    .map((site) => site.id)
    .sort()
    .join("|");
}

export function positionInBounds(bounds: MapBounds, longitude: number, latitude: number): boolean {
  if (latitude < bounds.south || latitude > bounds.north) return false;
  const east = bounds.east < bounds.west ? bounds.east + 360 : bounds.east;
  const firstCandidate = longitude + 360 * Math.floor((bounds.west - longitude) / 360);
  return (
    (firstCandidate >= bounds.west && firstCandidate <= east) ||
    (firstCandidate + 360 >= bounds.west && firstCandidate + 360 <= east)
  );
}

export interface NetworkLinkProperties {
  readonly id: string;
  readonly name: string;
  readonly status: PlannedLink["status"];
  readonly frequencyGhz: number;
  readonly distanceMeters: number;
  readonly analysisStatus: PlannedLink["analysisStatus"];
}

export interface NetworkFeatureCollection {
  readonly type: "FeatureCollection";
  readonly features: ReadonlyArray<{
    readonly type: "Feature";
    readonly id: string;
    readonly properties: NetworkLinkProperties;
    readonly geometry: { readonly type: "LineString"; readonly coordinates: number[][] };
  }>;
}

export interface SiteFeatureCollection {
  readonly type: "FeatureCollection";
  readonly features: ReadonlyArray<{
    readonly type: "Feature";
    readonly id: string;
    readonly properties: {
      readonly id: string;
      readonly status: Site["status"];
    };
    readonly geometry: { readonly type: "Point"; readonly coordinates: [number, number] };
  }>;
}

/** Site cores rendered by MapLibre's WebGL projection, the same pipeline as links. */
export function buildSiteFeatures(sites: readonly Site[]): SiteFeatureCollection {
  return {
    type: "FeatureCollection",
    features: sites.map((site) => ({
      type: "Feature",
      id: site.id,
      properties: { id: site.id, status: site.status },
      geometry: { type: "Point", coordinates: site.coordinates },
    })),
  };
}

export interface ProjectedEndpointDelta {
  readonly linkId: string;
  readonly endpoint: 0 | 1;
  readonly dx: number;
  readonly dy: number;
}

/**
 * Pixel-space invariant for the two separately rendered sources. Each link
 * endpoint and site core is independently projected so fractional zoom, DPR,
 * pitch, and antimeridian-aware projectors can be exercised by tests.
 */
export function projectedEndpointDeltas(
  project: (coordinates: [number, number]) => { readonly x: number; readonly y: number },
  sites: readonly Site[],
  links: readonly PlannedLink[],
): ProjectedEndpointDelta[] {
  const siteFeatures = new Map(
    buildSiteFeatures(sites).features.map((feature) => [feature.id, feature]),
  );
  const result: ProjectedEndpointDelta[] = [];
  for (const feature of buildNetworkFeatures(sites, links).features) {
    feature.geometry.coordinates.forEach((coordinates, endpoint) => {
      const siteId = links.find(({ id }) => id === feature.id)?.endpointIds[endpoint];
      const siteCoordinates = siteId ? siteFeatures.get(siteId)?.geometry.coordinates : undefined;
      if (!siteCoordinates) return;
      const linePixel = project(coordinates as [number, number]);
      const sitePixel = project([
        unwrapLongitudeNear(siteCoordinates[0], coordinates[0] as number),
        siteCoordinates[1],
      ]);
      result.push({
        linkId: feature.id,
        endpoint: endpoint as 0 | 1,
        dx: linePixel.x - sitePixel.x,
        dy: linePixel.y - sitePixel.y,
      });
    });
  }
  return result;
}

/**
 * Every renderable link as one FeatureCollection. A link is renderable only when
 * BOTH endpoints resolve to a site — a dangling link is dropped, never drawn to
 * a fabricated point. Feature `id` mirrors the link id so MapLibre feature-state
 * (hover / selected) keys directly off it.
 */
export function buildNetworkFeatures(
  sites: readonly Site[],
  links: readonly PlannedLink[],
): NetworkFeatureCollection {
  const byId = new Map(sites.map((site) => [site.id, site]));
  const features: NetworkFeatureCollection["features"][number][] = [];
  for (const link of links) {
    const a = byId.get(link.endpointIds[0]);
    const b = byId.get(link.endpointIds[1]);
    if (!a || !b) continue;
    const bCoordinates: [number, number] = [
      unwrapLongitudeNear(b.coordinates[0], a.coordinates[0]),
      b.coordinates[1],
    ];
    features.push({
      type: "Feature",
      id: link.id,
      properties: {
        id: link.id,
        name: link.name,
        status: link.status,
        frequencyGhz: link.frequencyGhz,
        distanceMeters: link.distanceMeters,
        analysisStatus: link.analysisStatus,
      },
      geometry: { type: "LineString", coordinates: [a.coordinates, bCoordinates] },
    });
  }
  return { type: "FeatureCollection", features };
}

export function formatPointerCoordinate(longitude: number, latitude: number): string {
  const latitudeHemisphere = latitude >= 0 ? "N" : "S";
  const longitudeHemisphere = longitude >= 0 ? "E" : "W";
  return `${Math.abs(latitude).toFixed(5)}° ${latitudeHemisphere}  ${Math.abs(longitude).toFixed(5)}° ${longitudeHemisphere}`;
}
