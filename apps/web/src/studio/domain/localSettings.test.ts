import { describe, expect, it } from "vitest";
import {
  clampWorkspaceLayout,
  DEFAULT_WORKSPACE_LAYOUT,
  loadWorkspaceLayout,
  saveWorkspaceLayout,
  WORKSPACE_LAYOUT_BOUNDS,
  type WorkspaceLayout,
} from "./localSettings";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, String(value)),
  };
}

const custom: WorkspaceLayout = {
  explorerWidth: 320,
  inspectorWidth: 400,
  profileHeight: 260,
  explorerCollapsed: true,
  inspectorCollapsed: false,
  profileCollapsed: true,
};

describe("workspace layout persistence", () => {
  it("round-trips a full layout so a resized/collapsed workspace survives reload", () => {
    // WHY: the whole point of persistence is that an engineer's deliberate panel
    // sizing is still there next session — widths, heights, and collapse flags.
    const storage = memoryStorage();
    saveWorkspaceLayout("project-a", custom, storage);
    expect(loadWorkspaceLayout("project-a", storage)).toEqual(custom);
  });

  it("keeps each project's layout separate (per-project keying, one machine store)", () => {
    // WHY: the plan requires per-machine storage that never enters the project
    // file, yet each project keeps its own layout. Writing one must not clobber
    // another's entry.
    const storage = memoryStorage();
    saveWorkspaceLayout("project-a", custom, storage);
    saveWorkspaceLayout("project-b", DEFAULT_WORKSPACE_LAYOUT, storage);
    expect(loadWorkspaceLayout("project-a", storage)).toEqual(custom);
    expect(loadWorkspaceLayout("project-b", storage)).toEqual(DEFAULT_WORKSPACE_LAYOUT);
  });

  it("returns defaults for an unknown project", () => {
    expect(loadWorkspaceLayout("never-seen", memoryStorage())).toEqual(DEFAULT_WORKSPACE_LAYOUT);
  });

  it("falls back to defaults on corrupt storage rather than breaking the workspace", () => {
    // WHY: a corrupt local setting must never crash or blank the workspace —
    // fail-safe to the known-good default layout.
    const storage = memoryStorage();
    storage.setItem("rfstudio.workspace-layout.v1", "{ not json");
    expect(loadWorkspaceLayout("project-a", storage)).toEqual(DEFAULT_WORKSPACE_LAYOUT);
  });
});

describe("workspace layout bounds", () => {
  it("clamps oversized and undersized dimensions to sane bounds", () => {
    // WHY: a splitter must never let a panel eat the map or vanish — resize is
    // only safe because every dimension is clamped on the way in.
    const clamped = clampWorkspaceLayout({
      explorerWidth: 5000,
      inspectorWidth: 10,
      profileHeight: 99999,
    });
    expect(clamped.explorerWidth).toBe(WORKSPACE_LAYOUT_BOUNDS.explorerWidth.max);
    expect(clamped.inspectorWidth).toBe(WORKSPACE_LAYOUT_BOUNDS.inspectorWidth.min);
    expect(clamped.profileHeight).toBe(WORKSPACE_LAYOUT_BOUNDS.profileHeight.max);
  });

  it("replaces non-finite dimensions with their default", () => {
    const clamped = clampWorkspaceLayout({ explorerWidth: Number.NaN });
    expect(clamped.explorerWidth).toBe(WORKSPACE_LAYOUT_BOUNDS.explorerWidth.default);
  });

  it("clamps persisted out-of-range values on load (bounds tightened since a prior write)", () => {
    // WHY: bounds can change between releases; a stored width outside the new
    // range must be pulled back in, never trusted verbatim.
    const storage = memoryStorage();
    storage.setItem(
      "rfstudio.workspace-layout.v1",
      JSON.stringify({ "project-a": { explorerWidth: 9000 } }),
    );
    expect(loadWorkspaceLayout("project-a", storage).explorerWidth).toBe(
      WORKSPACE_LAYOUT_BOUNDS.explorerWidth.max,
    );
  });

  it("coerces non-boolean or missing collapse flags to false", () => {
    // WHY: untrusted persisted JSON can carry a truthy non-boolean; only a real
    // `true` should collapse a panel, and an absent flag defaults to expanded.
    const clamped = clampWorkspaceLayout({ explorerCollapsed: 1 as unknown as boolean });
    expect(clamped.explorerCollapsed).toBe(false);
    expect(clamped.inspectorCollapsed).toBe(false);
  });
});
