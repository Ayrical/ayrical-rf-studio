import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_MAP_CONTEXT } from "../domain/mapContext";
import type { PlannedLink, Site } from "../types";
import { createSiteMarker, MapCanvas } from "./MapCanvas";

const mapMocks = vi.hoisted(() => {
  class Marker {
    static instances: Marker[] = [];
    readonly element: HTMLElement;
    remove = vi.fn();
    setLngLat = vi.fn(() => this);
    addTo = vi.fn(() => this);

    constructor(options: { element: HTMLElement }) {
      this.element = options.element;
      Marker.instances.push(this);
    }
  }

  class MockMap {
    static instances: MockMap[] = [];
    static webglAvailable = true;
    static constructorOptions: unknown[] = [];
    styleLoaded = false;
    readonly canvas = document.createElement("canvas");
    readonly handlers = new globalThis.Map<string, Array<(...args: never[]) => void>>();
    readonly layers = new Set<string>();
    /** Full layer specs, so tests can assert the paint the app actually asked for. */
    readonly layerSpecs = new Map<string, Record<string, unknown>>();
    readonly sources = new globalThis.Map<
      string,
      {
        setData: ReturnType<typeof vi.fn>;
        getClusterExpansionZoom: ReturnType<typeof vi.fn>;
      }
    >();
    readonly sourceSpecs = new globalThis.Map<string, Record<string, unknown>>();
    readonly featureStates = new globalThis.Map<string, Record<string, unknown>>();
    queryResult: Array<{
      properties: Record<string, unknown>;
      geometry?: { type: "Point"; coordinates: [number, number] };
    }> = [];
    camera = {
      center: { lng: -104.5, lat: 39.5 },
      zoom: 8,
      pitch: 0,
      bearing: 17,
    };
    readonly controls: Array<{ detach?: () => void }> = [];
    addControl = vi.fn((control: { detach?: () => void }) => {
      this.controls.push(control);
    });
    fitBounds = vi.fn();
    easeTo = vi.fn(
      (options: { center?: [number, number]; zoom?: number; pitch?: number; bearing?: number }) => {
        if (options.center) this.camera.center = { lng: options.center[0], lat: options.center[1] };
        if (options.zoom !== undefined) this.camera.zoom = options.zoom;
        if (options.pitch !== undefined) this.camera.pitch = options.pitch;
        if (options.bearing !== undefined) this.camera.bearing = options.bearing;
        return this;
      },
    );
    remove = vi.fn(() => {
      for (const control of this.controls) control.detach?.();
    });
    removeLayer = vi.fn((id: string) => this.layers.delete(id));
    removeSource = vi.fn((id: string) => this.sources.delete(id));
    setPaintProperty = vi.fn();
    setStyle = vi.fn();
    triggerRepaint = vi.fn();
    getCenter = vi.fn(() => this.camera.center);
    getZoom = vi.fn(() => this.camera.zoom);
    getPitch = vi.fn(() => this.camera.pitch);
    getBearing = vi.fn(() => this.camera.bearing);
    setFeatureState = vi.fn((target: { id: string }, state: Record<string, unknown>) => {
      this.featureStates.set(target.id, { ...this.featureStates.get(target.id), ...state });
    });
    removeFeatureState = vi.fn((target: { id?: string }) => {
      if (target.id) this.featureStates.delete(target.id);
      else this.featureStates.clear();
    });
    queryRenderedFeatures = vi.fn(() => this.queryResult);
    getBounds = () => ({
      getWest: () => -110,
      getSouth: () => 30,
      getEast: () => -100,
      getNorth: () => 45,
    });
    project = ([longitude, latitude]: [number, number]) => ({
      x: (longitude + 180) * 2,
      y: (90 - latitude) * 2,
    });
    unproject = ([x, y]: [number, number]) => ({ lng: x / 2 - 180, lat: 90 - y / 2 });
    readonly container = document.createElement("div");

    constructor(options: unknown) {
      Object.defineProperty(this.canvas, "getContext", {
        value: () => (MockMap.webglAvailable ? {} : null),
      });
      const cameraOptions = options as { pitch?: number };
      this.camera.pitch = cameraOptions.pitch ?? 0;
      // jsdom reports zero for every layout box; the label and range-ring
      // instruments size themselves against the canvas, so give it one.
      Object.defineProperty(this.container, "clientWidth", { value: 1200 });
      Object.defineProperty(this.container, "clientHeight", { value: 800 });
      MockMap.instances.push(this);
      MockMap.constructorOptions.push(options);
    }

    getContainer() {
      return this.container;
    }

    on(
      event: string,
      layerOrHandler: string | ((...args: never[]) => void),
      handler?: (...args: never[]) => void,
    ) {
      const callback = typeof layerOrHandler === "function" ? layerOrHandler : handler;
      if (!callback) return this;
      const key = typeof layerOrHandler === "string" ? `${event}:${layerOrHandler}` : event;
      this.handlers.set(key, [...(this.handlers.get(key) ?? []), callback]);
      return this;
    }

    emit(key: string, payload?: unknown) {
      for (const handler of this.handlers.get(key) ?? []) handler(payload as never);
    }

    getCanvas() {
      return this.canvas;
    }
    isStyleLoaded() {
      return this.styleLoaded;
    }
    getLayer(id: string) {
      return this.layers.has(id) ? { id } : undefined;
    }
    addLayer(layer: { id: string }) {
      this.layers.add(layer.id);
      this.layerSpecs.set(layer.id, layer as Record<string, unknown>);
      return this;
    }
    getSource(id: string) {
      return this.sources.get(id);
    }
    addSource(id: string, source: Record<string, unknown>) {
      this.sourceSpecs.set(id, source);
      this.sources.set(id, {
        setData: vi.fn(),
        getClusterExpansionZoom: vi.fn(async () => 11),
      });
      return this;
    }
  }

  return { MockMap, Marker };
});

