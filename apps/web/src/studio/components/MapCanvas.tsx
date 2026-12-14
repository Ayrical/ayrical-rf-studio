import { interpolateWgs84 } from "@ayrical-rf/map-core";
import { X } from "lucide-react";
import type {
  GeoJSONSource,
  LngLatBoundsLike,
  MapLayerMouseEvent,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  MapMouseEvent,
} from "maplibre-gl";
import * as maplibregl from "maplibre-gl";
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useEffect, useRef, useState } from "react";
import { nodeStatusLabel } from "../domain/enumLabels";
import {
  DEFAULT_MAP_CONTEXT,
  type MapContextPreference,
  OFFLINE_MAP_CONTEXT,
} from "../domain/mapContext";
import { buildGraticule } from "../domain/mapGraticule";
import { type MapLabelCandidate, planMapLabels } from "../domain/mapLabels";
import { bundledBasemapOutOfDetail, formatPathFurniture } from "../domain/mapReferenceFrame";
import {
  BASEMAP_PROVENANCE,
  CONTEXT_TERRAIN_SOURCE_ID,
  mapStyleForContext,
  NETWORK_LINK_COLORS,
  SITE_MARKER_COLORS,
} from "../domain/mapStyle";
import {
  buildNetworkFeatures,
  buildSiteFeatures,
  formatPointerCoordinate,
  linkBounds,
  type MapBounds,
  positionInBounds,
  projectMapViewport,
  siteIdSignature,
  sitesBounds,
} from "../domain/mapViewport";
import { formatDistance, type UnitSystem } from "../domain/units";
import type { PlannedLink, Selection, Site } from "../types";
import { MapContextMenu, type MapContextMenuItem } from "./MapContextMenu";

/** Entity context-menu actions the map raises; App maps each to a real workflow. */
export type MapAction =
  | { readonly kind: "edit-site"; readonly id: string }
  | { readonly kind: "add-device"; readonly siteId: string }
  | { readonly kind: "plan-link-from"; readonly siteId: string }
  | { readonly kind: "delete-site"; readonly id: string }
  | { readonly kind: "edit-link"; readonly id: string }
  | { readonly kind: "view-profile"; readonly id: string };

export interface PlacementCoordinates {
  readonly longitude: number;
  readonly latitude: number;
}

interface MapCanvasProps {
  sites: Site[];
  links: PlannedLink[];
  selection: Selection;
  /** Changes when the host needs the current project's sites fitted after an import or file open. */
  fitToSitesRequest?: number;
  unitSystem?: UnitSystem;
  onSelect: (selection: Selection) => void;
  /** When true the pointer places a site; a click reports its coordinates. */
  placementActive?: boolean;
  onPlaceSite?: (coordinates: PlacementCoordinates) => void;
  onCancelPlacement?: () => void;
  onAction?: (action: MapAction) => void;
  mapContext?: MapContextPreference;
  onOnlineFallbackChange?: (fallback: boolean) => void;
}

interface SiteMarkerRecord {
  readonly marker: MapLibreMarker;
  readonly element: HTMLElement;
  readonly signature: string;
}

interface ClusterMarkerRecord {
  readonly marker: MapLibreMarker;
  readonly element: HTMLElement;
  readonly signature: string;
}

type ContextTarget =
  | { readonly kind: "site"; readonly id: string; readonly name: string }
  | { readonly kind: "link"; readonly id: string; readonly name: string }
  | { readonly kind: "canvas"; readonly longitude: number; readonly latitude: number };

interface ContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly target: ContextTarget;
}

interface TooltipState {
  readonly x: number;
  readonly y: number;
  readonly name: string;
  readonly detail: string;
  readonly status: PlannedLink["status"];
}

interface GraticuleTick {
  readonly key: string;
  readonly text: string;
  readonly axis: "meridian" | "parallel";
  readonly position: number;
}

