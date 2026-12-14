import {
  cloneJson,
  commitTransaction,
  currentState,
  planCloneScenario,
  revertTransaction,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { addPmp, pmpLedger, pmpNow, pmpOptions } from "../test/pmpFixtures";
import { buildPmpReview } from "./pmpReview";

describe("PMP human review selection", () => {
  it("handles old projects without the optional collection and isolates the active scenario", () => {
    const old = pmpLedger();
    delete old.snapshots[0]!.state.pmpEvaluations;
    expect(buildPmpReview(old, "baseline").sectors).toEqual([]);
    const ledger = addPmp();
    expect(buildPmpReview(ledger, "other").sectors).toEqual([]);
    const view = buildPmpReview(ledger, "baseline");
    expect(view.scenarioName).toBe("Valley plan");
    expect(view.sectors[0]!.name).toBe("Hill tower");
    expect(view.sectors[0]!.subscribers.map((s) => s.name)).toEqual(["Farm", "School"]);
  });
  it("uses creation ledger order despite misleading timestamps and later status updates", () => {
    const first = addPmp(undefined, "old", 1000, "2030-01-01T00:00:00.000Z");
    const second = addPmp(first, "new", 40, "2020-01-01T00:00:00.000Z");
    const older = currentState(second).pmpEvaluations!.find((r) => r.id === "old")!;
    const marked = commitTransaction(
      second,
      [{ type: "put-entity", entityType: "pmpEvaluation", entity: { ...older, status: "stale" } }],
      pmpOptions("mark-old", 2),
    );
    expect(buildPmpReview(marked, "baseline").sectors[0]!.record.id).toBe("new");
    expect(buildPmpReview(marked, "baseline").sectors[0]!.current).toBe(true);
    const undone = revertTransaction(second, "new", pmpOptions("undo-new", 2));
    expect(buildPmpReview(undone, "baseline").sectors[0]!.record.id).toBe("old");
  });
  it("does not fall back to older current evidence when the newest record is stale", () => {
    const ledger = addPmp(addPmp(undefined, "old"), "new", 40);
    const newest = currentState(ledger).pmpEvaluations!.find((r) => r.id === "new")!;
    const stale = commitTransaction(
      ledger,
      [{ type: "put-entity", entityType: "pmpEvaluation", entity: { ...newest, status: "stale" } }],
      pmpOptions("mark", 2),
    );
    expect(buildPmpReview(stale, "baseline").sectors.map((s) => [s.record.id, s.current])).toEqual([
      ["new", false],
    ]);
  });
  it("checks effective freshness even when a stale flag was not materialized", () => {
    const ledger = cloneJson(addPmp());
    ledger.snapshots.at(-1)!.state.sites[0]!.location.latitude += 0.1;
    expect(buildPmpReview(ledger, "baseline").sectors[0]!.current).toBe(false);
  });
  it("reviews a clone using remapped identities while retaining the source independently", () => {
    const ledger = addPmp();
    const plan = planCloneScenario(
      currentState(ledger),
      { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
      { method: "manual", actorId: "reviewer", recordedAt: pmpNow },
    );
    const cloned = commitTransaction(ledger, plan.commands, pmpOptions("clone", 1));
    const view = buildPmpReview(cloned, "alternative");
    expect(view.scenarioName).toBe("Alternative");
    expect(view.sectors).toHaveLength(1);
    expect(view.sectors[0]!.current).toBe(true);
    expect(view.sectors[0]!.record.scenarioId).toBe("alternative");
    expect(buildPmpReview(cloned, "baseline").sectors[0]!.record.id).toBe("evaluation-private-id");
  });
});