const scaleSetUnit = vi.fn();

vi.mock("maplibre-gl", () => ({
  setWorkerUrl: vi.fn(),
  Map: mapMocks.MockMap,
  Marker: mapMocks.Marker,
  NavigationControl: class {},
  AttributionControl: class {},
  ScaleControl: class {
    private removed = false;

    detach = () => {
      this.removed = true;
    };

    setUnit(unit: string) {
      if (this.removed) throw new Error("ScaleControl is detached from its map");
      scaleSetUnit(unit);
    }
  },
}));

function site(id: string, coordinates: [number, number]): Site {
  return {
    id,
    name: id.toUpperCase(),
    code: id.toUpperCase(),
    coordinates,
    elevationMeters: 0,
    structureHeightMeters: 0,
    status: "planned",
    devices: [],
  };
}

function link(id: string, endpoints: [string, string], status: PlannedLink["status"]): PlannedLink {
  return {
    id,
    name: `${endpoints[0]}↔${endpoints[1]}`,
    endpointIds: endpoints,
    frequencyGhz: 18,
    channelMhz: 56,
    distanceMeters: 8047,
    initialBearingDegrees: 90,
    pathLossDb: null,
    capacityMbps: null,
    availability: null,
    receiveLevelDbm: null,
    fadeMarginDb: null,
    status,
    analysisStatus: "preliminary",
    geodesicEvidence: {
      calculationId: "c",
      calculationVersion: "1",
      implementation: "test",
      assumptions: [],
      warnings: [],
      provenance: [],
    },
  };
}

const threeSites = [site("a", [-105, 39]), site("b", [-104, 40]), site("c", [-106, 38])];
const twoLinks = [link("ab", ["a", "b"], "healthy"), link("bc", ["b", "c"], "warning")];

function lastNetworkData(map: InstanceType<typeof mapMocks.MockMap>) {
  const source = map.sources.get("network-links");
  const calls = source?.setData.mock.calls ?? [];
  return calls.at(-1)?.[0] as { features: unknown[] } | undefined;
}

