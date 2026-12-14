import {
  compareScenarioRecords,
  currentSnapshot,
  currentState,
  planCloneScenario,
  projectScenario,
} from "@ayrical-rf/project-core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createProjectView } from "../domain/projectView";
import { buildScenarioComparison } from "../domain/scenarioCompare";
import { commitTopologyCommands } from "../domain/topologyEditor";
import { asAsync } from "../test/asyncCallbacks";
import { createDemoLedger } from "../test/demoProject";
import { ScenarioCompare } from "./ScenarioCompare";

// Exercise real deterministic bounding with a small limit: unchanged sites sort
// before the changed link, so the displayed prefix contains none of its evidence.
vi.mock("@ayrical-rf/project-core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@ayrical-rf/project-core")>();
  return {
    ...original,
    compareScenarioRecords: vi.fn((state, left, right, options) =>
      original.compareScenarioRecords(state, left, right, options ?? { maxRecords: 1 }),
    ),
  };
});

function fixture() {
  const provenance = {
    method: "manual" as const,
    actorId: "reviewer",
    recordedAt: "2026-09-07T12:00:00.000Z",
  };
  const base = createDemoLedger();
  const clone = planCloneScenario(
    currentState(base),
    { sourceScenarioId: "baseline", target: { id: "alternative", name: "Higher antenna" } },
    provenance,
  );
  let ledger = commitTopologyCommands(
    base,
    clone.commands,
    currentSnapshot(base).revision,
    "Create alternative",
    provenance.recordedAt,
  ).ledger;
  const link = projectScenario(currentState(ledger), "alternative").state.rfLinks[0];
  if (!link) throw new Error("Missing cloned link");
  ledger = commitTopologyCommands(
    ledger,
    [
      {
        type: "put-entity",
        entityType: "rfLink",
        entity: { ...link, endpointA: { ...link.endpointA, antennaHeightM: 47 } },
      },
    ],
    currentSnapshot(ledger).revision,
    "Raise antenna",
    provenance.recordedAt,
  ).ledger;
  return ledger;
}

describe("incomplete scenario comparison", () => {
  it.each([
    false,
    true,
  ])("warns about omitted changed links and qualifies empty evidence (merge available: %s)", async (mergeAvailable) => {
    const ledger = fixture();
    const full = compareScenarioRecords(currentState(ledger), "baseline", "alternative", {
      maxRecords: 100,
    });
    expect(full.truncated).toBe(false);
    expect(full.records.flatMap((record) => record.fields)).toContainEqual({
      path: "endpointA.antennaHeightM",
      before: expect.any(Number),
      after: 47,
    });
    const partial = buildScenarioComparison(ledger, "baseline", "alternative");
    expect(partial.truncated).toBe(true);
    expect(partial.linkRows).toEqual([]);
    expect(partial.fieldChanges).toEqual([]);

    const onMerge = vi.fn(async () => ({ ok: true, message: "Applied" }));
    const onChangeState = vi.fn(async () => ({ ok: true, message: "Updated" }));
    const user = userEvent.setup();
    render(
      <ScenarioCompare
        scenarios={createProjectView(ledger).scenarios}
        activeScenarioId="baseline"
        revision={currentSnapshot(ledger).revision}
        ledger={ledger}
        open={true}
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn(async () => ({ ok: true, message: "Created" }))}
        onClone={asAsync(vi.fn(() => ({ ok: true, message: "Cloned" })))}
        onArchive={vi.fn(async () => ({ ok: true, message: "Archived" }))}
        onChangeState={onChangeState}
        {...(mergeAvailable ? { onMerge } : {})}
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));
    const warning = screen.getByRole("alert");
    expect(warning).toHaveTextContent("Incomplete comparison");
    expect(warning).toHaveTextContent("Changed records, including wireless links, may be omitted");
    expect(warning).toHaveTextContent("an empty list does not mean the scenarios are identical");
    expect(
      screen.getByText("No RF links in the records shown. Other links may be omitted."),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "Stored field changes" })).getByText(
        "No stored field changes in the records shown. Changes may exist in omitted records.",
      ),
    ).toBeVisible();
    expect(screen.queryByText("Neither scenario has RF links to compare.")).not.toBeInTheDocument();
    if (mergeAvailable) {
      expect(warning).toHaveTextContent("Use Review changes to apply below");
      expect(screen.getByRole("button", { name: "Review changes to apply" })).toBeVisible();
    } else {
      expect(warning).toHaveTextContent("Inspect the scenarios and their change history");
      expect(warning).not.toHaveTextContent("Review changes to apply");
    }
    expect(onMerge).not.toHaveBeenCalled();
    expect(onChangeState).not.toHaveBeenCalled();
  });
});
