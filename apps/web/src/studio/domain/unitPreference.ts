import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { UnitSystem } from "./units";

/**
 * Project-level unit-system preference (item 05).
 *
 * The preference is stored PER PROJECT (keyed by project id) in local settings —
 * never in the project file, which stays canonical SI for every reader. It defaults
 * to `metric`, matching the metric-native entry forms, so read surfaces and editors
 * speak the same system out of the box (the reviews' core finding was metric
 * editors paired with imperial read surfaces).
 *
 * The Settings-popover editor that lets a user flip this lives in a separate change
 * (dead-affordance sweep / Settings popover); this module is the seam it drives —
 * `setUnitSystem` is the setter, and the context lets deeply-nested editor fields
 * read the preference without threading a prop through the editor shell.
 */

const STORAGE_PREFIX = "rfstudio:unit-system:";
const DEFAULT_UNIT_SYSTEM: UnitSystem = "metric";

function storageKey(projectId: string): string {
  return `${STORAGE_PREFIX}${projectId}`;
}

export function loadUnitSystem(projectId: string): UnitSystem {
  try {
    return localStorage.getItem(storageKey(projectId)) === "imperial" ? "imperial" : "metric";
  } catch {
    return DEFAULT_UNIT_SYSTEM;
  }
}

export function saveUnitSystem(projectId: string, system: UnitSystem): void {
  try {
    localStorage.setItem(storageKey(projectId), system);
  } catch {
    // Local settings are best-effort; a storage failure must never block planning.
  }
}

/**
 * Owns the preference for a project: loads the persisted value, re-loads when the
 * active project changes, and persists every change. Returned by App and passed to
 * read surfaces; also fed into the context provider for editor fields.
 */
export function useUnitSystemPreference(
  projectId: string,
): readonly [UnitSystem, (system: UnitSystem) => void] {
  const [system, setSystem] = useState<UnitSystem>(() => loadUnitSystem(projectId));
  useEffect(() => {
    setSystem(loadUnitSystem(projectId));
  }, [projectId]);
  const update = useCallback(
    (next: UnitSystem) => {
      setSystem(next);
      saveUnitSystem(projectId, next);
    },
    [projectId],
  );
  return [system, update];
}

/** Defaults to metric so a form rendered without a provider (e.g. in a unit test)
 * still behaves deterministically. */
export const UnitSystemContext = createContext<UnitSystem>(DEFAULT_UNIT_SYSTEM);

export function useUnitSystem(): UnitSystem {
  return useContext(UnitSystemContext);
}
