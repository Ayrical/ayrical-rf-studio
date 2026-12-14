import { COORDINATE_REGIONS, type CoordinateRegion } from "@ayrical-rf/import-core";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

/**
 * Project-level coordinate-region preference.
 *
 * The preference is stored PER PROJECT (keyed by project id) in local settings —
 * never in the project file, which keeps portable site coordinates canonical. It
 * defaults to `united-states`, matching the application's initial planning context.
 *
 * The Settings editor drives `setRegion`; the context lets deeply nested site
 * editors read the selected region without threading a prop through the shell.
 */

const STORAGE_PREFIX = "rfstudio:coordinate-region:";
const DEFAULT_STORAGE_KEY = `${STORAGE_PREFIX}default`;
const DEFAULT_REGION_ID = "united-states";
const DEFAULT_REGION: CoordinateRegion = (() => {
  const region =
    COORDINATE_REGIONS.find(({ id }) => id === DEFAULT_REGION_ID) ?? COORDINATE_REGIONS[0];
  if (!region) throw new Error("Coordinate region registry is empty");
  return region;
})();

function storageKey(projectId: string): string {
  return `${STORAGE_PREFIX}${projectId}`;
}

function regionById(id: string | null): CoordinateRegion {
  return COORDINATE_REGIONS.find((region) => region.id === id) ?? DEFAULT_REGION;
}

export function loadCoordinateRegion(projectId: string): CoordinateRegion {
  try {
    return regionById(
      localStorage.getItem(storageKey(projectId)) ?? localStorage.getItem(DEFAULT_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_REGION;
  }
}

/** Sets the machine default used by projects that have not chosen their own region yet. */
export function saveDefaultCoordinateRegion(region: CoordinateRegion): void {
  try {
    localStorage.setItem(DEFAULT_STORAGE_KEY, region.id);
  } catch {
    // Local settings are best-effort; a storage failure must never block planning.
  }
}

export function saveCoordinateRegion(projectId: string, region: CoordinateRegion): void {
  try {
    localStorage.setItem(storageKey(projectId), region.id);
  } catch {
    // Local settings are best-effort; a storage failure must never block planning.
  }
}

/**
 * Owns the preference for a project: loads the persisted value, re-loads when the
 * active project changes, and persists every change. Returned by App and passed to
 * Settings; also fed into the context provider for site coordinate entry.
 */
export function useCoordinateRegionPreference(
  projectId: string,
): readonly [CoordinateRegion, (region: CoordinateRegion) => void] {
  const [region, setRegion] = useState<CoordinateRegion>(() => loadCoordinateRegion(projectId));
  useEffect(() => {
    setRegion(loadCoordinateRegion(projectId));
  }, [projectId]);
  const update = useCallback(
    (next: CoordinateRegion) => {
      setRegion(next);
      saveCoordinateRegion(projectId, next);
    },
    [projectId],
  );
  return [region, update];
}

/** Defaults to United States so a form rendered without a provider (e.g. in a
 * unit test) still behaves deterministically. */
export const CoordinateRegionContext = createContext<CoordinateRegion>(DEFAULT_REGION);

export function useCoordinateRegion(): CoordinateRegion {
  return useContext(CoordinateRegionContext);
}
