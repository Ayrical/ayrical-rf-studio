import type { LifecycleState } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { allowedLinkTransitions, canTransitionLink, linkTransitionReason } from "./linkLifecycle";

describe("RF-link lifecycle guard", () => {
  it("offers only legal transitions from each state", () => {
    // Mirrors the scenario ALLOWED_TRANSITIONS guard: an illegal jump (e.g. proposed
    // straight to live, or reviving a live link to quoted) is never presented.
    expect(allowedLinkTransitions("proposed").map((t) => t.to)).toEqual([
      "quoted",
      "approved",
      "retired",
    ]);
    expect(canTransitionLink("proposed", "live")).toBe(false);
    expect(canTransitionLink("installed", "live")).toBe(true);
  });

  it("guards every promotion into approved, installed, live, and retirement", () => {
    // The core of item 12: reaching a consequential state is never an unguarded flip.
    for (const state of ["proposed", "quoted", "approved", "installed"] as LifecycleState[]) {
      for (const transition of allowedLinkTransitions(state)) {
        const shouldGuard = ["approved", "installed", "live", "retired"].includes(transition.to);
        expect(transition.guarded).toBe(shouldGuard);
        if (transition.guarded) expect(transition.consequence.length).toBeGreaterThan(0);
      }
    }
  });

  it("does not guard early-planning demotions", () => {
    const demotion = allowedLinkTransitions("approved").find((t) => t.to === "quoted");
    expect(demotion?.guarded).toBe(false);
    expect(demotion?.verb).toBe("Demote");
  });

  it("labels each transition as its own auditable transaction reason", () => {
    // History must read the specific, attributable action — not a generic "edit".
    const promote = allowedLinkTransitions("installed").find((t) => t.to === "live");
    const retire = allowedLinkTransitions("live").find((t) => t.to === "retired");
    if (!promote || !retire) throw new Error("expected live and retire transitions to exist");
    expect(linkTransitionReason(promote, "GLD-01 ↔ GLD-02")).toBe(
      "Promote RF link GLD-01 ↔ GLD-02 to Live",
    );
    expect(linkTransitionReason(retire, "GLD-01 ↔ GLD-02")).toBe("Retire RF link GLD-01 ↔ GLD-02");
  });
});
