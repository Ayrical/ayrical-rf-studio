// Typed loader for the bundled offline basemap (see PROVENANCE.md). The raw
// GeoJSON is imported as a string via Vite's `?raw` and parsed once here so
// TypeScript never has to infer a ~230 KB literal type. The data ships inside
// the lazy MapCanvas chunk: no runtime network, CSP-clean.
import rawBasemap from "./natural-earth-110m.json?raw";

export interface BasemapFeatureCollection<G> {
  readonly type: "FeatureCollection";
  readonly features: ReadonlyArray<{
    readonly type: "Feature";
    readonly properties: Record<string, unknown>;
    readonly geometry: G;
  }>;
}

type AreaGeometry =
  | { readonly type: "Polygon"; readonly coordinates: number[][][] }
  | { readonly type: "MultiPolygon"; readonly coordinates: number[][][][] };
type LineGeometry =
  | { readonly type: "LineString"; readonly coordinates: number[][] }
  | { readonly type: "MultiLineString"; readonly coordinates: number[][][] };
type PointGeometry = { readonly type: "Point"; readonly coordinates: [number, number] };

export interface BundledBasemap {
  readonly version: number;
  readonly source: { readonly tag: string; readonly commit: string };
  readonly land: BasemapFeatureCollection<AreaGeometry>;
  readonly lakes: BasemapFeatureCollection<AreaGeometry>;
  readonly boundaries: BasemapFeatureCollection<LineGeometry>;
  readonly subnationalBoundaries: BasemapFeatureCollection<LineGeometry>;
  readonly places: BasemapFeatureCollection<PointGeometry>;
}

/** The parsed Natural Earth 1:110m reference layer, ready for MapLibre sources. */
export const bundledBasemap: BundledBasemap = JSON.parse(rawBasemap) as BundledBasemap;

/** Provenance credit surfaced in the map attribution control. */
export const BASEMAP_ATTRIBUTION = "Natural Earth · 1:110m · public domain" as const;
