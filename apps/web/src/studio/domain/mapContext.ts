import { useCallback, useEffect, useState } from "react";

export type BasemapMode = "offline" | "topographic" | "satellite" | "hybrid";
export type MapDimension = "2d" | "3d";

export interface MapContextPreference {
  readonly schemaVersion: 1;
  readonly basemap: BasemapMode;
  readonly dimension: MapDimension;
  readonly terrainExaggeration: number;
  /** Advanced aid, off by default (#184): edge graticule + live pointer readout. */
  readonly showCoordinateGrid: boolean;
}

export const DEFAULT_MAP_CONTEXT: MapContextPreference = {
  schemaVersion: 1,
  basemap: "satellite",
  dimension: "2d",
  terrainExaggeration: 1,
  showCoordinateGrid: false,
};

/** Renderer fallback when an online map source is unavailable. */
export const OFFLINE_MAP_CONTEXT: MapContextPreference = {
  ...DEFAULT_MAP_CONTEXT,
  basemap: "offline",
};

const STORAGE_KEY = "rfstudio.map-context.v1";
const QUARANTINE_STORAGE_KEY = "rfstudio.map-context.quarantine";

function hasUnsupportedSchemaVersion(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as { schemaVersion?: unknown };
  return candidate.schemaVersion !== undefined && candidate.schemaVersion !== 1;
}

function storageOrUndefined(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function validateMapContext(value: unknown): MapContextPreference {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { ...DEFAULT_MAP_CONTEXT };
  // Missing versions are accepted as the legacy v0 shape, but an explicit
  // unknown version may carry semantics that v1 cannot safely interpret.
  if (hasUnsupportedSchemaVersion(value)) return { ...DEFAULT_MAP_CONTEXT };
  const candidate = value as Partial<MapContextPreference>;
  const basemap: BasemapMode =
    candidate.basemap === "topographic" ||
    candidate.basemap === "satellite" ||
    candidate.basemap === "hybrid" ||
    candidate.basemap === "offline"
      ? candidate.basemap
      : DEFAULT_MAP_CONTEXT.basemap;
  const requestedDimension: MapDimension = candidate.dimension === "3d" ? "3d" : "2d";
  // Contextual terrain requires an online DEM source. Persisted or manually
  // composed offline+3D preferences are normalized rather than exposed as a
  // flat view labelled "3D".
  const dimension: MapDimension =
    basemap === "offline" && requestedDimension === "3d" ? "2d" : requestedDimension;
  const terrainExaggeration =
    typeof candidate.terrainExaggeration === "number" &&
    Number.isFinite(candidate.terrainExaggeration)
      ? Math.min(2, Math.max(0.5, candidate.terrainExaggeration))
      : DEFAULT_MAP_CONTEXT.terrainExaggeration;
  const showCoordinateGrid = candidate.showCoordinateGrid === true;
  return { schemaVersion: 1, basemap, dimension, terrainExaggeration, showCoordinateGrid };
}

export function loadMapContext(storage?: Storage): MapContextPreference {
  const target = storageOrUndefined(storage);
  if (!target) return { ...DEFAULT_MAP_CONTEXT };
  try {
    const raw = target.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MAP_CONTEXT };
    const parsed: unknown = JSON.parse(raw);
    if (hasUnsupportedSchemaVersion(parsed)) {
      try {
        // Preserve the exact bytes for diagnostics or a future migration. Only
        // remove the active value after the quarantine write succeeds.
        target.setItem(QUARANTINE_STORAGE_KEY, raw);
        target.removeItem(STORAGE_KEY);
      } catch {
        // Machine preferences remain best-effort; the unsupported value is still
        // rejected for this session even when storage is not writable.
      }
      return { ...DEFAULT_MAP_CONTEXT };
    }
    return validateMapContext(parsed);
  } catch {
    return { ...DEFAULT_MAP_CONTEXT };
  }
}

export function saveMapContext(value: MapContextPreference, storage?: Storage): void {
  const target = storageOrUndefined(storage);
  if (!target) return;
  try {
    target.setItem(STORAGE_KEY, JSON.stringify(validateMapContext(value)));
  } catch {
    // Machine preferences are best-effort and never block project editing.
  }
}

export function useMapContextPreference(): readonly [
  MapContextPreference,
  (patch: Partial<Omit<MapContextPreference, "schemaVersion">>) => void,
] {
  const [value, setValue] = useState(loadMapContext);
  useEffect(() => saveMapContext(value), [value]);
  const update = useCallback(
    (patch: Partial<Omit<MapContextPreference, "schemaVersion">>) =>
      setValue((current) => validateMapContext({ ...current, ...patch })),
    [],
  );
  return [value, update];
}
