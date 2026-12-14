import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import {
  CONTEXT_TERRAIN_SOURCE_ID,
  mapStyleForContext,
  OFFLINE_ENGINEERING_STYLE,
  USGS_BASEMAP_ORIGIN,
} from "./mapStyle";

describe("map runtime style", () => {
  it("draws real cartographic layers (land, water, borders, places), not a void", () => {
    const style = OFFLINE_ENGINEERING_STYLE as StyleSpecification;
    const layerIds = style.layers.map((layer) => layer.id);
    expect(layerIds).toEqual(
      expect.arrayContaining([
        "ocean",
        "land-fill",
        "lakes-fill",
        "boundary-line",
        "places-circle",
      ]),
    );
    // No glyphs/sprite: text symbol layers would need a network glyph fetch.
    expect(style.glyphs).toBeUndefined();
    expect(style.layers.some((layer) => layer.type === "symbol")).toBe(false);
    // Land actually carries geometry — this is bundled Natural Earth, not empty.
    const landSource = style.sources.land;
    expect(landSource?.type).toBe("geojson");
    // #184: the edge grid is an advanced aid, not default map chrome — the
    // bundled offline style compiles with no graticule source or layer.
    expect(style.layers.some((layer) => layer.id === "graticule-line")).toBe(false);
    expect(style.sources.graticule).toBeUndefined();
  });

  it.each([
    "topographic",
    "satellite",
    "hybrid",
  ] as const)("builds a reviewed %s raster style with no graticule by default", (basemap) => {
    const style = mapStyleForContext({
      schemaVersion: 1,
      basemap,
      dimension: "2d",
      terrainExaggeration: 1,
      showCoordinateGrid: false,
    });
    expect(JSON.stringify(style)).toContain(USGS_BASEMAP_ORIGIN);
    expect(style.layers.some((layer) => layer.id === "graticule-line")).toBe(false);
    expect(style.sources.graticule).toBeUndefined();
  });

  it("compiles the graticule source and layer only when a planner opts in (#184)", () => {
    const offline = mapStyleForContext({
      schemaVersion: 1,
      basemap: "offline",
      dimension: "2d",
      terrainExaggeration: 1,
      showCoordinateGrid: true,
    });
    expect(offline.layers.some((layer) => layer.id === "graticule-line")).toBe(true);
    expect(offline.sources.graticule).toBeDefined();

    const online = mapStyleForContext({
      schemaVersion: 1,
      basemap: "topographic",
      dimension: "2d",
      terrainExaggeration: 1,
      showCoordinateGrid: true,
    });
    expect(online.layers.some((layer) => layer.id === "graticule-line")).toBe(true);
    expect(online.sources.graticule).toBeDefined();
  });

  it("binds contextual 3D to an explicit terrain source and exaggeration", () => {
    const style = mapStyleForContext({
      schemaVersion: 1,
      basemap: "topographic",
      dimension: "3d",
      terrainExaggeration: 1.5,
      showCoordinateGrid: false,
    });
    expect(style.sources[CONTEXT_TERRAIN_SOURCE_ID]?.type).toBe("raster-dem");
    expect(style.terrain).toEqual({ source: CONTEXT_TERRAIN_SOURCE_ID, exaggeration: 1.5 });
  });
});