/** Distance + bearing chip printed at the midpoint of the selected path. */
interface PathFurniture {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

const NETWORK_SOURCE = "network-links";
const NETWORK_CASING = "network-links-casing";
const NETWORK_LINE = "network-links-line";
const SITE_SOURCE = "network-sites";
const SITE_CLUSTER = "network-site-clusters";
const SITE_SELECTION = "network-sites-selection";
const SITE_CORE = "network-sites-core";
const GRATICULE_SOURCE = "graticule";
const FIT_PADDING = { top: 90, right: 90, bottom: 150, left: 90 } as const;
const BASEMAP_FAILURE_WINDOW_MS = 10_000;
const BASEMAP_FAILURE_THRESHOLD = 3;
/** Below this zoom MapLibre replaces nearby site dots with a count bubble. */
const SITE_CLUSTER_MAX_ZOOM = 8;

interface CameraSnapshot {
  readonly center: [number, number];
  readonly zoom: number;
  readonly pitch: number;
  readonly bearing: number;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function createSiteMarker(
  site: Site,
  onSelect: (selection: Selection) => void,
  onContext?: (site: Site, x: number, y: number) => void,
  /** Pointer entered/left this marker: a hovered site always keeps its name chip. */
  onHover?: (siteId: string | null) => void,
) {
  const button = document.createElement("button");
  button.className = `site-marker site-marker--${site.status}`;
  button.type = "button";
  button.dataset.siteId = site.id;
  // #124: the display label, not the stored discriminant. This used to announce
  // "DEN-001, online site" — an internal value that also claimed live reachability.
  button.setAttribute("aria-label", `${site.name}, ${nodeStatusLabel(site.status)} site`);
  const pulse = document.createElement("span");
  pulse.className = "site-marker__pulse";
  const core = document.createElement("span");
  core.className = "site-marker__core";
  const label = document.createElement("span");
  label.className = "site-marker__label";
  const name = document.createElement("strong");
  name.textContent = site.name;
  label.append(name);
  if (site.code) {
    const code = document.createElement("span");
    code.className = "site-marker__code";
    code.textContent = site.code;
    label.append(code);
  }
  button.append(pulse, core, label);
  button.addEventListener("click", () => onSelect({ kind: "site", id: site.id }));
  if (onHover) {
    button.addEventListener("pointerenter", () => onHover(site.id));
    button.addEventListener("pointerleave", () => onHover(null));
    button.addEventListener("focus", () => onHover(site.id));
    button.addEventListener("blur", () => onHover(null));
  }
  button.addEventListener("contextmenu", (event) => {
    if (!onContext) return;
    event.preventDefault();
    event.stopPropagation();
    onContext(site, event.clientX, event.clientY);
  });
  return button;
}

function markerSignature(site: Site): string {
  return JSON.stringify([site.name, site.code, site.status, ...site.coordinates]);
}

function boundsToLngLatBounds(bounds: MapBounds): LngLatBoundsLike {
  return [
    [bounds.west, bounds.south],
    [bounds.east, bounds.north],
  ];
}

function isDegenerate(bounds: MapBounds): boolean {
  return bounds.west === bounds.east && bounds.south === bounds.north;
}

function styleForContext(context: MapContextPreference) {
  return mapStyleForContext(context);
}

function captureCamera(map: MapLibreMap): CameraSnapshot {
  const center = map.getCenter();
  return {
    center: [center.lng, center.lat],
    zoom: map.getZoom(),
    pitch: map.getPitch(),
    bearing: map.getBearing(),
  };
}

function isContextual3D(context: MapContextPreference): boolean {
  return context.basemap !== "offline" && context.dimension === "3d";
}

function cameraForContext(
  camera: CameraSnapshot,
  context: MapContextPreference,
  wasThreeDimensional: boolean,
): CameraSnapshot {
  const isThreeDimensional = isContextual3D(context);
  return {
    ...camera,
    pitch: isThreeDimensional ? (wasThreeDimensional ? camera.pitch : 55) : 0,
    bearing: isThreeDimensional ? camera.bearing : 0,
  };
}

function restoreCamera(map: MapLibreMap, camera: CameraSnapshot, duration: number): void {
  map.easeTo({ ...camera, duration });
}

function restorePreferredOrientation(
  currentCamera: CameraSnapshot,
  preferredCamera: CameraSnapshot | undefined,
): CameraSnapshot {
  return preferredCamera
    ? {
        ...currentCamera,
        pitch: preferredCamera.pitch,
        bearing: preferredCamera.bearing,
      }
    : currentCamera;
}

function mapViewBounds(map: MapLibreMap): MapBounds | null {
  if (typeof map.getBounds !== "function") return null;
  const raw = map.getBounds();
  return { west: raw.getWest(), south: raw.getSouth(), east: raw.getEast(), north: raw.getNorth() };
}

function installNetworkLayers(map: MapLibreMap): void {
  if (!map.getSource(NETWORK_SOURCE))
    map.addSource(NETWORK_SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      promoteId: "id",
    });
  if (!map.getSource(SITE_SOURCE))
    map.addSource(SITE_SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      promoteId: "id",
      cluster: true,
      clusterMaxZoom: SITE_CLUSTER_MAX_ZOOM,
      clusterRadius: 48,
    });
  // Network lines are installed before the site layers so the site cores and
  // selection halo paint on top of link endpoints. MapLibre draws later-added
  // layers above earlier ones; adding sites first would bury each connected
  // site's core under the line casing that terminates on the same pixel.
  if (!map.getLayer(NETWORK_CASING))
    map.addLayer({
      id: NETWORK_CASING,
      type: "line",
      source: NETWORK_SOURCE,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": NETWORK_LINK_COLORS.casing,
        "line-width": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          8,
          ["boolean", ["feature-state", "hover"], false],
          6,
          4,
        ],
        "line-opacity": 0.55,
      },
    });
  if (!map.getLayer(NETWORK_LINE))
    map.addLayer({
      id: NETWORK_LINE,
      type: "line",
      source: NETWORK_SOURCE,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          NETWORK_LINK_COLORS.selected,
          [
            "match",
            ["get", "status"],
            "warning",
            NETWORK_LINK_COLORS.warning,
            "healthy",
            NETWORK_LINK_COLORS.healthy,
            NETWORK_LINK_COLORS.draft,
          ],
        ],
        "line-width": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          4,
          ["boolean", ["feature-state", "hover"], false],
          3,
          2,
        ],
        "line-opacity": ["case", ["boolean", ["feature-state", "selected"], false], 1, 0.82],
      },
    });
  if (!map.getLayer(SITE_CLUSTER))
    map.addLayer({
      id: SITE_CLUSTER,
      type: "circle",
      source: SITE_SOURCE,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": ["step", ["get", "point_count"], 15, 10, 19, 50, 23, 250, 27],
        "circle-color": SITE_MARKER_COLORS.clusterFill,
        "circle-stroke-color": SITE_MARKER_COLORS.clusterStroke,
        "circle-stroke-width": 1.5,
      },
    });
  if (!map.getLayer(SITE_SELECTION))
    map.addLayer({
      id: SITE_SELECTION,
      type: "circle",
      source: SITE_SOURCE,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-radius": ["case", ["boolean", ["feature-state", "selected"], false], 12, 0],
        "circle-color": SITE_MARKER_COLORS.selectionFill,
        "circle-stroke-color": SITE_MARKER_COLORS.selection,
        "circle-stroke-width": 2,
      },
    });
  if (!map.getLayer(SITE_CORE))
    map.addLayer({
      id: SITE_CORE,
      type: "circle",
      source: SITE_SOURCE,
      filter: ["!", ["has", "point_count"]],
      paint: {
        // Planned sites are smaller and lighter than existing sites, so status
        // survives greyscale without drawing a bright ring around every imported point.
        "circle-radius": ["match", ["get", "status"], "planned", 4.5, 6],
        "circle-color": [
          "match",
          ["get", "status"],
          "planned",
          SITE_MARKER_COLORS.planned,
          SITE_MARKER_COLORS.existing,
        ],
        "circle-opacity": ["match", ["get", "status"], "planned", 0.76, 1],
        "circle-stroke-color": SITE_MARKER_COLORS.stroke,
        "circle-stroke-width": 1,
      },
    });
}

