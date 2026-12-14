import type { LifecycleState } from "@ayrical-rf/project-core";
import { lifecycleStateLabel } from "./enumLabels";

/*
 * RF-link lifecycle state machine (plan item 12). Mirrors the scenario guard in
 * packages/project-core/src/scenarios.ts (ALLOWED_TRANSITIONS + planUpdateScenario):
 * only legal transitions are offered, and promotions/retirement are guarded so a
 * consequential change ("live", "retired", …) is never an accidental dropdown flip.
 * Each transition is committed as its OWN labeled transaction, so History reads
 * "Promote RF link GLD-01 ↔ GLD-02 to approved".
 */

/** Active-stage ordering; `retired` sits outside the chain. */
const ACTIVE_ORDER: readonly LifecycleState[] = [
  "proposed",
  "quoted",
  "approved",
  "installed",
  "live",
];

/** Legal targets from each state. Backward steps exist for corrections. */
const LINK_ALLOWED_TRANSITIONS: Record<LifecycleState, readonly LifecycleState[]> = {
  proposed: ["quoted", "approved", "retired"],
  quoted: ["proposed", "approved", "retired"],
  approved: ["quoted", "installed", "retired"],
  installed: ["approved", "live", "retired"],
  live: ["installed", "retired"],
  retired: ["proposed"],
};

/** Reaching these states has real-world consequences, so the transition is guarded. */
const GUARDED_TARGETS: ReadonlySet<LifecycleState> = new Set([
  "approved",
  "installed",
  "live",
  "retired",
]);

const CONSEQUENCE: Record<LifecycleState, string> = {
  proposed: "Reopening returns this link to early planning.",
  quoted: "Quoting marks the link details ready for a vendor quote.",
  approved: "Approving commits these link details for procurement.",
  installed: "Marking installed asserts the hardware is deployed on site.",
  live: "Going live declares this link is carrying production traffic.",
  retired: "Retiring removes this link from active planning.",
};

export type TransitionVerb = "Promote" | "Demote" | "Retire" | "Reinstate";

export interface LinkTransition {
  to: LifecycleState;
  label: string;
  verb: TransitionVerb;
  /** Guarded transitions require an explicit confirm that names the consequence. */
  guarded: boolean;
  consequence: string;
}

function verbFor(from: LifecycleState, to: LifecycleState): TransitionVerb {
  if (to === "retired") return "Retire";
  if (from === "retired") return "Reinstate";
  const fromIndex = ACTIVE_ORDER.indexOf(from);
  const toIndex = ACTIVE_ORDER.indexOf(to);
  return toIndex > fromIndex ? "Promote" : "Demote";
}

/** Legal transitions from `from`, in the order they should be presented. */
export function allowedLinkTransitions(from: LifecycleState): LinkTransition[] {
  return LINK_ALLOWED_TRANSITIONS[from].map((to) => ({
    to,
    label: lifecycleStateLabel(to),
    verb: verbFor(from, to),
    guarded: GUARDED_TARGETS.has(to),
    consequence: CONSEQUENCE[to],
  }));
}

export function canTransitionLink(from: LifecycleState, to: LifecycleState): boolean {
  return LINK_ALLOWED_TRANSITIONS[from].includes(to);
}

/** Audit reason for the transaction, e.g. "Promote RF link North Ridge ↔ Mesa to approved". */
export function linkTransitionReason(
  transition: Pick<LinkTransition, "to" | "verb">,
  linkName: string,
): string {
  return transition.verb === "Retire"
    ? `Retire RF link ${linkName}`
    : `${transition.verb} RF link ${linkName} to ${lifecycleStateLabel(transition.to)}`;
}
