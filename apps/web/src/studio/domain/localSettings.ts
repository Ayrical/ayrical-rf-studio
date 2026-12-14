/*
 * Machine-local workspace layout — persisted per project in browser/Tauri
 * localStorage, NEVER in the project file (item 21).
 *
 * The plan states two things that only appear to conflict: layout is "per
 * machine in local settings — never in the project file" AND each project keeps
 * its own layout. Both hold here: the store is a single localStorage object
 * (per machine) keyed by project id (per project). A project file copied to
 * another machine carries no layout; the layout travels with the machine.
 *
 * This module is pure and storage-injectable so the persistence round-trip,
 * the resize clamps, and the collapse flags are all testable without a DOM.
 */

export interface WorkspaceLayout {
  /** Explorer (left) panel width in px, when not collapsed. */
  readonly explorerWidth: number;
  /** Inspector (right) panel width in px, when not collapsed. */
  readonly inspectorWidth: number;
  /** Profile tray height in px, when shown and not collapsed. */
  readonly profileHeight: number;
  readonly explorerCollapsed: boolean;
  readonly inspectorCollapsed: boolean;
  readonly profileCollapsed: boolean;
}

export interface LayoutBound {
  readonly min: number;
  readonly default: number;
  readonly max: number;
}

/**
 * Sane bounds for each resizable dimension. Defaults reproduce the previous
 * hardcoded grid (266 / 336 / 206) so nothing shifts for users who never drag.
 */
export const WORKSPACE_LAYOUT_BOUNDS: Readonly<
  Record<"explorerWidth" | "inspectorWidth" | "profileHeight", LayoutBound>
> = {
  explorerWidth: { min: 200, default: 266, max: 460 },
  inspectorWidth: { min: 260, default: 336, max: 560 },
  profileHeight: { min: 140, default: 206, max: 520 },
};

/** Collapsed side panels shrink to a fixed icon rail; the profile tray to its bar. */
export const WORKSPACE_RAIL_PX = 36;
export const PROFILE_RAIL_PX = 42;

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = {
  explorerWidth: WORKSPACE_LAYOUT_BOUNDS.explorerWidth.default,
  inspectorWidth: WORKSPACE_LAYOUT_BOUNDS.inspectorWidth.default,
  profileHeight: WORKSPACE_LAYOUT_BOUNDS.profileHeight.default,
  explorerCollapsed: false,
  inspectorCollapsed: false,
  profileCollapsed: false,
};

const STORAGE_KEY = "rfstudio.workspace-layout.v1";

/** Clamp a single dimension to its bounds; non-finite input falls back to default. */
export function clampDimension(value: number, bound: LayoutBound): number {
  if (!Number.isFinite(value)) return bound.default;
  return Math.min(bound.max, Math.max(bound.min, Math.round(value)));
}

/** Normalise a possibly-partial / untrusted layout into a fully clamped one. */
export function clampWorkspaceLayout(
  partial: Partial<WorkspaceLayout> | null | undefined,
): WorkspaceLayout {
  const source = partial ?? {};
  return {
    explorerWidth: clampDimension(
      source.explorerWidth ?? DEFAULT_WORKSPACE_LAYOUT.explorerWidth,
      WORKSPACE_LAYOUT_BOUNDS.explorerWidth,
    ),
    inspectorWidth: clampDimension(
      source.inspectorWidth ?? DEFAULT_WORKSPACE_LAYOUT.inspectorWidth,
      WORKSPACE_LAYOUT_BOUNDS.inspectorWidth,
    ),
    profileHeight: clampDimension(
      source.profileHeight ?? DEFAULT_WORKSPACE_LAYOUT.profileHeight,
      WORKSPACE_LAYOUT_BOUNDS.profileHeight,
    ),
    explorerCollapsed: source.explorerCollapsed === true,
    inspectorCollapsed: source.inspectorCollapsed === true,
    profileCollapsed: source.profileCollapsed === true,
  };
}

function resolveStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  try {
    return typeof globalThis.localStorage?.getItem === "function"
      ? globalThis.localStorage
      : undefined;
  } catch {
    // Access to localStorage can throw (privacy modes, sandboxed frames).
    return undefined;
  }
}

function readStore(storage: Storage): Record<string, Partial<WorkspaceLayout>> {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, Partial<WorkspaceLayout>>)
      : {};
  } catch {
    // Corrupt JSON must never break the workspace — fall back to defaults.
    return {};
  }
}

/** Load the clamped layout for a project; defaults on any absence or corruption. */
export function loadWorkspaceLayout(projectId: string, storage?: Storage): WorkspaceLayout {
  const store = resolveStorage(storage);
  if (!store) return { ...DEFAULT_WORKSPACE_LAYOUT };
  return clampWorkspaceLayout(readStore(store)[projectId]);
}

/** Persist the clamped layout for a project, preserving other projects' entries. */
export function saveWorkspaceLayout(
  projectId: string,
  layout: WorkspaceLayout,
  storage?: Storage,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const next = { ...readStore(store), [projectId]: clampWorkspaceLayout(layout) };
    store.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A failed write (quota, disabled storage) must not surface as an app error;
    // the layout simply stays in memory for the session.
  }
}
