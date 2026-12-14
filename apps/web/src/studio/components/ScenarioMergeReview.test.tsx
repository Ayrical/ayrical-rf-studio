import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type ProjectLedger,
  planCloneScenario,
} from "@ayrical-rf/project-core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ScenarioMergeReview } from "./ScenarioMergeReview";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing test fixture value");
  return value;
}

const provenance = {
  method: "manual" as const,
  actorId: "reviewer",
  recordedAt: "2026-09-04T10:00:00.000Z",
};
function fixture(approved = true) {
  const state = createEmptyProject({
    projectId: "review",
    name: "Review",
    createdAt: provenance.recordedAt,
    actorId: provenance.actorId,
  });
  state.sites.push({
    id: "internal-original-site-id",
    scenarioId: "baseline",
    name: "Hill",
    location: { latitude: 40, longitude: -105 },
    tags: [],
    provenance,
  });
  const clone = planCloneScenario(
    state,
    { sourceScenarioId: "baseline", target: { id: "alternative", name: "Higher tower" } },
    provenance,
  );
  let ledger = commitTransaction(createProjectLedger(state), clone.commands, {
    transactionId: "clone",
    actorId: provenance.actorId,
    actorType: "human",
    occurredAt: provenance.recordedAt,
  });
  const alternative = required(currentState(ledger).scenarios.find((s) => s.id === "alternative"));
  const site = required(
    currentState(ledger).sites.find((s) => s.id === clone.idMap.sites["internal-original-site-id"]),
  );
  ledger = commitTransaction(
    ledger,
    [
      { type: "put-entity", entityType: "site", entity: { ...site, structureHeightM: 30 } },
      {
        type: "put-entity",
        entityType: "scenario",
        entity: { ...alternative, state: approved ? "approved" : "draft" },
      },
    ],
    {
      transactionId: "change",
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: provenance.recordedAt,
    },
  );
  return ledger;
}
function props(ledger: ProjectLedger) {
  return {
    ledger,
    sourceScenarioId: "alternative",
    targetScenarioId: "baseline",
    onApply: vi.fn(async () => ({ ok: true, message: "Applied changes. Use Undo in History." })),
    onChangeState: vi.fn(async () => ({ ok: true, message: "Ready for review" })),
  };
}
describe("human merge review", () => {
  it("requires a preview and explicit review, shows named fields, and submits the exact reviewed plan", async () => {
    const user = userEvent.setup();
    const input = props(fixture());
    render(<ScenarioMergeReview {...input} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review changes to apply" }));
    const apply = screen.getByRole("button", { name: "Apply to Baseline" });
    expect(apply).toBeDisabled();
    const summary = screen.getByText(/Change Site: Hill/);
    fireEvent.click(summary);
    const table = screen.getByRole("table", { hidden: true });
    expect(within(table).getByText("Structure height (m)")).toBeInTheDocument();
    expect(within(table).getByText("30")).toBeInTheDocument();
    expect(screen.queryByText("internal-original-site-id")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("checkbox", {
        name: "I reviewed these changes and want to update Baseline.",
      }),
    );
    await user.click(apply);
    expect(input.onApply).toHaveBeenCalledWith({
      sourceScenarioId: "alternative",
      targetScenarioId: "baseline",
      previewToken: expect.any(String),
    });
    expect(screen.getByRole("status")).toHaveTextContent("Undo");
    // A completed application must not look like a stale, still-pending proposal.
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply to Baseline" })).not.toBeInTheDocument();
  });
  it("disables applying a previously reviewed snapshot when the project changes", async () => {
    const user = userEvent.setup();
    const input = props(fixture());
    const { rerender } = render(<ScenarioMergeReview {...input} />);
    await user.click(screen.getByRole("button", { name: "Review changes to apply" }));
    await user.click(screen.getByRole("checkbox"));
    const site = required(currentState(input.ledger).sites[0]);
    const changed = commitTransaction(
      input.ledger,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...site, notes: "Changed since review" },
        },
      ],
      {
        transactionId: "concurrent",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: provenance.recordedAt,
      },
    );
    rerender(<ScenarioMergeReview {...input} ledger={changed} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Refresh the review");
    expect(screen.getByRole("button", { name: "Apply to Baseline" })).toBeDisabled();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Refresh change review" }));
    expect(screen.getByRole("alert")).toHaveTextContent("destination changed");
    expect(input.onApply).not.toHaveBeenCalled();
  });
  it("offers review progression without treating a draft as approved", async () => {
    const user = userEvent.setup();
    const input = props(fixture(false));
    render(<ScenarioMergeReview {...input} />);
    await user.click(screen.getByRole("button", { name: "Review changes to apply" }));
    expect(screen.getByRole("checkbox")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Ready for review" }));
    expect(input.onChangeState).toHaveBeenCalledWith("alternative", "in-review");
    expect(input.onApply).not.toHaveBeenCalled();
  });
});