function syncNetwork(
  map: MapLibreMap,
  sites: readonly Site[],
  links: readonly PlannedLink[],
): void {
  const source = map.getSource(NETWORK_SOURCE) as GeoJSONSource | undefined;
  const siteSource = map.getSource(SITE_SOURCE) as GeoJSONSource | undefined;
  if (!source) return;
  source.setData(buildNetworkFeatures(sites, links) as never);
  siteSource?.setData(buildSiteFeatures(sites) as never);
}

function applySelectionState(map: MapLibreMap, selection: Selection): void {
  if (typeof map.removeFeatureState !== "function" || !map.getSource(NETWORK_SOURCE)) return;
  map.removeFeatureState({ source: NETWORK_SOURCE });
  if (map.getSource(SITE_SOURCE)) map.removeFeatureState({ source: SITE_SOURCE });
  if (selection.kind === "link") {
    map.setFeatureState({ source: NETWORK_SOURCE, id: selection.id }, { selected: true });
    map.triggerRepaint?.();
  }
  if (selection.kind === "site" && map.getSource(SITE_SOURCE)) {
    map.setFeatureState({ source: SITE_SOURCE, id: selection.id }, { selected: true });
    map.triggerRepaint?.();
  }
}

function selectionBounds(
  sites: readonly Site[],
  links: readonly PlannedLink[],
  selection: Selection,
): MapBounds | null {
  if (selection.kind === "site") {
    const site = sites.find(({ id }) => id === selection.id);
    if (!site) return null;
    return {
      west: site.coordinates[0],
      south: site.coordinates[1],
      east: site.coordinates[0],
      north: site.coordinates[1],
    };
  }
  if (selection.kind === "link") {
    const link = links.find(({ id }) => id === selection.id);
    return link ? linkBounds(sites, link) : null;
  }
  return null;
}

function moveToBounds(map: MapLibreMap, bounds: MapBounds): void {
  const duration = prefersReducedMotion() ? 0 : 600;
  if (isDegenerate(bounds)) {
    map.easeTo({ center: [bounds.west, bounds.south], zoom: 13, duration });
    return;
  }
  map.fitBounds(boundsToLngLatBounds(bounds), { padding: FIT_PADDING, maxZoom: 13, duration });
}

function fitAll(map: MapLibreMap, sites: readonly Site[]): void {
  const bounds = sitesBounds(sites);
  if (bounds) moveToBounds(map, bounds);
}

function fitSelection(
  map: MapLibreMap,
  sites: readonly Site[],
  links: readonly PlannedLink[],
  selection: Selection,
): void {
  const bounds = selectionBounds(sites, links, selection);
  if (bounds) moveToBounds(map, bounds);
  else fitAll(map, sites);
}

function easeToSelectionIfOffscreen(
  map: MapLibreMap,
  sites: readonly Site[],
  links: readonly PlannedLink[],
  selection: Selection,
): void {
  const view = mapViewBounds(map);
  const target = selectionBounds(sites, links, selection);
  if (!view || !target) return;
  const centerLng = (target.west + target.east) / 2;
  const centerLat = (target.south + target.north) / 2;
  if (positionInBounds(view, centerLng, centerLat)) return;
  map.easeTo({ center: [centerLng, centerLat], duration: prefersReducedMotion() ? 0 : 500 });
}

