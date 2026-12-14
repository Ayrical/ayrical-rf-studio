import type { StyleSpecification } from "maplibre-gl";
import { bundledBasemap } from "../data/basemap";
import type { BasemapMode, MapContextPreference } from "./mapContext";

export const USGS_BASEMAP_ORIGIN = "https://basemap.nationalmap.gov" as const;
export const CONTEXT_TERRAIN_ORIGIN = "https://elevation-tiles-prod.s3.amazonaws.com" as const;
export const CONTEXT_TERRAIN_SOURCE_ID = "context-terrain-dem" as const;

const USGS_SERVICES: Record<Exclude<BasemapMode, "offline">, string> = {
  topographic: "USGSTopo",
  satellite: "USGSImageryOnly",
  hybrid: "USGSImageryTopo",
};

export const BASEMAP_PROVENANCE: Record<
  BasemapMode,
  { readonly label: string; readonly attribution: string; readonly limitation: string }
> = {
  offline: {
    label: "Offline",
    attribution: "Natural Earth 1:110m · public domain · bundled v5.1.2",
    limitation:
      "Bundled world outline. Works anywhere with no network, but it shows coastlines and borders only — no roads, imagery, or terrain.",
  },
  topographic: {
    label: "Topographic",
    attribution: "USGS The National Map · USGS Topo",
    limitation:
      "USGS topographic tiles, United States only. Map detail, not the terrain data RF results are calculated from.",
  },
  satellite: {
    label: "Satellite",
    attribution: "USGS The National Map · imagery",
    limitation:
      "USGS aerial imagery, United States only. Capture dates and resolution vary from tile to tile.",
  },
  hybrid: {
    label: "Hybrid",
    attribution: "USGS The National Map · imagery/topographic reference",
    limitation:
      "USGS imagery with topographic labels, United States only. A picture of the ground, not survey or RF data.",
  },
};

/**
 * Dark cartographic palette for the offline engineering canvas.
 *
 * These are CARTOGRAPHY colours, not chrome — they live here (a .ts module, not
 * a stylesheet) so they sit outside the token checker, but they are tuned to sit
 * quietly beneath the token-driven UI: the ocean reads a touch darker than the
 * app background (--nv-950 #05131f), land a step above it (toward --nv-900), and
 * every line is a blue-gray hairline. Nothing competes with the status marks.
 *
 * MapLibre renders symbol (text) layers from SDF glyph PBFs fetched over the
 * network, which the offline/CSP contract forbids — so this style carries NO
 * text layers. Place names surface in the coordinate-plausibility readout and
 * graticule edge labels render as DOM overlays instead.
 */
export const MAP_CARTOGRAPHY = {
  ocean: "#04111c",
  land: "#0a1b2c",
  coastline: "#26405a",
  water: "#061727",
  boundary: "#3c5673",
  subnationalBoundary: "#22384f",
  place: "#4e6883",
  placeStroke: "#06121e",
  graticule: "#8ea6bd",
} as const;

/**
 * Colours for the planned-network overlay (links). Mirrors the token palette so
 * the map speaks the same status language as the rest of the UI: brand green =
 * healthy, amber = warning, pale blue-gray = draft, Sky = selection. Selection
 * is Sky, never green, so a selected link and a healthy one cannot read alike.
 * Every line sits on a dark casing, which keeps it legible over satellite
 * imagery as well as the dark canvas. (Kept here, out of CSS, because MapLibre
 * paint takes literals, not `var()`.)
 */
export const NETWORK_LINK_COLORS = {
  healthy: "#93c236", // --brand-green-bright (--status-ok-text)
  warning: "#f0bc68", // --amber-400
  draft: "#c3d2e1", // pale blue-gray ink (quiet default)
  selected: "#53d6ed", // --brand-sky (interaction accent)
  casing: "#03101b", // near --nv-950, a dark shadow under every line
} as const;

/** Site marker colours; the same rules as links. Existing sites carry status-good. */
export const SITE_MARKER_COLORS = {
  existing: "#93c236", // --site-core
  planned: "#d0a45c", // --site-core-planned
  stroke: "rgba(3, 16, 27, 0.82)", // dark keyline under every dot
  selection: "#53d6ed", // --brand-sky
  selectionFill: "rgba(83, 214, 237, 0.2)",
  clusterFill: "rgba(6, 24, 42, 0.92)",
  clusterStroke: "#53d6ed",
} as const;

const GRATICULE_SOURCE = "graticule" as const;

/** Empty graticule seed; MapCanvas replaces the data as the camera moves. */
export const EMPTY_GRATICULE = { type: "FeatureCollection", features: [] } as const;

/**
 * `showGraticule` is off by default (#184): the edge grid is an advanced aid, not
 * default map chrome, and is only compiled into the style when a planner opts in
 * through the Layers panel.
 */