describe("MapCanvas", () => {
  beforeEach(() => {
    mapMocks.MockMap.instances = [];
    mapMocks.MockMap.webglAvailable = true;
    mapMocks.MockMap.constructorOptions = [];
    mapMocks.Marker.instances = [];
  });

  it("reports missing WebGL2 without trying to operate an uninitialized map", () => {
    mapMocks.MockMap.webglAvailable = false;
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Map display requires WebGL 2");
    expect(mapMocks.MockMap.instances[0]?.remove).toHaveBeenCalledOnce();
  });

  it("renders imported labels as text instead of executable markup", () => {
    const onSelect = vi.fn();
    const hostile: Site = {
      ...site("x", [-105, 39]),
      name: '<img src=x onerror="alert(1)"> Customer',
      code: "<script>bad()</script>",
    };
    const marker = createSiteMarker(hostile, onSelect);
    expect(marker.querySelector("img")).toBeNull();
    expect(marker.querySelector("script")).toBeNull();
    expect(marker.querySelector("strong")?.textContent).toBe(hostile.name);
    expect(marker.querySelector(".site-marker__code")?.textContent).toBe(hostile.code);
    marker.click();
    expect(onSelect).toHaveBeenCalledWith({ kind: "site", id: hostile.id });
  });

  it("uses the site name as the primary label and never exposes a missing code as the id", () => {
    const nameOnly: Site = {
      id: "site:local:eb7a3ea9-b594-4d92-9050-8d8bcf022fa5",
      name: "Test Tower 1",
      coordinates: [-105, 39],
      elevationMeters: 0,
      structureHeightMeters: 0,
      status: "planned",
      devices: [],
    };

    const marker = createSiteMarker(nameOnly, vi.fn());

    expect(marker.querySelector("strong")).toHaveTextContent("Test Tower 1");
    expect(marker.querySelector(".site-marker__code")).toBeNull();
    expect(marker).not.toHaveTextContent(nameOnly.id);
  });

  it("keeps a short site code visible as secondary label text", () => {
    const coded = site("den-001", [-105, 39]);
    const marker = createSiteMarker(coded, vi.fn());

    expect(marker.querySelector("strong")).toHaveTextContent(coded.name);
    expect(marker.querySelector(".site-marker__code")).toHaveTextContent("DEN-001");
  });

  // A site's status reaches the screen through the WebGL circle layer: map.css hides
  // the DOM marker's visual core so it cannot drift from link endpoints. That makes
  // this paint the only thing a sighted user sees, and the marker's aria-label the only
  // thing a screen-reader user hears (issue #124).
  it("announces a site's status in the app's words, not the stored code", () => {
    // "DEN-001, online site" leaked an internal discriminant and claimed live
    // reachability; the app never contacts a site.
    const planned = createSiteMarker(site("den-001", [-105, 39]), vi.fn());
    expect(planned.getAttribute("aria-label")).toBe("DEN-001, Planned site");

    const existing = createSiteMarker(
      { ...site("den-002", [-105, 39]), status: "online" },
      vi.fn(),
    );
    expect(existing.getAttribute("aria-label")).toBe("DEN-002, Existing site");
    expect(existing.getAttribute("aria-label")).not.toMatch(/online/i);
  });

  it("separates planned from existing site markers without a bright ring around every point", () => {
    // The distinction must survive greyscale, but hundreds of hollow white rings
    // merge into an unreadable mass. Size and opacity carry status without that halo.
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");

    const paint = map.layerSpecs.get("network-sites-core")?.paint as Record<string, unknown>;
    expect(paint).toBeDefined();
    expect(paint["circle-radius"]).toEqual(["match", ["get", "status"], "planned", 4.5, 6]);
    expect(paint["circle-opacity"]).toEqual(["match", ["get", "status"], "planned", 0.76, 1]);
    expect(paint["circle-stroke-color"]).not.toBe("#d8fff0");
  });

  it("draws EVERY link in the scenario as one feature collection, not just one", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "link", id: "ab" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");

    expect(mapMocks.Marker.instances).toHaveLength(3);
    const data = lastNetworkData(map);
    expect(data?.features).toHaveLength(2);
  });

  it("keeps one map instance and re-syncs the network across edits without unmounting", () => {
    const rendered = render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "link", id: "ab" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");

    rendered.rerender(
      <MapCanvas
        sites={threeSites}
        links={[twoLinks[0] as PlannedLink]}
        selection={{ kind: "link", id: "ab" }}
        onSelect={vi.fn()}
      />,
    );

    expect(mapMocks.MockMap.instances).toHaveLength(1);
    expect(map.remove).not.toHaveBeenCalled();
    expect(lastNetworkData(map)?.features).toHaveLength(1);
  });

  it("fits current sites on an explicit import or project-open request even when IDs are unchanged", () => {
    const rendered = render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        fitToSitesRequest={0}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.fitBounds.mockClear();

    rendered.rerender(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        fitToSitesRequest={1}
        onSelect={vi.fn()}
      />,
    );

    expect(map.fitBounds).toHaveBeenCalledOnce();
    expect(map.fitBounds).toHaveBeenCalledWith(
      [
        [-106, 38],
        [-104, 40],
      ],
      expect.objectContaining({
        padding: { top: 90, right: 90, bottom: 150, left: 90 },
        maxZoom: 13,
      }),
    );
  });

  it("does not move the camera for a fit request when the project has no sites", () => {
    const rendered = render(
      <MapCanvas
        sites={[]}
        links={[]}
        selection={{ kind: "project", id: "empty" }}
        fitToSitesRequest={0}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");

    rendered.rerender(
      <MapCanvas
        sites={[]}
        links={[]}
        selection={{ kind: "project", id: "empty" }}
        fitToSitesRequest={1}
        onSelect={vi.fn()}
      />,
    );

    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("paints the selected link through feature-state once the style has loaded", () => {
    const rendered = render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");

    rendered.rerender(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "link", id: "bc" }}
        onSelect={vi.fn()}
      />,
    );

    expect(map.setFeatureState).toHaveBeenCalledWith(
      { source: "network-links", id: "bc" },
      { selected: true },
    );
  });

  it("selects a link when its line is clicked", () => {
    const onSelect = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={onSelect}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");
    map.emit("click:network-links-line", {
      features: [{ properties: { id: "bc" } }],
      originalEvent: { stopPropagation: vi.fn() },
    });
    expect(onSelect).toHaveBeenCalledWith({ kind: "link", id: "bc" });
  });

  it("selects an unclustered site when its map point is clicked", () => {
    const onSelect = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={onSelect}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");
    map.emit("click:network-sites-core", {
      features: [{ properties: { id: "c" } }],
      originalEvent: { stopPropagation: vi.fn() },
    });
    expect(onSelect).toHaveBeenCalledWith({ kind: "site", id: "c" });
  });

  it("keeps the scale control unit in lockstep with the project unit system", () => {
    const { rerender } = render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        unitSystem="metric"
        onSelect={vi.fn()}
      />,
    );
    scaleSetUnit.mockClear();
    rerender(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        unitSystem="imperial"
        onSelect={vi.fn()}
      />,
    );
    expect(scaleSetUnit).toHaveBeenCalledWith("imperial");
  });

  it("does not reuse a detached scale control during StrictMode's lifecycle replay", () => {
    expect(() =>
      render(
        <StrictMode>
          <MapCanvas
            sites={threeSites}
            links={twoLinks}
            selection={{ kind: "site", id: "a" }}
            unitSystem="metric"
            onSelect={vi.fn()}
          />
        </StrictMode>,
      ),
    ).not.toThrow();
    expect(mapMocks.MockMap.instances).toHaveLength(2);
  });

  it("reports placement clicks to the host as coordinates", () => {
    const onPlaceSite = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        placementActive
        onPlaceSite={onPlaceSite}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");
    map.emit("click", { lngLat: { lng: -105.5, lat: 39.2 } });
    expect(onPlaceSite).toHaveBeenCalledWith({ longitude: -105.5, latitude: 39.2 });
  });

  // #184: the live pointer readout and edge graticule are an advanced aid, not
  // always-on map chrome — the default planning workspace must render neither.
  it("renders no coordinate chip or graticule labels on the default map chrome", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));
    act(() => map.emit("mousemove", { lngLat: { lng: -105.5, lat: 39.2 } }));

    expect(screen.queryByText(/Move pointer over map for coordinates/u)).toBeNull();
    expect(screen.queryByText(/39\.20000° N/u)).toBeNull();
    expect(document.querySelector(".map-coordinate")).toBeNull();
    expect(document.querySelectorAll(".map-graticule-label")).toHaveLength(0);
  });

  // #184: the same instruments become available once a planner explicitly opts
  // in through the Layers panel's coordinate-grid option.
  it("shows the live pointer readout and graticule labels once opted in via Layers", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{
          schemaVersion: 1,
          basemap: "offline",
          dimension: "2d",
          terrainExaggeration: 1,
          showCoordinateGrid: true,
        }}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));
    act(() => map.emit("mousemove", { lngLat: { lng: -105.5, lat: 39.2 } }));

    expect(screen.getByText("39.20000° N 105.50000° W")).toBeVisible();
    expect(document.querySelectorAll(".map-graticule-label").length).toBeGreaterThan(0);
  });

  it("cancels placement when Escape is pressed anywhere in the window", () => {
    const onCancelPlacement = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        placementActive
        onCancelPlacement={onCancelPlacement}
      />,
    );

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onCancelPlacement).toHaveBeenCalledOnce();
  });

  it("leaves f available to text inputs but fits the map from the map surface", () => {
    render(
      <>
        <MapCanvas
          sites={threeSites}
          links={twoLinks}
          selection={{ kind: "site", id: "a" }}
          onSelect={vi.fn()}
        />
        <input aria-label="Site name" />
      </>,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    const input = screen.getByRole("textbox", { name: "Site name" });

    expect(fireEvent.keyDown(input, { key: "f", bubbles: true, cancelable: true })).toBe(true);
    expect(map.easeTo).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(window, { key: "f", bubbles: true, cancelable: true })).toBe(false);
    expect(map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-105, 39], zoom: 13 }),
    );
  });

  it("falls back after sustained tile failures and restores the exact preferred camera", () => {
    const onOnlineFallbackChange = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{
          schemaVersion: 1,
          basemap: "topographic",
          dimension: "3d",
          terrainExaggeration: 1,
          showCoordinateGrid: false,
        }}
        onOnlineFallbackChange={onOnlineFallbackChange}
      />,
    );
    expect(mapMocks.MockMap.constructorOptions[0]).toMatchObject({ pitch: 55 });
    const staleResetButton = screen.getByRole("button", { name: "Reset 3D" });
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.camera = {
      center: { lng: 179.95, lat: 65.25 },
      zoom: 9.25,
      pitch: 63,
      bearing: 27,
    };

    act(() => {
      map.emit("error", { sourceId: "basemap", tile: { z: 9, x: 1, y: 1 } });
      map.emit("error", { sourceId: "basemap", tile: { z: 9, x: 1, y: 2 } });
    });
    expect(onOnlineFallbackChange).not.toHaveBeenCalledWith(true);
    expect(map.setStyle).not.toHaveBeenCalled();

    act(() => map.emit("error", { sourceId: "basemap", tile: { z: 9, x: 2, y: 1 } }));
    expect(onOnlineFallbackChange).toHaveBeenLastCalledWith(true);
    expect(map.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: "Ayrical RF Studio offline planning canvas" }),
    );
    expect(map.easeTo).toHaveBeenLastCalledWith({
      center: [179.95, 65.25],
      zoom: 9.25,
      pitch: 0,
      bearing: 0,
      duration: 0,
    });
    expect(screen.queryByRole("button", { name: "Reset 3D" })).not.toBeInTheDocument();
    const fallbackCameraCallCount = map.easeTo.mock.calls.length;
    fireEvent.click(staleResetButton);
    expect(map.easeTo).toHaveBeenCalledTimes(fallbackCameraCallCount);

    map.camera.center = { lng: -179.75, lat: 64.5 };
    map.camera.zoom = 10.5;
    act(() => window.dispatchEvent(new Event("online")));
    expect(onOnlineFallbackChange).toHaveBeenLastCalledWith(false);
    expect(map.easeTo).toHaveBeenLastCalledWith({
      center: [-179.75, 64.5],
      zoom: 10.5,
      pitch: 63,
      bearing: 27,
      duration: 450,
    });
    expect(screen.getByRole("button", { name: "Reset 3D" })).toBeVisible();
  });

  it("states the offline fallback on the canvas, not only inside the Layers popover", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{
          schemaVersion: 1,
          basemap: "satellite",
          dimension: "2d",
          terrainExaggeration: 1,
          showCoordinateGrid: false,
        }}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    expect(screen.queryByText(/Showing the offline basemap/u)).not.toBeInTheDocument();

    act(() => {
      map.emit("error", { sourceId: "basemap", tile: { z: 9, x: 1, y: 1 } });
      map.emit("error", { sourceId: "basemap", tile: { z: 9, x: 1, y: 2 } });
      map.emit("error", { sourceId: "basemap", tile: { z: 9, x: 2, y: 1 } });
    });
    // Silently swapping the imagery is the dishonest outcome: the map still draws, so a planner
    // reading positions off it has no way to know the aerial view went away. Naming the basemap
    // they actually chose is what makes the notice actionable rather than noise.
    expect(
      screen.getByText(/Showing the offline basemap — Satellite tiles are not loading/u),
    ).toBeVisible();

    act(() => window.dispatchEvent(new Event("online")));
    expect(screen.queryByText(/Showing the offline basemap/u)).not.toBeInTheDocument();
  });

  it("clears an isolated tile-failure burst after the basemap loads successfully", () => {
    const onOnlineFallbackChange = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{
          schemaVersion: 1,
          basemap: "topographic",
          dimension: "2d",
          terrainExaggeration: 1,
          showCoordinateGrid: false,
        }}
        onOnlineFallbackChange={onOnlineFallbackChange}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    act(() => {
      map.emit("error", { sourceId: "basemap", tile: {} });
      map.emit("error", { sourceId: "basemap", tile: {} });
      map.emit("sourcedata", { sourceId: "basemap", isSourceLoaded: true });
      map.emit("error", { sourceId: "basemap", tile: {} });
      map.emit("error", { sourceId: "basemap", tile: {} });
    });
    expect(onOnlineFallbackChange).not.toHaveBeenCalledWith(true);
    expect(map.setStyle).not.toHaveBeenCalled();
    expect(screen.getByText(/missing tile/u)).toBeVisible();
  });

  it("preserves pan and zoom while applying dimension changes", () => {
    const initialContext = {
      schemaVersion: 1 as const,
      basemap: "topographic" as const,
      dimension: "2d" as const,
      terrainExaggeration: 1,
      showCoordinateGrid: false,
    };
    const rendered = render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={initialContext}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.camera = {
      center: { lng: -122.42, lat: 37.77 },
      zoom: 12.75,
      pitch: 0,
      bearing: 0,
    };

    rendered.rerender(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{ ...initialContext, dimension: "3d" }}
      />,
    );
    expect(map.easeTo).toHaveBeenLastCalledWith({
      center: [-122.42, 37.77],
      zoom: 12.75,
      pitch: 55,
      bearing: 0,
      duration: 450,
    });
  });

  it("normalizes an invalid offline 3D context to a flat camera at the renderer boundary", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{
          schemaVersion: 1,
          basemap: "offline",
          dimension: "3d",
          terrainExaggeration: 1,
          showCoordinateGrid: false,
        }}
      />,
    );
    expect(mapMocks.MockMap.constructorOptions[0]).toMatchObject({ pitch: 0 });
  });

  it("reports a missing visual terrain tile without collapsing the map to Offline", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        mapContext={{
          schemaVersion: 1,
          basemap: "topographic",
          dimension: "3d",
          terrainExaggeration: 1,
          showCoordinateGrid: false,
        }}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    act(() => map.emit("error", { sourceId: "context-terrain-dem", tile: {} }));

    expect(screen.getByText(/not treated as zero elevation/u)).toBeVisible();
    expect(map.setStyle).not.toHaveBeenCalled();
  });

  it("opens a link context menu on right-click and routes the chosen action", () => {
    const onAction = vi.fn();
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
        onAction={onAction}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    map.emit("load");
    map.queryResult = [{ properties: { id: "bc", name: "B↔C" } }];
    act(() => {
      map.emit("contextmenu", {
        point: { x: 10, y: 12 },
        lngLat: { lng: -104, lat: 40 },
        preventDefault: vi.fn(),
        originalEvent: { clientX: 10, clientY: 12 },
      });
    });

    fireEvent.click(screen.getByRole("menuitem", { name: "Edit link…" }));
    expect(onAction).toHaveBeenCalledWith({ kind: "edit-link", id: "bc" });
  });

  it("clusters dense sites at regional zoom and expands a cluster on click", async () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));

    expect(map.sourceSpecs.get("network-sites")).toMatchObject({
      cluster: true,
      clusterMaxZoom: 8,
      clusterRadius: 48,
    });
    expect(map.layerSpecs.get("network-site-clusters")).toMatchObject({
      type: "circle",
      filter: ["has", "point_count"],
    });
    expect(map.sources.has("range-rings")).toBe(false);

    map.queryResult = [
      {
        properties: { cluster_id: 42, point_count: 10 },
        geometry: { type: "Point", coordinates: [-97.5, 34.5] },
      },
    ];
    act(() => map.emit("sourcedata", { sourceId: "network-sites", isSourceLoaded: true }));
    const clusterCount = mapMocks.Marker.instances.find(({ element }) =>
      element.classList.contains("site-cluster-count"),
    );
    expect(clusterCount?.element).toHaveTextContent("10");

    const stopPropagation = vi.fn();
    act(() => {
      map.emit("click:network-site-clusters", {
        features: [{ properties: { cluster_id: 42 } }],
        lngLat: { lng: -97.5, lat: 34.5 },
        originalEvent: { stopPropagation },
      });
    });
    await waitFor(() =>
      expect(map.easeTo).toHaveBeenCalledWith({
        center: [-97.5, 34.5],
        zoom: 11,
        duration: 450,
      }),
    );
    expect(stopPropagation).toHaveBeenCalledOnce();
  });

  it("keeps the selected site visible and counts intact until clusters expand at zoom 9", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.camera.zoom = 8.5;
    map.queryResult = [
      {
        properties: { cluster_id: 42, point_count: 3 },
        geometry: { type: "Point", coordinates: [-105, 39] },
      },
    ];
    map.styleLoaded = true;
    act(() => map.emit("load"));
    const selected = mapMocks.Marker.instances.find(
      ({ element }) => element.dataset.siteId === "a",
    )?.element;
    const other = mapMocks.Marker.instances.find(
      ({ element }) => element.dataset.siteId === "b",
    )?.element;
    const count = mapMocks.Marker.instances.find(({ element }) =>
      element.classList.contains("site-cluster-count"),
    );
    expect(selected).not.toHaveClass("is-clustered-view");
    expect(selected).not.toHaveClass("is-label-hidden");
    expect(selected?.querySelector<HTMLElement>(".site-marker__pulse")?.style.visibility).toBe(
      "visible",
    );
    expect(other).toHaveClass("is-clustered-view");
    expect(count?.element).toHaveTextContent("3");
    expect(count?.remove).not.toHaveBeenCalled();
    expect(map.easeTo).not.toHaveBeenCalled();

    map.camera.zoom = 9;
    act(() => map.emit("moveend"));
    expect(other).not.toHaveClass("is-clustered-view");
    expect(selected?.querySelector<HTMLElement>(".site-marker__pulse")?.style.visibility).toBe("");
    expect(count?.remove).toHaveBeenCalledOnce();
  });

  it.each([
    "unmount",
    "source replacement",
    "source data update",
    "newer click",
  ] as const)("ignores pending cluster expansion after %s so stale work cannot move the camera", async (change) => {
    const props = {
      sites: threeSites,
      links: twoLinks,
      selection: { kind: "site" as const, id: "a" },
      onSelect: vi.fn(),
    };
    const rendered = render(<MapCanvas {...props} />);
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));
    const source = map.sources.get("network-sites");
    if (!source) throw new Error("Expected site source");
    let resolveExpansion!: (zoom: number) => void;
    const pending = new Promise<number>((resolve) => {
      resolveExpansion = resolve;
    });
    source.getClusterExpansionZoom.mockReturnValueOnce(pending);
    const click = {
      features: [{ properties: { cluster_id: 42 } }],
      lngLat: { lng: -105, lat: 39 },
      originalEvent: { stopPropagation: vi.fn() },
    };
    act(() => map.emit("click:network-site-clusters", click));
    if (change === "unmount") rendered.unmount();
    else if (change === "source replacement") map.addSource("network-sites", {});
    else if (change === "source data update")
      rendered.rerender(
        <MapCanvas
          {...props}
          sites={threeSites.map((site) => ({ ...site, name: `${site.name} updated` }))}
        />,
      );
    else await act(async () => map.emit("click:network-site-clusters", click));
    map.easeTo.mockClear();
    await act(async () => {
      resolveExpansion(12);
      await pending;
    });
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("handles a worker rejection and permits another cluster expansion", async () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));
    const source = map.sources.get("network-sites");
    if (!source) throw new Error("Expected site source");
    source.getClusterExpansionZoom.mockRejectedValueOnce(new Error("Cluster disappeared"));
    const click = {
      features: [{ properties: { cluster_id: 42 } }],
      lngLat: { lng: -105, lat: 39 },
      originalEvent: { stopPropagation: vi.fn() },
    };
    await act(async () => map.emit("click:network-site-clusters", click));
    expect(map.easeTo).not.toHaveBeenCalled();
    await act(async () => map.emit("click:network-site-clusters", click));
    expect(map.easeTo).toHaveBeenCalledWith({ center: [-105, 39], zoom: 11, duration: 450 });
  });

  // Distance and bearing already exist in the inspector; the point of the chip is
  // that the number sits on the geometry it describes.
  it("prints the selected link's distance and bearing at the path midpoint", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "link", id: "ab" }}
        unitSystem="metric"
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));
    expect(screen.getByText("8.05 km · 90.0° true")).toBeVisible();
  });

  // Past ~z8 the bundled Natural Earth extract genuinely has no content. Saying
  // so is the difference between "this area is unmapped" and "this map stops here".
  it("admits where the bundled basemap runs out, and only there", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        mapContext={OFFLINE_MAP_CONTEXT}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.styleLoaded = true;
    act(() => map.emit("load"));
    // The mock camera sits at z8 — the last zoom that still carries content.
    expect(screen.queryByText(/no detail at this zoom/u)).toBeNull();

    map.camera.zoom = 11;
    act(() => map.emit("move"));
    expect(screen.getByText(/Bundled basemap has no detail at this zoom/u)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss basemap detail notice" }));
    expect(screen.queryByText(/no detail at this zoom/u)).toBeNull();
  });

  // Once clusters have expanded, labels are placed against the visible points.
  it("applies the computed label side and visibility to each marker", () => {
    render(
      <MapCanvas
        sites={threeSites}
        links={twoLinks}
        selection={{ kind: "site", id: "a" }}
        onSelect={vi.fn()}
      />,
    );
    const map = mapMocks.MockMap.instances[0];
    if (!map) throw new Error("Expected map instance");
    map.camera.zoom = 10;
    map.styleLoaded = true;
    act(() => map.emit("load"));

    // The mock projects every site into the left half of a 1200px canvas, and
    // jsdom measures each chip as 0x0 so nothing can collide: all three keep
    // their names on the default side.
    const markers = mapMocks.Marker.instances.map(({ element }) => element);
    expect(markers).toHaveLength(3);
    for (const marker of markers) {
      expect(marker.classList.contains("is-label-hidden")).toBe(false);
      expect(marker.classList.contains("is-label-left")).toBe(false);
    }

    // Pan so every marker lands in the right half; chips must flip inward rather
    // than write off the edge of the canvas.
    map.project = ([longitude]: [number, number]) => ({ x: 1000 + longitude + 105, y: 300 });
    act(() => map.emit("move"));
    for (const marker of markers) {
      expect(marker.classList.contains("is-label-left")).toBe(true);
    }
  });
});
