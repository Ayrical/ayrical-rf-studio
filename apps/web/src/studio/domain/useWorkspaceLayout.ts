/*
 * useWorkspaceLayout — binds the pure layout model (localSettings.ts) to React:
 * loads per project, persists (debounced) on change, and exposes the resize /
 * collapse / reset handlers plus the CSS custom properties that drive the grid.
 */
import { type CSSProperties, useCallback, useEffect, useMemo, useState } from "react";
import {
  clampWorkspaceLayout,
  loadWorkspaceLayout,
  PROFILE_RAIL_PX,
  saveWorkspaceLayout,
  WORKSPACE_LAYOUT_BOUNDS,
  WORKSPACE_RAIL_PX,
  type WorkspaceLayout,
} from "./localSettings";
import { resolveMotionDuration } from "./motion";

const COLLAPSE_ANIM_MS = 180;
const SPLIT_PX = 6;
const PERSIST_DEBOUNCE_MS = 250;

export interface WorkspaceLayoutController {
  readonly layout: WorkspaceLayout;
  /** Inline custom properties + collapse data-attrs for the `.workspace` grid. */
  readonly gridProps: {
    readonly style: CSSProperties;
    readonly "data-explorer-collapsed": boolean;
    readonly "data-inspector-collapsed": boolean;
    readonly "data-profile-collapsed": boolean;
  };
  readonly setExplorerWidth: (px: number) => void;
  readonly setInspectorWidth: (px: number) => void;
  readonly setProfileHeight: (px: number) => void;
  readonly resetExplorerWidth: () => void;
  readonly resetInspectorWidth: () => void;
  readonly resetProfileHeight: () => void;
  readonly toggleExplorer: () => void;
  readonly toggleInspector: () => void;
  readonly toggleProfile: () => void;
}

export function useWorkspaceLayout(
  projectId: string,
  hasProfile: boolean,
): WorkspaceLayoutController {
  const [layout, setLayout] = useState<WorkspaceLayout>(() => loadWorkspaceLayout(projectId));

  // Re-load when the active project changes so each project keeps its own layout.
  useEffect(() => {
    setLayout(loadWorkspaceLayout(projectId));
  }, [projectId]);

  // Debounced persistence: a drag streams many updates; write once it settles.
  useEffect(() => {
    const id = setTimeout(() => saveWorkspaceLayout(projectId, layout), PERSIST_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [projectId, layout]);

  const patch = useCallback((next: Partial<WorkspaceLayout>) => {
    setLayout((current) => clampWorkspaceLayout({ ...current, ...next }));
  }, []);

  const setExplorerWidth = useCallback((px: number) => patch({ explorerWidth: px }), [patch]);
  const setInspectorWidth = useCallback((px: number) => patch({ inspectorWidth: px }), [patch]);
  const setProfileHeight = useCallback((px: number) => patch({ profileHeight: px }), [patch]);

  const resetExplorerWidth = useCallback(
    () => patch({ explorerWidth: WORKSPACE_LAYOUT_BOUNDS.explorerWidth.default }),
    [patch],
  );
  const resetInspectorWidth = useCallback(
    () => patch({ inspectorWidth: WORKSPACE_LAYOUT_BOUNDS.inspectorWidth.default }),
    [patch],
  );
  const resetProfileHeight = useCallback(
    () => patch({ profileHeight: WORKSPACE_LAYOUT_BOUNDS.profileHeight.default }),
    [patch],
  );

  const toggleExplorer = useCallback(
    () => setLayout((c) => ({ ...c, explorerCollapsed: !c.explorerCollapsed })),
    [],
  );
  const toggleInspector = useCallback(
    () => setLayout((c) => ({ ...c, inspectorCollapsed: !c.inspectorCollapsed })),
    [],
  );
  const toggleProfile = useCallback(
    () => setLayout((c) => ({ ...c, profileCollapsed: !c.profileCollapsed })),
    [],
  );

  const gridProps = useMemo(() => {
    const explorerTrack = layout.explorerCollapsed ? WORKSPACE_RAIL_PX : layout.explorerWidth;
    const inspectorTrack = layout.inspectorCollapsed ? WORKSPACE_RAIL_PX : layout.inspectorWidth;
    const profileTrack = !hasProfile
      ? 0
      : layout.profileCollapsed
        ? PROFILE_RAIL_PX
        : layout.profileHeight;
    const style = {
      "--explorer-track": `${explorerTrack}px`,
      "--inspector-track": `${inspectorTrack}px`,
      "--profile-track": `${profileTrack}px`,
      "--split-a": layout.explorerCollapsed ? "0px" : `${SPLIT_PX}px`,
      "--split-b": layout.inspectorCollapsed ? "0px" : `${SPLIT_PX}px`,
      "--profile-split": !hasProfile || layout.profileCollapsed ? "0px" : `${SPLIT_PX}px`,
      // Collapse/expand eases over this; drag zeroes it via `.is-resizing`.
      // resolveMotionDuration returns 0 under prefers-reduced-motion.
      "--layout-anim": `${resolveMotionDuration(COLLAPSE_ANIM_MS)}ms`,
    } as CSSProperties;
    return {
      style,
      "data-explorer-collapsed": layout.explorerCollapsed,
      "data-inspector-collapsed": layout.inspectorCollapsed,
      "data-profile-collapsed": hasProfile && layout.profileCollapsed,
    } as const;
  }, [layout, hasProfile]);

  return {
    layout,
    gridProps,
    setExplorerWidth,
    setInspectorWidth,
    setProfileHeight,
    resetExplorerWidth,
    resetInspectorWidth,
    resetProfileHeight,
    toggleExplorer,
    toggleInspector,
    toggleProfile,
  };
}
