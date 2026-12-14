// Runtime graticule: a latitude/longitude grid whose spacing tightens as the
// camera zooms in (10° at world view down to 0.00005° up close). The grid gives
// the otherwise-featureless offline canvas a coordinate frame, so a transposed
// longitude sign or a swapped lat/lon reads as visibly wrong. Pure geometry —
// MapCanvas feeds it the current bounds/zoom and renders the result.

export interface GraticuleBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface GraticuleLabel {
  readonly text: string;
  readonly longitude: number;
  readonly latitude: number;
  readonly axis: "meridian" | "parallel";
}

export interface GraticuleResult {
  readonly spacingDegrees: number;
  readonly data: {
    readonly type: "FeatureCollection";
    readonly features: ReadonlyArray<{
      readonly type: "Feature";
      readonly properties: Record<string, never>;
      readonly geometry: { readonly type: "LineString"; readonly coordinates: number[][] };
    }>;
  };
  readonly labels: readonly GraticuleLabel[];
}

// Web-Mercator renders nothing past ~±85.05°; clamp parallels/segments to it.
const MAX_LATITUDE = 85;
const SPACINGS = [
  10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.025, 0.01, 0.005, 0.0025, 0.001, 0.0005, 0.00025, 0.0001,
  0.00005,
] as const;
// Cap total lines so a degenerate (world-wide, high-zoom) request stays cheap.
const MAX_LINES_PER_AXIS = 80;

/** Choose a grid spacing that keeps ~6 divisions across the smaller visible span. */
export function graticuleSpacingDegrees(bounds: GraticuleBounds, zoom: number): number {
  void zoom;
  const longitudeSpan = Math.abs(bounds.east - bounds.west);
  const latitudeSpan = Math.abs(bounds.north - bounds.south);
  const span = Math.max(Math.min(longitudeSpan, latitudeSpan), 1e-6);
  const target = span / 6;
  for (const spacing of SPACINGS) {
    if (spacing <= target) return spacing;
  }
  return SPACINGS.at(-1) as (typeof SPACINGS)[number];
}

function decimalPlaces(spacing: number): number {
  return String(spacing).split(".")[1]?.length ?? 0;
}

export function formatLatitudeLabel(latitude: number, spacing: number): string {
  const hemisphere = latitude >= 0 ? "N" : "S";
  return `${Math.abs(latitude).toFixed(decimalPlaces(spacing))}° ${hemisphere}`;
}

export function formatLongitudeLabel(longitude: number, spacing: number): string {
  const hemisphere = longitude >= 0 ? "E" : "W";
  return `${Math.abs(longitude).toFixed(decimalPlaces(spacing))}° ${hemisphere}`;
}

function ticks(min: number, max: number, spacing: number): number[] {
  const start = Math.ceil(min / spacing) * spacing;
  const values: number[] = [];
  for (let value = start; value <= max && values.length < MAX_LINES_PER_AXIS; value += spacing) {
    // Re-round to the grid to kill floating-point drift in the label text.
    values.push(Math.round(value / spacing) * spacing);
  }
  return values;
}

export function buildGraticule(bounds: GraticuleBounds, zoom: number): GraticuleResult {
  const spacing = graticuleSpacingDegrees(bounds, zoom);
  const south = Math.max(bounds.south, -MAX_LATITUDE);
  const north = Math.min(bounds.north, MAX_LATITUDE);
  const features: GraticuleResult["data"]["features"][number][] = [];
  const labels: GraticuleLabel[] = [];

  for (const longitude of ticks(bounds.west, bounds.east, spacing)) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [longitude, south],
          [longitude, north],
        ],
      },
    });
    labels.push({
      text: formatLongitudeLabel(longitude, spacing),
      longitude,
      latitude: south,
      axis: "meridian",
    });
  }

  for (const latitude of ticks(south, north, spacing)) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [bounds.west, latitude],
          [bounds.east, latitude],
        ],
      },
    });
    labels.push({
      text: formatLatitudeLabel(latitude, spacing),
      longitude: bounds.west,
      latitude,
      axis: "parallel",
    });
  }

  return { spacingDegrees: spacing, data: { type: "FeatureCollection", features }, labels };
}
