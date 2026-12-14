import type { ProjectState } from "./domain.js";

export const BASELINE_SCENARIO_ID = "baseline";
export const IMPLICIT_BASELINE_WRITE_WARNING =
  "Wrote to baseline (main). Create a scenario for changes you want reviewed separately.";

export type ImplicitScenarioWriteDecision =
  | {
      kind: "baseline";
      scenarioId: typeof BASELINE_SCENARIO_ID;
      warning: typeof IMPLICIT_BASELINE_WRITE_WARNING;
    }
  | { kind: "scenario-required" };

/**
 * The one deliberate implicit-write carve-out: a fresh project whose only scenario is baseline.
 * Callers must refuse every other implicit scenario write instead of guessing a target.
 */
export function implicitScenarioWriteDecision(state: ProjectState): ImplicitScenarioWriteDecision {
  if (state.scenarios.length !== 1 || state.scenarios[0]?.id !== BASELINE_SCENARIO_ID) {
    return { kind: "scenario-required" };
  }
  return {
    kind: "baseline",
    scenarioId: BASELINE_SCENARIO_ID,
    warning: IMPLICIT_BASELINE_WRITE_WARNING,
  };
}
