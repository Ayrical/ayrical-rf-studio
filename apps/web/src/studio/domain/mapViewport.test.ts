import { describe, expect, it } from "vitest";
import type { PlannedLink, Site } from "../types";
import {
  buildNetworkFeatures,
  buildSiteFeatures,
  formatPointerCoordinate,
  linkBounds,
  positionInBounds,
  projectedEndpointDeltas,
  projectMapViewport,
  siteIdSignature,
  sitesBounds,
  unwrapLongitudeNear,
} from "./mapViewport";

function site(id: string, coordinates: [number, number]): Site {
  return {
    id,
    name: id,
    code: id,
    coordinates,
    elevationMeters: 0,
    structureHeightMeters: 0,
    status: "planned",
    devices: [],
  };
}

function link(id: string, endpointIds: [string, string]): PlannedLink {
  return {
    id,
    name: id,
    endpointIds,
    frequencyGhz: 18,
    channelMhz: 56,
    distanceMeters: 1609,
    initialBearingDegrees: null,
    pathLossDb: null,
    capacityMbps: null,
    availability: null,
    receiveLevelDbm: null,
    fadeMarginDb: null,
    status: "draft",
    analysisStatus: "preliminary",
    geodesicEvidence: {
      calculationId: "c",
      calculationVersion: "1",
      implementation: "t",
      assumptions: [],
      warnings: [],
      provenance: [],
    },
  };
}

describe("project map viewport", () => {
  it("uses a continental USA overview only for an empty project", () => {
    expect(projectMapViewport([])).toEqual({ kind: "empty", center: [-98.5, 39.5], zoom: 3 });
  });

  it("centers one site and bounds every site in a populated project", () => {
    expect(projectMapViewport([site("one", [-122.4, 37.8])])).toMatchObject({
      kind: "single",
      center: [-122.4, 37.8],
    });
    expect(
      projectMapViewport([
        site("west", [-122.4, 37.8]),
        site("east", [-73.9, 40.7]),
        site("south", [-95.3, 29.7]),
      ]),
    ).toEqual({ kind: "bounds", southwest: [-122.4, 29.7], northeast: [-73.9, 40.7] });
  });

  it("fits antimeridian sites over the minimum longitude span", () => {
    const viewport = projectMapViewport([
      site("west-copy", [179.9, 51]),
      site("east-copy", [-179.8, 52]),
    ]);
    if (viewport.kind !== "bounds") throw new Error("Expected bounds viewport");
    expect(viewport.southwest[0]).toBeCloseTo(179.9, 9);
    expect(viewport.southwest[1]).toBe(51);
    expect(viewport.northeast[0]).toBeCloseTo(180.2, 9);
    expect(viewport.northeast[1]).toBe(52);
    expect(viewport.northeast[0] - viewport.southwest[0]).toBeCloseTo(0.3, 9);
  });

  it("formats live pointer coordinates with correct hemispheres", () => {
    expect(formatPointerCoordinate(-105.115, 39.7951)).toBe("39.79510° N  105.11500° W");
    expect(formatPointerCoordinate(151.2, -33.86)).toBe("33.86000° S  151.20000° E");
  });
});