export function MapCanvas({
  sites,
  links,
  selection,
  fitToSitesRequest = 0,
  unitSystem = "metric",
  onSelect,
  placementActive = false,
  onPlaceSite,
  onCancelPlacement,
  onAction,
  mapContext = DEFAULT_MAP_CONTEXT,
  onOnlineFallbackChange,
}: MapCanvasProps) {
  // Read once at map init below; the preference is stable per project (a live toggle
  // re-mounts the map). Held in a ref so the init effect stays mount-only.
  const unitSystemRef = useRef(unitSystem);
  unitSystemRef.current = unitSystem;
  const mapContextRef = useRef(mapContext);
  mapContextRef.current = mapContext;
  const appliedMapContextRef = useRef(mapContext);
  const fallbackRef = useRef(false);
  const preferredCameraBeforeFallbackRef = useRef<CameraSnapshot | undefined>(undefined);
  const onOnlineFallbackChangeRef = useRef(onOnlineFallbackChange);
  onOnlineFallbackChangeRef.current = onOnlineFallbackChange;
  const scaleControlRef = useRef<maplibregl.ScaleControl | null>(null);
  // The scale control is created once at map init; keep its displayed unit in
  // lockstep with the project preference so the map can never show a different
  // unit system than the explorer, forms, and tooltips.
  // The path chip is stated in the same system, so this effect restates every
  // distance the map itself prints, not just the scale bar's.
  useEffect(() => {
    scaleControlRef.current?.setUnit(unitSystem === "imperial" ? "imperial" : "metric");
    updateInstrumentsRef.current();
  }, [unitSystem]);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRecordsRef = useRef(new Map<string, SiteMarkerRecord>());
  const clusterMarkerRecordsRef = useRef(new Map<number, ClusterMarkerRecord>());
  const clusterGenerationRef = useRef(0);
  const initialSitesRef = useRef(sites);
  const sitesRef = useRef(sites);
  const linksRef = useRef(links);
  const selectionRef = useRef(selection);
  const onSelectRef = useRef(onSelect);
  const onActionRef = useRef(onAction);
  const onPlaceSiteRef = useRef(onPlaceSite);
  const onCancelPlacementRef = useRef(onCancelPlacement);
  const placementRef = useRef(placementActive);
  const hoveredLinkRef = useRef<string | null>(null);
  const networkBoundRef = useRef(false);
  const bindNetworkEventsRef = useRef<() => void>(() => undefined);
  const prevSiteSignatureRef = useRef(siteIdSignature(sites));
  const prevFitToSitesRequestRef = useRef(fitToSitesRequest);
  const hoveredSiteRef = useRef<string | null>(null);
  const updateInstrumentsRef = useRef<() => void>(() => undefined);
  const [pointerCoordinate, setPointerCoordinate] = useState<string>();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [coverageWarning, setCoverageWarning] = useState<string>();
  const [mapUnavailable, setMapUnavailable] = useState(false);
  const [onlineFallback, setOnlineFallback] = useState(false);
  const [graticuleTicks, setGraticuleTicks] = useState<GraticuleTick[]>([]);
  const [pathFurniture, setPathFurniture] = useState<PathFurniture | null>(null);
  const [basemapDetailExhausted, setBasemapDetailExhausted] = useState(false);
  const [basemapNoticeDismissed, setBasemapNoticeDismissed] = useState(false);

  sitesRef.current = sites;
  linksRef.current = links;
  selectionRef.current = selection;
  onSelectRef.current = onSelect;
  onActionRef.current = onAction;
  onPlaceSiteRef.current = onPlaceSite;
  onCancelPlacementRef.current = onCancelPlacement;
  placementRef.current = placementActive;

  // --- one-time map construction -------------------------------------------
  useEffect(() => {
    if (!containerRef.current) return;
    const viewport = projectMapViewport(initialSitesRef.current);
    // MapLibre 6 computes a sibling worker URL at runtime; let Vite emit its bundled worker.
    maplibregl.setWorkerUrl(mapWorkerUrl);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleForContext(mapContextRef.current),
      center: viewport.kind === "bounds" ? viewport.southwest : viewport.center,
      zoom: viewport.kind === "bounds" ? 9 : viewport.zoom,
      pitch: isContextual3D(mapContextRef.current) ? 55 : 0,
      attributionControl: false,
      maxPitch: 85,
    });
    // MapLibre 6 returns a partial map when WebGL2 initialization fails.
    // Keep the surrounding project editor usable instead of invoking controls on it.
    if (!map.getCanvas().getContext("webgl2")) {
      map.remove();
      setMapUnavailable(true);
      return;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    const scaleControl = new maplibregl.ScaleControl({
      unit: unitSystemRef.current === "imperial" ? "imperial" : "metric",
      maxWidth: 120,
    });
    map.addControl(scaleControl, "bottom-left");
    scaleControlRef.current = scaleControl;

    if (viewport.kind === "bounds") {
      map.fitBounds([viewport.southwest, viewport.northeast], {
        padding: FIT_PADDING,
        maxZoom: 13,
        duration: 0,
      });
    }

    // Off by default (#184): the edge grid is an advanced aid a planner opts
    // into through the Layers panel, not always-on map chrome.
    const updateGraticule = () => {
      if (!mapContextRef.current.showCoordinateGrid) {
        setGraticuleTicks((current) => (current.length ? [] : current));
        return;
      }
      const bounds = mapViewBounds(map);
      if (!bounds) return;
      const graticule = buildGraticule(bounds, map.getZoom?.() ?? 3);
      (map.getSource(GRATICULE_SOURCE) as GeoJSONSource | undefined)?.setData(
        graticule.data as never,
      );
      setGraticuleTicks(
        graticule.labels.map((label) => {
          const point = map.project([label.longitude, label.latitude]);
          return {
            key: `${label.axis}:${label.text}`,
            text: label.text,
            axis: label.axis,
            position: label.axis === "meridian" ? point.x : point.y,
          };
        }),
      );
    };

    // --- site name chips: flip, collide, and thin out (design review A5) -----
    const updateSiteLabels = () => {
      const container = map.getContainer?.();
      if (!container) return;
      const clusteredView = (map.getZoom?.() ?? 0) < SITE_CLUSTER_MAX_ZOOM + 1;
      const viewport = { width: container.clientWidth, height: container.clientHeight };
      const selectedSiteId =
        selectionRef.current.kind === "site" ? selectionRef.current.id : undefined;
      const candidates: MapLabelCandidate[] = [];
      for (const [siteId, record] of markerRecordsRef.current) {
        const site = sitesRef.current.find(({ id }) => id === siteId);
        const chip = record.element.querySelector<HTMLElement>(".site-marker__label");
        if (!site || !chip) continue;
        const point = map.project(site.coordinates);
        candidates.push({
          id: siteId,
          x: point.x,
          y: point.y,
          width: chip.offsetWidth,
          height: chip.offsetHeight,
          pinned: siteId === selectedSiteId || siteId === hoveredSiteRef.current,
        });
      }
      const plan = planMapLabels(candidates, viewport, map.getZoom?.() ?? 0);
      for (const [siteId, record] of markerRecordsRef.current) {
        const placement = plan.get(siteId);
        const selectedInCluster = clusteredView && siteId === selectedSiteId;
        record.element.classList.toggle("is-clustered-view", clusteredView && !selectedInCluster);
        // Clustered source features cannot draw the selected site's WebGL halo.
        // Keep its exact position visible without changing the user's camera.
        const pulse = record.element.querySelector<HTMLElement>(".site-marker__pulse");
        if (pulse) pulse.style.visibility = selectedInCluster ? "visible" : "";
        record.element.classList.toggle("is-label-left", placement?.side === "left");
        record.element.classList.toggle("is-label-above", placement?.vertical === "above");
        record.element.classList.toggle("is-label-hidden", placement?.hidden !== false);
      }
    };

    // MapLibre symbol text needs network-fetched glyph PBFs, which the offline
    // map deliberately forbids. Clustering stays in the worker, while visible
    // counts render as DOM markers so “10 sites” works online and offline.
    const updateClusterMarkers = () => {
      const removeAll = () => {
        for (const { marker } of clusterMarkerRecordsRef.current.values()) marker.remove();
        clusterMarkerRecordsRef.current.clear();
      };
      if ((map.getZoom?.() ?? 0) >= SITE_CLUSTER_MAX_ZOOM + 1 || !map.getLayer(SITE_CLUSTER)) {
        removeAll();
        return;
      }
      const rendered = map.queryRenderedFeatures({ layers: [SITE_CLUSTER] });
      const expected = new Set<number>();
      for (const feature of rendered) {
        const clusterId = Number(feature.properties?.cluster_id);
        const count = Number(feature.properties?.point_count);
        if (
          !Number.isFinite(clusterId) ||
          !Number.isFinite(count) ||
          feature.geometry.type !== "Point"
        )
          continue;
        const [longitude, latitude] = feature.geometry.coordinates;
        if (typeof longitude !== "number" || typeof latitude !== "number") continue;
        expected.add(clusterId);
        const signature = `${count}:${longitude}:${latitude}`;
        const existing = clusterMarkerRecordsRef.current.get(clusterId);
        if (existing?.signature === signature) continue;
        existing?.marker.remove();
        const element = document.createElement("span");
        element.className = "site-cluster-count";
        element.textContent = String(count);
        element.setAttribute("aria-hidden", "true");
        const marker = new maplibregl.Marker({ element, anchor: "center" })
          .setLngLat([longitude, latitude])
          .addTo(map);
        clusterMarkerRecordsRef.current.set(clusterId, { marker, element, signature });
      }
      for (const [clusterId, record] of clusterMarkerRecordsRef.current) {
        if (expected.has(clusterId)) continue;
        record.marker.remove();
        clusterMarkerRecordsRef.current.delete(clusterId);
      }
    };

    // --- distance/bearing on the selected path (design review B3) -----------
    const updatePathFurniture = () => {
      const selection = selectionRef.current;
      const link =
        selection.kind === "link"
          ? linksRef.current.find(({ id }) => id === selection.id)
          : undefined;
      const endpoints = link?.endpointIds.map((endpointId) =>
        sitesRef.current.find(({ id }) => id === endpointId),
      );
      const [from, to] = endpoints ?? [];
      if (!link || !from || !to) {
        setPathFurniture((current) => (current ? null : current));
        return;
      }
      try {
        const midpoint = interpolateWgs84(
          { longitude: from.coordinates[0], latitude: from.coordinates[1] },
          { longitude: to.coordinates[0], latitude: to.coordinates[1] },
          0.5,
        );
        const point = map.project([midpoint.longitude, midpoint.latitude]);
        setPathFurniture({
          x: point.x,
          y: point.y,
          text: formatPathFurniture(
            link.distanceMeters,
            link.initialBearingDegrees,
            unitSystemRef.current,
          ),
        });
      } catch {
        // Antipodal endpoints have no unique great circle and so no midpoint.
        setPathFurniture(null);
      }
    };

    const updateBasemapDetailNotice = () =>
      setBasemapDetailExhausted(
        bundledBasemapOutOfDetail(mapContextRef.current.basemap, map.getZoom?.() ?? 0),
      );

    const updateInstruments = () => {
      updateGraticule();
      updateSiteLabels();
      updatePathFurniture();
      updateBasemapDetailNotice();
    };
    updateInstrumentsRef.current = updateInstruments;

    // Off by default (#184): the live pointer readout is an advanced aid, not
    // a persistent chip on the default planning workspace.
    const handleMouseMove = (event: MapMouseEvent) => {
      if (!mapContextRef.current.showCoordinateGrid) return;
      setPointerCoordinate(formatPointerCoordinate(event.lngLat.lng, event.lngLat.lat));
    };
    const handleMouseLeave = () => setPointerCoordinate(undefined);

    const handleMapClick = (event: MapMouseEvent) => {
      setContextMenu(null);
      if (placementRef.current)
        onPlaceSiteRef.current?.({ longitude: event.lngLat.lng, latitude: event.lngLat.lat });
    };

    const handleLinkClick = (event: MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id === "string") {
        event.originalEvent?.stopPropagation?.();
        onSelectRef.current({ kind: "link", id });
      }
    };
    const handleSiteClick = (event: MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      event.originalEvent?.stopPropagation?.();
      onSelectRef.current({ kind: "site", id });
    };
    const handleClusterClick = (event: MapLayerMouseEvent) => {
      const clusterId = Number(event.features?.[0]?.properties?.cluster_id);
      if (!Number.isFinite(clusterId)) return;
      event.originalEvent?.stopPropagation?.();
      const center: [number, number] = [event.lngLat.lng, event.lngLat.lat];
      const source = map.getSource(SITE_SOURCE) as GeoJSONSource | undefined;
      if (!source) return;
      const generation = ++clusterGenerationRef.current;
      void source
        .getClusterExpansionZoom(clusterId)
        .then((zoom) => {
          if (
            mapRef.current !== map ||
            map.getSource(SITE_SOURCE) !== source ||
            clusterGenerationRef.current !== generation
          )
            return;
          map.easeTo({ center, zoom, duration: prefersReducedMotion() ? 0 : 450 });
        })
        .catch(() => {
          // A replaced source or removed map can invalidate the worker's cluster ID.
          // Keep the current camera and allow a new click on the current cluster.
        });
    };
    const handleSitePointerEnter = () => {
      map.getCanvas().style.cursor = placementRef.current ? "crosshair" : "pointer";
    };
    const handleSitePointerLeave = () => {
      map.getCanvas().style.cursor = placementRef.current ? "crosshair" : "";
    };
    const handleLinkMove = (event: MapLayerMouseEvent) => {
      map.getCanvas().style.cursor = placementRef.current ? "crosshair" : "pointer";
      const properties = event.features?.[0]?.properties;
      const id = properties?.id;
      if (!properties || typeof id !== "string") return;
      if (hoveredLinkRef.current && hoveredLinkRef.current !== id)
        map.setFeatureState(
          { source: NETWORK_SOURCE, id: hoveredLinkRef.current },
          { hover: false },
        );
      hoveredLinkRef.current = id;
      map.setFeatureState({ source: NETWORK_SOURCE, id }, { hover: true });
      const distanceMeters = Number(properties.distanceMeters);
      const frequency = Number(properties.frequencyGhz);
      setTooltip({
        x: event.point.x,
        y: event.point.y,
        name: String(properties.name ?? "Link"),
        detail: `${Number.isFinite(frequency) ? frequency : "—"} GHz · ${
          Number.isFinite(distanceMeters)
            ? formatDistance(distanceMeters, unitSystemRef.current)
            : "—"
        }`,
        status: (properties.status as PlannedLink["status"]) ?? "draft",
      });
    };
    const handleLinkLeave = () => {
      map.getCanvas().style.cursor = placementRef.current ? "crosshair" : "";
      if (hoveredLinkRef.current)
        map.setFeatureState(
          { source: NETWORK_SOURCE, id: hoveredLinkRef.current },
          { hover: false },
        );
      hoveredLinkRef.current = null;
      setTooltip(null);
    };

    const handleContextMenu = (event: MapMouseEvent) => {
      event.preventDefault?.();
      const rendered =
        typeof map.queryRenderedFeatures === "function"
          ? map.queryRenderedFeatures(event.point, { layers: [NETWORK_LINE] })
          : [];
      const linkFeature = rendered[0];
      const clientX = event.originalEvent?.clientX ?? event.point.x;
      const clientY = event.originalEvent?.clientY ?? event.point.y;
      if (linkFeature && typeof linkFeature.properties?.id === "string") {
        setContextMenu({
          x: clientX,
          y: clientY,
          target: {
            kind: "link",
            id: linkFeature.properties.id,
            name: String(linkFeature.properties.name ?? "Link"),
          },
        });
        return;
      }
      setContextMenu({
        x: clientX,
        y: clientY,
        target: { kind: "canvas", longitude: event.lngLat.lng, latitude: event.lngLat.lat },
      });
    };

    const bindNetworkEvents = () => {
      if (networkBoundRef.current || !map.getLayer(NETWORK_LINE)) return;
      map.on("click", NETWORK_LINE, handleLinkClick);
      map.on("mousemove", NETWORK_LINE, handleLinkMove);
      map.on("mouseleave", NETWORK_LINE, handleLinkLeave);
      map.on("click", SITE_CORE, handleSiteClick);
      map.on("click", SITE_CLUSTER, handleClusterClick);
      map.on("mouseenter", SITE_CORE, handleSitePointerEnter);
      map.on("mouseleave", SITE_CORE, handleSitePointerLeave);
      map.on("mouseenter", SITE_CLUSTER, handleSitePointerEnter);
      map.on("mouseleave", SITE_CLUSTER, handleSitePointerLeave);
      networkBoundRef.current = true;
    };
    bindNetworkEventsRef.current = bindNetworkEvents;

    const handleLoad = () => {
      installNetworkLayers(map);
      clusterGenerationRef.current += 1;
      syncNetwork(map, sitesRef.current, linksRef.current);
      bindNetworkEvents();
      applySelectionState(map, selectionRef.current);
      updateInstruments();
      updateClusterMarkers();
    };
    const handleStyleLoad = () => handleLoad();
    let retryTimer: number | undefined;
    let basemapTileFailureTimes: number[] = [];
    const fallbackToOffline = () => {
      if (fallbackRef.current || mapContextRef.current.basemap === "offline") return;
      preferredCameraBeforeFallbackRef.current = captureCamera(map);
      basemapTileFailureTimes = [];
      fallbackRef.current = true;
      setOnlineFallback(true);
      setCoverageWarning(undefined);
      onOnlineFallbackChangeRef.current?.(true);
      map.setStyle(styleForContext(OFFLINE_MAP_CONTEXT));
      restoreCamera(
        map,
        cameraForContext(preferredCameraBeforeFallbackRef.current, OFFLINE_MAP_CONTEXT, true),
        0,
      );
      retryTimer = window.setTimeout(() => retryPreferredContext(), 15_000);
    };
    const handleMapError = (event: unknown) => {
      const sourceId =
        typeof event === "object" && event !== null && "sourceId" in event
          ? (event as { sourceId?: unknown }).sourceId
          : undefined;
      if (sourceId !== "basemap" && sourceId !== CONTEXT_TERRAIN_SOURCE_ID) return;
      const isTileError = typeof event === "object" && event !== null && "tile" in event;
      if (globalThis.navigator?.onLine === false) {
        fallbackToOffline();
        return;
      }
      if (sourceId === CONTEXT_TERRAIN_SOURCE_ID) {
        setCoverageWarning(
          "Visual terrain coverage is partial here. Missing tiles are not treated as zero elevation and do not enter RF calculations.",
        );
        return;
      }
      if (isTileError) {
        const now = Date.now();
        basemapTileFailureTimes = basemapTileFailureTimes
          .filter((timestamp) => now - timestamp <= BASEMAP_FAILURE_WINDOW_MS)
          .concat(now);
        if (basemapTileFailureTimes.length >= BASEMAP_FAILURE_THRESHOLD) {
          fallbackToOffline();
          return;
        }
        setCoverageWarning(
          "The selected basemap has a missing tile in this view. Other available tiles remain visible, and the preferred basemap retries automatically.",
        );
        return;
      }
      fallbackToOffline();
    };
    const retryPreferredContext = () => {
      if (!fallbackRef.current) return;
      if (globalThis.navigator?.onLine === false) return;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      retryTimer = undefined;
      const preferredCamera = restorePreferredOrientation(
        captureCamera(map),
        preferredCameraBeforeFallbackRef.current,
      );
      preferredCameraBeforeFallbackRef.current = undefined;
      basemapTileFailureTimes = [];
      fallbackRef.current = false;
      setOnlineFallback(false);
      setCoverageWarning(undefined);
      onOnlineFallbackChangeRef.current?.(false);
      map.setStyle(styleForContext(mapContextRef.current));
      restoreCamera(
        map,
        cameraForContext(
          preferredCamera,
          mapContextRef.current,
          isContextual3D(mapContextRef.current),
        ),
        prefersReducedMotion() ? 0 : 450,
      );
    };
    const handleSourceData = (event: unknown) => {
      if (typeof event !== "object" || event === null || !("sourceId" in event)) return;
      const sourceId = (event as { sourceId?: unknown }).sourceId;
      const loaded =
        "isSourceLoaded" in event &&
        (event as { isSourceLoaded?: unknown }).isSourceLoaded === true;
      if (sourceId === "basemap" && loaded) basemapTileFailureTimes = [];
      if (sourceId === SITE_SOURCE && loaded) updateClusterMarkers();
    };
    const handleMoveEnd = () => {
      updateInstruments();
      updateClusterMarkers();
    };

    map.on("mousemove", handleMouseMove);
    map.on("click", handleMapClick);
    map.on("contextmenu", handleContextMenu);
    map.on("load", handleLoad);
    map.on("style.load", handleStyleLoad);
    map.on("error", handleMapError);
    map.on("sourcedata", handleSourceData);
    map.on("moveend", handleMoveEnd);
    map.on("move", updateInstruments);
    window.addEventListener("online", retryPreferredContext);
    window.addEventListener("offline", fallbackToOffline);
    map.getCanvas().addEventListener("mouseleave", handleMouseLeave);

    return () => {
      map.getCanvas().removeEventListener("mouseleave", handleMouseLeave);
      window.removeEventListener("online", retryPreferredContext);
      window.removeEventListener("offline", fallbackToOffline);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      for (const { marker } of markerRecordsRef.current.values()) marker.remove();
      markerRecordsRef.current.clear();
      for (const { marker } of clusterMarkerRecordsRef.current.values()) marker.remove();
      clusterMarkerRecordsRef.current.clear();
      networkBoundRef.current = false;
      bindNetworkEventsRef.current = () => undefined;
      updateInstrumentsRef.current = () => undefined;
      hoveredLinkRef.current = null;
      hoveredSiteRef.current = null;
      mapRef.current = null;
      // Null the control ref too: the unit-sync effect runs before this map is
      // reconstructed on remount (StrictMode, project switches), and setUnit on
      // a removed control reads its detached map and crashes the project view.
      scaleControlRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    if (appliedMapContextRef.current === mapContext) return;
    const previousContext = appliedMapContextRef.current;
    appliedMapContextRef.current = mapContext;
    const map = mapRef.current;
    if (!map) return;
    const camera = restorePreferredOrientation(
      captureCamera(map),
      preferredCameraBeforeFallbackRef.current,
    );
    preferredCameraBeforeFallbackRef.current = undefined;
    fallbackRef.current = false;
    setOnlineFallback(false);
    setCoverageWarning(undefined);
    // Deliberately switching the basemap is the answer the notice asks for, so a
    // return to the bundled map earns the note again rather than staying muted.
    if (previousContext.basemap !== mapContext.basemap) setBasemapNoticeDismissed(false);
    onOnlineFallbackChangeRef.current?.(false);
    map.setStyle(styleForContext(mapContext));
    restoreCamera(
      map,
      cameraForContext(camera, mapContext, isContextual3D(previousContext)),
      prefersReducedMotion() ? 0 : 450,
    );
  }, [mapContext]);

  // --- markers + network geometry + fit-on-open ----------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const openSiteMenu = (site: Site, x: number, y: number) =>
      setContextMenu({ x, y, target: { kind: "site", id: site.id, name: site.name } });
    const trackHover = (siteId: string | null) => {
      if (hoveredSiteRef.current === siteId) return;
      hoveredSiteRef.current = siteId;
      updateInstrumentsRef.current();
    };
    const expectedIds = new Set(sites.map(({ id }) => id));
    for (const [siteId, record] of markerRecordsRef.current) {
      if (expectedIds.has(siteId)) continue;
      record.marker.remove();
      markerRecordsRef.current.delete(siteId);
    }
    for (const site of sites) {
      const signature = markerSignature(site);
      const existing = markerRecordsRef.current.get(site.id);
      if (existing?.signature === signature) continue;
      existing?.marker.remove();
      const element = createSiteMarker(
        site,
        (nextSelection) => onSelectRef.current(nextSelection),
        openSiteMenu,
        trackHover,
      );
      const marker = new maplibregl.Marker({ element, anchor: "center" })
        .setLngLat(site.coordinates)
        .addTo(map);
      markerRecordsRef.current.set(site.id, { marker, element, signature });
    }
    for (const { element } of markerRecordsRef.current.values()) {
      element.classList.toggle("is-selected", element.dataset.siteId === selectionRef.current.id);
    }

    // A changed site set keeps the existing add/remove behavior. The explicit request also covers
    // link-only imports and opened projects that reuse the same site IDs. Coordinate-only edits do
    // neither, so they never fight the user's manual pan/zoom.
    const signature = siteIdSignature(sites);
    const fitRequested = fitToSitesRequest !== prevFitToSitesRequestRef.current;
    if (signature !== prevSiteSignatureRef.current || fitRequested) {
      prevSiteSignatureRef.current = signature;
      prevFitToSitesRequestRef.current = fitToSitesRequest;
      fitAll(map, sites);
    }

    updateInstrumentsRef.current();
    if (!map.isStyleLoaded?.()) return;
    clusterGenerationRef.current += 1;
    syncNetwork(map, sites, links);
    bindNetworkEventsRef.current();
    applySelectionState(map, selectionRef.current);
  }, [sites, links, fitToSitesRequest]);

  // --- selection: paint + ease-to when offscreen ---------------------------
  useEffect(() => {
    for (const { element } of markerRecordsRef.current.values()) {
      element.classList.toggle("is-selected", element.dataset.siteId === selection.id);
    }
    updateInstrumentsRef.current();
    const map = mapRef.current;
    if (!map?.isStyleLoaded?.()) return;
    applySelectionState(map, selection);
    easeToSelectionIfOffscreen(map, sitesRef.current, linksRef.current, selection);
  }, [selection]);

  // --- placement cursor ----------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (map && typeof map.getCanvas === "function")
      map.getCanvas().style.cursor = placementActive ? "crosshair" : "";
  }, [placementActive]);

  // --- keyboard: Fit (F / Shift+F), Escape ---------------------------------
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (contextMenu) setContextMenu(null);
        else if (placementRef.current) onCancelPlacementRef.current?.();
        return;
      }
      if (event.key.toLowerCase() === "f" && !event.metaKey && !event.ctrlKey) {
        const target = event.target;
        if (
          event.isComposing ||
          (target instanceof Element &&
            target.matches("input, textarea, select, [contenteditable]")) ||
          document.querySelector('[role="dialog"]')
        )
          return;
        const map = mapRef.current;
        if (!map) return;
        event.preventDefault();
        if (event.shiftKey) fitAll(map, sitesRef.current);
        else fitSelection(map, sitesRef.current, linksRef.current, selectionRef.current);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [contextMenu]);

  const buildContextItems = (target: ContextTarget): MapContextMenuItem[] => {
    if (target.kind === "site") {
      return [
        {
          id: "edit",
          label: "Edit site…",
          onSelect: () => onActionRef.current?.({ kind: "edit-site", id: target.id }),
        },
        {
          id: "device",
          label: "Add device",
          onSelect: () => onActionRef.current?.({ kind: "add-device", siteId: target.id }),
        },
        {
          id: "plan",
          label: "Plan link from here",
          onSelect: () => onActionRef.current?.({ kind: "plan-link-from", siteId: target.id }),
        },
        {
          id: "delete",
          label: "Delete site…",
          danger: true,
          onSelect: () => onActionRef.current?.({ kind: "delete-site", id: target.id }),
        },
      ];
    }
    if (target.kind === "link") {
      return [
        {
          id: "edit",
          label: "Edit link…",
          onSelect: () => onActionRef.current?.({ kind: "edit-link", id: target.id }),
        },
        {
          id: "profile",
          label: "View path profile",
          onSelect: () => onActionRef.current?.({ kind: "view-profile", id: target.id }),
        },
      ];
    }
    return [
      {
        id: "add",
        label: "Add site here",
        onSelect: () =>
          onPlaceSiteRef.current?.({ longitude: target.longitude, latitude: target.latitude }),
      },
    ];
  };

  return (
    <>
      <section
        ref={containerRef}
        className={placementActive ? "map-canvas is-placing" : "map-canvas"}
        aria-label="Interactive project map"
        tabIndex={-1}
      />
      <div className="map-instruments">
        <button
          type="button"
          className="map-fit-button"
          title="Fit network (Shift+F) · fit selection (F)"
          onClick={() => {
            const map = mapRef.current;
            if (map) fitAll(map, sitesRef.current);
          }}
        >
          Fit
        </button>
        {isContextual3D(mapContext) && !onlineFallback ? (
          <button
            type="button"
            className="map-fit-button"
            title="Reset 3D camera north-up"
            onClick={() => {
              if (fallbackRef.current) return;
              mapRef.current?.easeTo({
                pitch: 55,
                bearing: 0,
                duration: prefersReducedMotion() ? 0 : 450,
              });
            }}
          >
            Reset 3D
          </button>
        ) : null}
        {mapContext.showCoordinateGrid ? (
          <output className="map-coordinate numeric" aria-live="off">
            {pointerCoordinate ?? "Move pointer over map for coordinates"}
          </output>
        ) : null}
      </div>
      <div className="map-graticule-labels" aria-hidden="true">
        {mapContext.showCoordinateGrid
          ? graticuleTicks.map((tick) => (
              <span
                key={tick.key}
                className={`map-graticule-label map-graticule-label--${tick.axis}`}
                style={tick.axis === "meridian" ? { left: tick.position } : { top: tick.position }}
              >
                {tick.text}
              </span>
            ))
          : null}
      </div>
      {pathFurniture ? (
        <div
          className="map-path-chip numeric"
          style={{ left: pathFurniture.x, top: pathFurniture.y }}
          aria-hidden="true"
        >
          {pathFurniture.text}
        </div>
      ) : null}
      {basemapDetailExhausted && !basemapNoticeDismissed ? (
        <div className="map-basemap-notice" role="status">
          <span>
            Bundled basemap has no detail at this zoom — switch basemap (needs network) or import
            terrain.
          </span>
          <button
            type="button"
            aria-label="Dismiss basemap detail notice"
            onClick={() => setBasemapNoticeDismissed(true)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* The fallback is a map state, so it belongs on the map (#362) — a planner should not have
       * to open Layers to learn the imagery went away. It takes the top-centre slot the coverage
       * warning vacates: fallbackToOffline() clears coverageWarning, so the two never co-render. */}
      {mapUnavailable ? (
        <div className="map-fallback-notice" role="alert">
          Map display requires WebGL 2. Enable browser hardware acceleration or use a supported
          browser. Project records and calculations remain available.
        </div>
      ) : null}
      {onlineFallback ? (
        <div className="map-fallback-notice" role="status">
          Showing the offline basemap — {BASEMAP_PROVENANCE[mapContext.basemap].label} tiles are not
          loading. Retrying automatically.
        </div>
      ) : null}
      {placementActive ? (
        <div className="map-placement-hint" role="status">
          Click the map to place a site · Esc cancels
        </div>
      ) : null}
      {coverageWarning ? (
        <div className="map-coverage-warning" role="status">
          {coverageWarning}
        </div>
      ) : null}
      {tooltip ? (
        <div
          className={`map-link-tooltip map-link-tooltip--${tooltip.status}`}
          style={{ left: tooltip.x, top: tooltip.y }}
        >
          <strong>{tooltip.name}</strong>
          <span className="numeric">{tooltip.detail}</span>
        </div>
      ) : null}
      {contextMenu ? (
        <MapContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          heading={
            contextMenu.target.kind === "canvas"
              ? "Map"
              : contextMenu.target.name || contextMenu.target.kind
          }
          items={buildContextItems(contextMenu.target)}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
    </>
  );
}