function buildOfflineStyle(showGraticule: boolean): StyleSpecification {
  return {
    version: 8,
    name: "Ayrical RF Studio offline planning canvas",
    // No glyphs/sprite URLs: this style must resolve with zero network access.
    sources: {
      land: {
        type: "geojson",
        data: bundledBasemap.land as never,
        attribution: BASEMAP_PROVENANCE.offline.attribution,
      },
      lakes: { type: "geojson", data: bundledBasemap.lakes as never },
      boundaries: { type: "geojson", data: bundledBasemap.boundaries as never },
      "subnational-boundaries": {
        type: "geojson",
        data: bundledBasemap.subnationalBoundaries as never,
      },
      places: { type: "geojson", data: bundledBasemap.places as never },
      ...(showGraticule
        ? { [GRATICULE_SOURCE]: { type: "geojson" as const, data: EMPTY_GRATICULE as never } }
        : {}),
    },
    layers: [
      { id: "ocean", type: "background", paint: { "background-color": MAP_CARTOGRAPHY.ocean } },
      {
        id: "land-fill",
        type: "fill",
        source: "land",
        paint: { "fill-color": MAP_CARTOGRAPHY.land },
      },
      {
        id: "lakes-fill",
        type: "fill",
        source: "lakes",
        paint: { "fill-color": MAP_CARTOGRAPHY.water },
      },
      ...(showGraticule
        ? [
            {
              id: "graticule-line",
              type: "line" as const,
              source: GRATICULE_SOURCE,
              paint: {
                "line-color": MAP_CARTOGRAPHY.graticule,
                "line-width": 0.5,
                "line-opacity": 0.3,
              },
            },
          ]
        : []),
      {
        id: "coastline",
        type: "line",
        source: "land",
        paint: { "line-color": MAP_CARTOGRAPHY.coastline, "line-width": 0.6 },
      },
      {
        id: "subnational-boundary-line",
        type: "line",
        source: "subnational-boundaries",
        paint: {
          "line-color": MAP_CARTOGRAPHY.subnationalBoundary,
          "line-width": 0.5,
          "line-opacity": 0.7,
          "line-dasharray": [2, 2],
        },
      },
      {
        id: "boundary-line",
        type: "line",
        source: "boundaries",
        paint: {
          "line-color": MAP_CARTOGRAPHY.boundary,
          "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.5, 6, 1],
          "line-opacity": 0.85,
        },
      },
      {
        id: "places-circle",
        type: "circle",
        source: "places",
        // Below zoom 3 only the most significant places show; detail fades in.
        filter: ["<=", ["get", "rank"], ["step", ["zoom"], 1, 3, 2, 5, 4]],
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 7, 2.6],
          "circle-color": MAP_CARTOGRAPHY.place,
          "circle-stroke-color": MAP_CARTOGRAPHY.placeStroke,
          "circle-stroke-width": 1,
          "circle-opacity": 0.9,
        },
      },
    ],
  };
}

/**
 * The bundled offline style, graticule off. Built once at module load from the
 * bundled basemap. Frozen intent: `JSON.stringify` of this style contains no
 * `http` reference (asserted in mapStyle.test) — the offline guarantee.
 */
export const OFFLINE_ENGINEERING_STYLE: StyleSpecification = buildOfflineStyle(false);

function onlineRasterStyle(
  basemap: Exclude<BasemapMode, "offline">,
  includeTerrain: boolean,
  exaggeration: number,
  showGraticule: boolean,
): StyleSpecification {
  const service = USGS_SERVICES[basemap];
  const style: StyleSpecification = {
    version: 8,
    name: `Ayrical RF Studio ${basemap}${includeTerrain ? " contextual 3D" : ""}`,
    sources: {
      basemap: {
        type: "raster",
        tiles: [
          `${USGS_BASEMAP_ORIGIN}/arcgis/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`,
        ],
        tileSize: 256,
        attribution: BASEMAP_PROVENANCE[basemap].attribution,
        maxzoom: 16,
      },
      ...(showGraticule
        ? { graticule: { type: "geojson" as const, data: EMPTY_GRATICULE as never } }
        : {}),
      ...(includeTerrain
        ? {
            [CONTEXT_TERRAIN_SOURCE_ID]: {
              type: "raster-dem" as const,
              tiles: [`${CONTEXT_TERRAIN_ORIGIN}/terrarium/{z}/{x}/{y}.png`],
              encoding: "terrarium" as const,
              tileSize: 256,
              maxzoom: 15,
              attribution:
                "Mapzen terrain tiles on AWS · visual context only · mixed upstream elevation sources",
            },
          }
        : {}),
    },
    layers: [
      { id: "basemap-raster", type: "raster", source: "basemap" },
      ...(showGraticule
        ? [
            {
              id: "graticule-line",
              type: "line" as const,
              source: "graticule",
              paint: {
                "line-color": MAP_CARTOGRAPHY.graticule,
                "line-width": 0.5,
                "line-opacity": 0.3,
              },
            },
          ]
        : []),
    ],
    ...(includeTerrain ? { terrain: { source: CONTEXT_TERRAIN_SOURCE_ID, exaggeration } } : {}),
  };
  return style;
}

export function mapStyleForContext(preference: MapContextPreference): StyleSpecification {
  if (preference.basemap === "offline")
    return preference.showCoordinateGrid ? buildOfflineStyle(true) : OFFLINE_ENGINEERING_STYLE;
  return onlineRasterStyle(
    preference.basemap,
    preference.dimension === "3d",
    preference.terrainExaggeration,
    preference.showCoordinateGrid,
  );
}
