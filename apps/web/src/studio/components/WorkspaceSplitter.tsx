/*
 * WorkspaceSplitter — a keyboard-accessible resize handle for the workspace grid
 * (item 21, WAI-ARIA window-splitter pattern).
 *
 * Pointer: drag with pointer capture; double-click resets to the default size.
 * Keyboard: focus the separator, then Arrow keys nudge, Shift+Arrow/PageUp/Down
 * jump, Home/End go to the bounds, Enter collapses the panel to its rail. All
 * sizing goes through the same clamp the model enforces, so it can never exceed
 * bounds by pointer or key.
 *
 * The handle streams a live preview via `onResize` while suppressing the grid's
 * collapse transition (the workspace `.is-resizing` class) so the drag tracks
 * the pointer 1:1; the debounced persistence in the layout hook does the rest.
 */
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useRef,
} from "react";

const STEP = 16;
const PAGE_STEP = 64;

export interface WorkspaceSplitterProps {
  /** Orientation of the divider line: "vertical" resizes width, "horizontal" height. */
  orientation: "vertical" | "horizontal";
  className?: string;
  /** Accessible name of the separator, e.g. "Resize explorer panel". */
  label: string;
  value: number;
  min: number;
  max: number;
  /** When true, moving the handle toward larger client coords shrinks the value
   *  (used on the inspector's left edge and the profile's top edge). */
  invert?: boolean;
  /** Id of the panel this separator resizes (aria-controls). */
  controls?: string;
  onResize: (px: number) => void;
  onReset: () => void;
  collapse?: { label: string; icon: ReactNode; onCollapse: () => void };
  /** Workspace element; toggling `.is-resizing` suppresses the layout animation. */
  workspaceRef: RefObject<HTMLElement | null>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function WorkspaceSplitter({
  orientation,
  className,
  label,
  value,
  min,
  max,
  invert = false,
  controls,
  onResize,
  onReset,
  collapse,
  workspaceRef,
}: WorkspaceSplitterProps) {
  const dragging = useRef<{ start: number; base: number } | null>(null);
  const sign = invert ? -1 : 1;

  const setResizing = (on: boolean) => {
    workspaceRef.current?.classList.toggle("is-resizing", on);
  };

  const pointerPos = (event: PointerEvent) =>
    orientation === "vertical" ? event.clientX : event.clientY;

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    dragging.current = { start: pointerPos(event), base: value };
    setResizing(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragging.current;
    if (!drag) return;
    const delta = (pointerPos(event) - drag.start) * sign;
    onResize(clamp(drag.base + delta, min, max));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = null;
    setResizing(false);
    if ((event.target as HTMLElement).hasPointerCapture?.(event.pointerId)) {
      (event.target as HTMLElement).releasePointerCapture(event.pointerId);
    }
  };

  // Keyboard resize should feel as crisp as a drag: suppress the layout easing
  // while keys are held, then restore it so a later collapse still animates.
  const resizeTo = (next: number) => {
    setResizing(true);
    onResize(clamp(next, min, max));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Arrow toward larger client coords (Right/Down) = positive handle movement.
    const decreaseKey = orientation === "vertical" ? "ArrowLeft" : "ArrowUp";
    const increaseKey = orientation === "vertical" ? "ArrowRight" : "ArrowDown";
    const step = event.shiftKey ? PAGE_STEP : STEP;

    switch (event.key) {
      case decreaseKey:
        event.preventDefault();
        resizeTo(value - sign * step);
        break;
      case increaseKey:
        event.preventDefault();
        resizeTo(value + sign * step);
        break;
      case "PageUp":
        event.preventDefault();
        resizeTo(value + sign * PAGE_STEP);
        break;
      case "PageDown":
        event.preventDefault();
        resizeTo(value - sign * PAGE_STEP);
        break;
      case "Home":
        event.preventDefault();
        resizeTo(min);
        break;
      case "End":
        event.preventDefault();
        resizeTo(max);
        break;
      case "Enter":
        if (collapse) {
          event.preventDefault();
          collapse.onCollapse();
        }
        break;
      default:
        break;
    }
  };

  const stopResizing = () => setResizing(false);

  return (
    <div
      className={`workspace-splitter workspace-splitter--${orientation}${className ? ` ${className}` : ""}`}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: role=separator is the ARIA window-splitter contract; no native element expresses aria-valuenow for a resize handle. */}
      <div
        role="separator"
        tabIndex={0}
        className="workspace-splitter__grip"
        aria-label={label}
        aria-orientation={orientation}
        aria-valuenow={Math.round(value)}
        aria-valuemin={min}
        aria-valuemax={max}
        {...(controls ? { "aria-controls": controls } : {})}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onReset}
        onKeyDown={handleKeyDown}
        onKeyUp={stopResizing}
        onBlur={stopResizing}
      />
      {collapse ? (
        <button
          type="button"
          className="workspace-splitter__collapse"
          aria-label={collapse.label}
          onClick={collapse.onCollapse}
        >
          {collapse.icon}
        </button>
      ) : null}
    </div>
  );
}
