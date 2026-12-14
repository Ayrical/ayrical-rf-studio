import { describe, expect, it } from "vitest";
import { type MapLabelCandidate, MIN_LABEL_ZOOM, planMapLabels } from "./mapLabels";

const VIEWPORT = { width: 1000, height: 600 };

function candidate(overrides: Partial<MapLabelCandidate> & { id: string }): MapLabelCandidate {
  return { x: 100, y: 300, width: 120, height: 36, pinned: false, ...overrides };
}

describe("map label placement", () => {
  // A chip that starts 14px right of a marker at x=960 would print 94px off the
  // canvas. Flipping is the difference between a readable name and no name.
  it("flips the chip to the inside edge for markers in the right half", () => {
    const plan = planMapLabels(
      [candidate({ id: "left", x: 120 }), candidate({ id: "right", x: 960 })],
      VIEWPORT,
      12,
    );
    expect(plan.get("left")?.side).toBe("right");
    expect(plan.get("right")?.side).toBe("left");
    expect(plan.get("right")?.hidden).toBe(false);
  });

  // The chip hangs below the marker by default; near the bottom edge it must rise
  // instead of being clipped by the profile tray boundary.
  it("raises the chip when hanging it would run past the bottom edge", () => {
    const plan = planMapLabels(
      [candidate({ id: "middle", y: 300 }), candidate({ id: "bottom", y: 584 })],
      VIEWPORT,
      12,
    );
    expect(plan.get("middle")?.vertical).toBe("below");
    expect(plan.get("bottom")?.vertical).toBe("above");
  });

  // Flipping sides is always preferred to dropping a name: a chip whose default
  // side is taken should move rather than disappear.
  it("uses the opposite side when the preferred side is occupied", () => {
    const plan = planMapLabels(
      [
        // Chip occupies x 314..434.
        candidate({ id: "anchor", x: 300, y: 300 }),
        // Its right-hand box (334..454) overlaps the anchor's; its left-hand box
        // (186..306) is clear.
        candidate({ id: "neighbour", x: 320, y: 300 }),
      ],
      VIEWPORT,
      12,
    );
    expect(plan.get("anchor")?.side).toBe("right");
    expect(plan.get("neighbour")?.hidden).toBe(false);
    expect(plan.get("neighbour")?.side).toBe("left");
  });

  // Two sites a chip-width apart used to print one name across the other, which
  // reads as a single corrupt label rather than as two sites. With both sides
  // taken, the later chip is dropped instead.
  it("hides a chip once both sides of the marker are occupied", () => {
    const plan = planMapLabels(
      [
        candidate({ id: "first", x: 300, y: 300 }),
        candidate({ id: "second", x: 140, y: 300 }),
        candidate({ id: "third", x: 290, y: 300 }),
      ],
      VIEWPORT,
      12,
    );
    expect(plan.get("first")?.hidden).toBe(false);
    expect(plan.get("second")?.hidden).toBe(false);
    expect(plan.get("third")?.hidden).toBe(true);
  });

  // The site being worked on must never lose its name to a neighbour, whatever
  // order the markers happen to arrive in.
  it("always keeps the pinned site's chip and lets it win collisions", () => {
    const plan = planMapLabels(
      [
        candidate({ id: "a", x: 300, y: 300 }),
        candidate({ id: "b", x: 302, y: 301 }),
        candidate({ id: "selected", x: 304, y: 302, pinned: true }),
        candidate({ id: "c", x: 306, y: 303 }),
      ],
      VIEWPORT,
      12,
    );
    expect(plan.get("selected")?.hidden).toBe(false);
    expect(plan.get("selected")?.side).toBe("right");
    // Only one more chip fits (on the free side); the rest are dropped.
    expect([plan.get("a"), plan.get("b"), plan.get("c")].filter((p) => p?.hidden)).toHaveLength(2);
  });

  it("shows only pinned chips below the label zoom threshold", () => {
    const plan = planMapLabels(
      [candidate({ id: "quiet", x: 200 }), candidate({ id: "selected", x: 700, pinned: true })],
      VIEWPORT,
      MIN_LABEL_ZOOM - 0.1,
    );
    expect(plan.get("quiet")?.hidden).toBe(true);
    expect(plan.get("selected")?.hidden).toBe(false);
  });

  // MapLibre keeps DOM markers positioned outside the canvas; their chips must not
  // reserve space that would then hide a chip the engineer can actually see.
  it("hides chips for markers panned off the canvas without reserving their box", () => {
    const plan = planMapLabels(
      [candidate({ id: "offscreen", x: -400, y: 300 }), candidate({ id: "onscreen", x: 300 })],
      VIEWPORT,
      12,
    );
    expect(plan.get("offscreen")?.hidden).toBe(true);
    expect(plan.get("onscreen")?.hidden).toBe(false);
  });

  it("degrades safely before the map has been measured", () => {
    const plan = planMapLabels(
      [candidate({ id: "a" }), candidate({ id: "b", pinned: true })],
      { width: 0, height: 0 },
      12,
    );
    expect(plan.get("a")?.hidden).toBe(true);
    expect(plan.get("b")?.hidden).toBe(false);
  });
});