describe("whole-network geometry", () => {
  const siteA = site("a", [-105, 39]);
  const siteB = site("b", [-104, 40]);
  const siteC = site("c", [-106, 38]);
  const sites = [siteA, siteB, siteC];

  it("emits one feature per link so the WHOLE network renders, not just one", () => {
    const collection = buildNetworkFeatures(sites, [
      link("ab", ["a", "b"]),
      link("bc", ["b", "c"]),
    ]);
    expect(collection.features).toHaveLength(2);
    // Feature id mirrors the link id so MapLibre feature-state keys off it.
    expect(collection.features.map((feature) => feature.id)).toEqual(["ab", "bc"]);
    expect(collection.features[0]?.geometry.coordinates).toEqual([
      [-105, 39],
      [-104, 40],
    ]);
  });

  it("never draws a link to a fabricated point when an endpoint is missing", () => {
    const collection = buildNetworkFeatures(sites, [link("dangling", ["a", "ghost"])]);
    expect(collection.features).toHaveLength(0);
  });

  it("renders an antimeridian link on the short arc", () => {
    const antimeridianSites = [site("west", [179.999, 78]), site("east", [-179.999, 78.001])];
    const feature = buildNetworkFeatures(antimeridianSites, [
      link("antimeridian", ["west", "east"]),
    ]).features[0];
    expect(feature?.geometry.coordinates).toEqual([
      [179.999, 78],
      [180.001, 78.001],
    ]);
    expect(
      (feature?.geometry.coordinates[1]?.[0] ?? 0) - (feature?.geometry.coordinates[0]?.[0] ?? 0),
    ).toBeCloseTo(0.002, 9);
  });

  it.each([
    { zoom: 3.25, dpr: 1 },
    { zoom: 9.5, dpr: 1.5 },
    { zoom: 15.75, dpr: 2 },
  ])("projects line endpoints and WebGL site cores within sub-pixel tolerance at $zoom/$dpr", ({
    zoom,
    dpr,
  }) => {
    const scale = 2 ** zoom * dpr;
    const deltas = projectedEndpointDeltas(
      ([longitude, latitude]) => ({
        x: ((longitude + 180) / 360) * scale,
        y:
          ((1 -
            Math.log(
              Math.tan((latitude * Math.PI) / 180) + 1 / Math.cos((latitude * Math.PI) / 180),
            ) /
              Math.PI) /
            2) *
          scale,
      }),
      [site("west", [179.999, 78]), site("east", [-179.999, 78.001])],
      [link("antimeridian", ["west", "east"])],
    );
    expect(buildSiteFeatures(sites).features).toHaveLength(3);
    expect(deltas).toHaveLength(2);
    expect(deltas.every(({ dx, dy }) => Math.hypot(dx, dy) <= 0.01)).toBe(true);
  });

  it("signs the SET of site ids stably regardless of order", () => {
    expect(siteIdSignature(sites)).toBe(siteIdSignature([siteC, siteA, siteB]));
    expect(siteIdSignature(sites)).not.toBe(siteIdSignature([siteA, siteB]));
  });

  it("bounds sites and a single link's endpoints", () => {
    expect(sitesBounds(sites)).toEqual({ west: -106, south: 38, east: -104, north: 40 });
    expect(linkBounds(sites, link("ab", ["a", "b"]))).toEqual({
      west: -105,
      south: 39,
      east: -104,
      north: 40,
    });
    expect(linkBounds(sites, link("x", ["a", "ghost"]))).toBeNull();
    const crossing = [site("west", [179.9, 10]), site("east", [-179.8, 11])];
    const crossingSiteBounds = sitesBounds(crossing);
    const crossingLinkBounds = linkBounds(crossing, link("crossing", ["west", "east"]));
    expect(crossingSiteBounds?.west).toBeCloseTo(179.9, 9);
    expect(crossingSiteBounds?.east).toBeCloseTo(180.2, 9);
    expect(crossingSiteBounds).toMatchObject({ south: 10, north: 11 });
    expect(crossingLinkBounds?.west).toBeCloseTo(179.9, 9);
    expect(crossingLinkBounds?.east).toBeCloseTo(180.2, 9);
    expect(crossingLinkBounds).toMatchObject({ south: 10, north: 11 });
  });

  it("tests whether a position lies within a viewport", () => {
    const bounds = { west: -110, south: 30, east: -100, north: 45 };
    expect(positionInBounds(bounds, -105, 39)).toBe(true);
    expect(positionInBounds(bounds, -99, 39)).toBe(false);
    expect(positionInBounds({ west: 179.8, south: 5, east: 180.2, north: 15 }, -179.9, 10)).toBe(
      true,
    );
    expect(positionInBounds({ west: 179.8, south: 5, east: 180.2, north: 15 }, -170, 10)).toBe(
      false,
    );
  });

  it("unwraps a longitude to the nearest world copy", () => {
    expect(unwrapLongitudeNear(-179.9, 179.9)).toBeCloseTo(180.1, 9);
    expect(unwrapLongitudeNear(179.9, -179.9)).toBeCloseTo(-180.1, 9);
    expect(unwrapLongitudeNear(-104, -105)).toBe(-104);
  });
});
