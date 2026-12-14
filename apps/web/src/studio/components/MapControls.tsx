import {
  Box,
  Crosshair,
  Download,
  Image,
  Layers3,
  Map as MapIcon,
  MapPinPlus,
  MousePointer2,
  Route,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_MAP_CONTEXT,
  type MapContextPreference,
  OFFLINE_MAP_CONTEXT,
} from "../domain/mapContext";
import { BASEMAP_PROVENANCE } from "../domain/mapStyle";

interface MapControlsProps {
  onAddSite: () => void;
  onSelect: () => void;
  onPlanLink: () => void;
  onOpenOffline: () => void;
  onOpenImport: () => void;
  placementActive?: boolean;
  mapContext?: MapContextPreference;
  onlineFallback?: boolean;
  onMapContextChange?: (patch: Partial<Omit<MapContextPreference, "schemaVersion">>) => void;
}

export function MapControls({
  onAddSite,
  onSelect,
  onPlanLink,
  onOpenOffline,
  onOpenImport,
  placementActive = false,
  mapContext = DEFAULT_MAP_CONTEXT,
  onlineFallback = false,
  onMapContextChange,
}: MapControlsProps) {
  const [showLayers, setShowLayers] = useState(false);
  const [showProvenance, setShowProvenance] = useState(false);
  const layersTriggerRef = useRef<HTMLButtonElement>(null);
  const closeLayersRef = useRef<HTMLButtonElement>(null);
  const layersWereOpenRef = useRef(false);
  // A fallback is a renderer state, not a preference change. Present the
  // actual flat Offline context while retaining `mapContext` for retry.
  const effectiveMapContext = onlineFallback ? OFFLINE_MAP_CONTEXT : mapContext;

  useEffect(() => {
    if (showLayers) {
      layersWereOpenRef.current = true;
      closeLayersRef.current?.focus();
      const closeOnEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setShowLayers(false);
      };
      window.addEventListener("keydown", closeOnEscape);
      return () => window.removeEventListener("keydown", closeOnEscape);
    }
    if (layersWereOpenRef.current) {
      layersWereOpenRef.current = false;
      layersTriggerRef.current?.focus();
    }
    return undefined;
  }, [showLayers]);
  // The "Add site" tool is a mode: it stays lit while the map awaits a click.
  const tools = [
    { id: "select", label: "Select", icon: MousePointer2, onActivate: onSelect },
    { id: "site", label: "Add site", icon: MapPinPlus, onActivate: onAddSite },
  ];

  return (
    <>
      <div className="map-tools" role="toolbar" aria-label="Map planning tools">
        {tools.map(({ id, label, icon: Icon, onActivate }) => (
          <button
            key={id}
            type="button"
            className={(placementActive ? "site" : "select") === id ? "is-active" : undefined}
            aria-label={label}
            aria-pressed={(placementActive ? "site" : "select") === id}
            onClick={onActivate}
          >
            <Icon size={16} />
            <span>{label}</span>
          </button>
        ))}
        <span className="tool-separator" />
        <div className="map-tool-commands">
          <button type="button" aria-label="Plan link" onClick={onPlanLink}>
            <Route size={16} />
            <span>Plan link</span>
          </button>
          <button
            aria-label="Layers"
            ref={layersTriggerRef}
            type="button"
            onClick={() => {
              onSelect();
              setShowLayers((shown) => !shown);
            }}
            aria-expanded={showLayers}
          >
            <Layers3 size={16} />
            <span>Layers</span>
          </button>
          <button
            type="button"
            aria-label="Regional data"
            onClick={(event) => {
              event.currentTarget.focus();
              onSelect();
              onOpenOffline();
            }}
          >
            <Download size={16} />
            <span>Regional data</span>
          </button>
          <button
            type="button"
            aria-label="Import"
            onClick={() => {
              onSelect();
              onOpenImport();
            }}
          >
            <Upload size={16} />
            <span>Import</span>
          </button>
        </div>
      </div>

      {showLayers ? (
        <div className="layers-popover" role="dialog" aria-label="Map layers">
          <div className="popover-heading">
            <div>
              <span className="eyebrow">Map context</span>
              <h3>Layers & sources</h3>
            </div>
            <button
              ref={closeLayersRef}
              type="button"
              className="icon-button"
              onClick={() => setShowLayers(false)}
              aria-label="Close layers"
            >
              <X size={16} />
            </button>
          </div>
          <fieldset className="basemap-picker">
            <legend>Basemap</legend>
            {(
              [
                ["offline", "Offline", MapIcon],
                ["topographic", "Topo", MapIcon],
                ["satellite", "Satellite", Image],
                ["hybrid", "Hybrid", Image],
              ] as const
            ).map(([value, label, Icon]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="basemap"
                  value={value}
                  checked={effectiveMapContext.basemap === value}
                  onChange={() =>
                    onMapContextChange?.({
                      basemap: value,
                      ...(value === "offline" ? { dimension: "2d" } : {}),
                    })
                  }
                />
                <span className="basemap-option">
                  <Icon size={17} /> {label}
                </span>
              </label>
            ))}
            <p className="basemap-coverage-note">
              Topo, Satellite, and Hybrid are USGS tiles: United States only, and they need a
              network connection. Offline works anywhere.
            </p>
          </fieldset>
          <fieldset className="map-dimension-picker">
            <legend>View</legend>
            <label>
              <input
                type="radio"
                name="map-dimension"
                checked={effectiveMapContext.dimension === "2d"}
                onChange={() => onMapContextChange?.({ dimension: "2d" })}
              />
              <span className="dimension-option">2D</span>
            </label>
            <label>
              <input
                type="radio"
                name="map-dimension"
                checked={effectiveMapContext.dimension === "3d"}
                onChange={() =>
                  onMapContextChange?.({
                    dimension: "3d",
                    ...(effectiveMapContext.basemap === "offline"
                      ? { basemap: "topographic" }
                      : {}),
                  })
                }
              />
              <span className="dimension-option">
                <Box size={15} /> Contextual 3D
              </span>
            </label>
          </fieldset>
          {effectiveMapContext.dimension === "3d" ? (
            <label className="terrain-exaggeration">
              <span>
                Terrain exaggeration{" "}
                <output>{effectiveMapContext.terrainExaggeration.toFixed(1)}×</output>
              </span>
              <input
                type="range"
                min="0.5"
                max="2"
                step="0.1"
                value={effectiveMapContext.terrainExaggeration}
                onChange={(event) =>
                  onMapContextChange?.({ terrainExaggeration: Number(event.target.value) })
                }
              />
            </label>
          ) : null}
          <label className="map-coordinate-grid-toggle">
            <input
              type="checkbox"
              checked={effectiveMapContext.showCoordinateGrid}
              onChange={(event) =>
                onMapContextChange?.({ showCoordinateGrid: event.target.checked })
              }
            />
            <span>Coordinate grid & pointer readout (advanced)</span>
          </label>
          {onlineFallback ? (
            <p className="layer-fallback-note" role="status">
              {BASEMAP_PROVENANCE[mapContext.basemap].label} tiles are not loading, so the map
              switched to Offline. Your choice is kept and retried automatically.
            </p>
          ) : null}
          <p className="layer-basemap-note">
            {effectiveMapContext.dimension === "3d"
              ? "Contextual 3D adds visual elevation tiles from a separate source. Coverage can be patchy, and it never replaces the terrain data RF results are calculated from."
              : BASEMAP_PROVENANCE[effectiveMapContext.basemap].limitation}
          </p>
          <button
            type="button"
            className="provenance-link"
            aria-expanded={showProvenance}
            onClick={() => setShowProvenance((shown) => !shown)}
          >
            <Crosshair size={14} /> View basemap provenance & license
          </button>
          {showProvenance ? (
            <p className="layer-provenance-note">
              Basemap: {BASEMAP_PROVENANCE[effectiveMapContext.basemap].attribution}.{" "}
              {BASEMAP_PROVENANCE[effectiveMapContext.basemap].limitation}{" "}
              {effectiveMapContext.dimension === "3d"
                ? "Visual terrain: Mapzen Terrarium tiles hosted by AWS, built from mixed public elevation sources. Coverage and resolution vary, and tiles can be missing. None of it feeds Fresnel or ITM results."
                : ""}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
