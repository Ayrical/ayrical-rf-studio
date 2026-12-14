import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSplitter } from "./WorkspaceSplitter";

function renderSplitter(overrides: Partial<Parameters<typeof WorkspaceSplitter>[0]> = {}) {
  const onResize = vi.fn();
  const onReset = vi.fn();
  const onCollapse = vi.fn();
  render(
    <WorkspaceSplitter
      orientation="vertical"
      label="Resize explorer panel"
      value={266}
      min={200}
      max={460}
      onResize={onResize}
      onReset={onReset}
      collapse={{ label: "Collapse explorer panel", icon: null, onCollapse }}
      workspaceRef={createRef<HTMLElement>()}
      {...overrides}
    />,
  );
  return { onResize, onReset, onCollapse, separator: screen.getByRole("separator") };
}

describe("WorkspaceSplitter keyboard resize", () => {
  it("exposes the ARIA window-splitter contract for assistive tech", () => {
    // WHY: the resize handle is only accessible if SR users get a real
    // separator with a live value and its bounds.
    const { separator } = renderSplitter();
    expect(separator).toHaveAttribute("aria-orientation", "vertical");
    expect(separator).toHaveAttribute("aria-valuenow", "266");
    expect(separator).toHaveAttribute("aria-valuemin", "200");
    expect(separator).toHaveAttribute("aria-valuemax", "460");
    expect(separator).toHaveAttribute("tabindex", "0");
  });

  it("nudges by a step with arrows and jumps by a page with Shift", () => {
    const { onResize, separator } = renderSplitter();
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(282);
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(onResize).toHaveBeenLastCalledWith(250);
    fireEvent.keyDown(separator, { key: "ArrowRight", shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(330);
  });

  it("goes to the exact bounds with Home/End", () => {
    const { onResize, separator } = renderSplitter();
    fireEvent.keyDown(separator, { key: "Home" });
    expect(onResize).toHaveBeenLastCalledWith(200);
    fireEvent.keyDown(separator, { key: "End" });
    expect(onResize).toHaveBeenLastCalledWith(460);
  });

  it("never exceeds the max bound even when already at it", () => {
    // WHY: a held arrow at the edge must clamp, not overshoot into the map.
    const { onResize, separator } = renderSplitter({ value: 460 });
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(460);
  });

  it("inverts arrow direction for a left-edge (inspector/profile) handle", () => {
    // WHY: on the inspector's left edge, moving the handle right must SHRINK the
    // inspector, matching the pointer drag — otherwise keys fight the mouse.
    const { onResize, separator } = renderSplitter({ invert: true });
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(250);
  });

  it("collapses on Enter and resets on double-click", () => {
    const { onReset, onCollapse, separator } = renderSplitter();
    fireEvent.keyDown(separator, { key: "Enter" });
    expect(onCollapse).toHaveBeenCalledTimes(1);
    fireEvent.doubleClick(separator);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
