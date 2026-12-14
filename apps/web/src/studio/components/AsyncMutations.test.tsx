import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type NamedRevision,
  type ProjectLedger,
  planCloneScenario,
  type RestoreScenarioFromRevisionPlan,
} from "@ayrical-rf/project-core";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RestoreScenarioResponse } from "../domain/projectStore";
import { EntityEditor } from "./EntityEditor";
import { HistoryDrawer } from "./HistoryDrawer";
import { ImportPanel } from "./ImportPanel";
import { NewSiteSheet } from "./NewSiteSheet";
import { RestoreRevisionDialog } from "./RestoreRevisionDialog";
import { type ScenarioActionResponse, ScenarioCompare } from "./ScenarioCompare";
import { ScenarioMergeReview } from "./ScenarioMergeReview";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing test element");
  return value;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const provenance = {
  method: "manual" as const,
  actorId: "reviewer",
  recordedAt: "2026-09-04T10:00:00.000Z",
};
function fixture(approved = true): ProjectLedger {
  const state = createEmptyProject({
    projectId: "review",
    name: "Review",
    createdAt: provenance.recordedAt,
    actorId: provenance.actorId,
  });
  state.sites.push({
    id: "original",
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
  const alternative = currentState(ledger).scenarios.find((s) => s.id === "alternative");
  const site = currentState(ledger).sites.find((s) => s.id === clone.idMap.sites.original);
  if (!alternative || !site) throw new Error("Missing fixture");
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
      reason: "Raise the alternative tower",
    },
  );
  return ledger;
}
const saved = { ok: true, message: "Saved after server acknowledgement" };
beforeEach(() => localStorage.clear());

describe("remote mutation acknowledgement", () => {
  it("keeps a new site open and blocks repeated submits until the server accepts it", async () => {
    const pending = deferred<typeof saved>();
    const onApply = vi.fn(() => pending.promise);
    const onClose = vi.fn();
    const onSaved = vi.fn();
    render(
      <NewSiteSheet
        open
        coordinates={{ latitude: 40, longitude: -105 }}
        scenarioId="baseline"
        sites={[]}
        revision={2}
        onApply={onApply}
        onClose={onClose}
        onSaved={onSaved}
        onOpenFullEditor={vi.fn()}
      />,
    );
    await userEvent.type(screen.getByLabelText("Site name"), "New tower");
    const button = screen.getByRole("button", { name: "Create site" });
    await userEvent.dblClick(button);
    expect(onApply).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    await act(async () => pending.resolve(saved));
    expect(onSaved).toHaveBeenCalledWith(saved.message);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("preserves edited topology and displays a rejected write without closing", async () => {
    const pending = deferred<typeof saved>();
    const onApply = vi.fn(() => pending.promise);
    const onClose = vi.fn();
    render(
      <EntityEditor
        open
        intent={{ mode: "edit", entityType: "site", entityId: "original" }}
        projectState={currentState(fixture())}
        activeScenarioId="baseline"
        revision={2}
        onApply={onApply}
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    );
    const name = screen.getByLabelText("Site name");
    await userEvent.clear(name);
    await userEvent.type(name, "Surveyed hill");
    await userEvent.click(screen.getByRole("button", { name: "Save site" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(name).toBeDisabled();
    await act(async () => pending.reject(new Error("Connection lost")));
    expect(screen.getByRole("alert")).toHaveTextContent("Connection lost");
    expect(name).toHaveValue("Surveyed hill");
    expect(name).not.toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("preserves a named revision draft on failure and clears it only after a successful retry", async () => {
    const pending = deferred<{
      ok: true;
      message: string;
      transactionId: string;
      revisionId: string;
    }>();
    const onNameRevision = vi.fn(() => pending.promise);
    const onNotice = vi.fn();
    render(
      <HistoryDrawer
        open
        ledger={fixture()}
        revision={2}
        onRevert={vi.fn()}
        onNameRevision={onNameRevision}
        onPlanRestore={vi.fn()}
        onRestoreRevision={vi.fn()}
        onClose={vi.fn()}
        onNotice={onNotice}
      />,
    );
    const input = screen.getByLabelText("Revision name");
    await userEvent.type(input, "Survey accepted");
    await userEvent.dblClick(screen.getByRole("button", { name: "Name current" }));
    expect(onNameRevision).toHaveBeenCalledOnce();
    expect(input).toHaveValue("Survey accepted");
    expect(onNotice).not.toHaveBeenCalled();
    await act(async () => pending.reject(new Error("Save unavailable")));
    expect(input).toHaveValue("Survey accepted");
    expect(screen.getByRole("alert")).toHaveTextContent("Save unavailable");
    onNameRevision.mockResolvedValue({
      ok: true,
      message: "Revision named",
      transactionId: "named",
      revisionId: "marker",
    });
    await userEvent.click(screen.getByRole("button", { name: "Name current" }));
    expect(input).toHaveValue("");
    expect(onNotice).toHaveBeenCalledWith("Revision named");
  });

  it("keeps revert confirmation on failure and emits no premature success notice", async () => {
    const pending = deferred<{ ok: false; kind: "error"; message: string }>();
    const onRevert = vi.fn(() => pending.promise);
    const onNotice = vi.fn();
    render(
      <HistoryDrawer
        open
        ledger={fixture()}
        revision={2}
        onRevert={onRevert}
        onNameRevision={vi.fn()}
        onPlanRestore={vi.fn()}
        onRestoreRevision={vi.fn()}
        onClose={vi.fn()}
        onNotice={onNotice}
      />,
    );
    await userEvent.click(required(screen.getAllByRole("button", { name: "Revert…" })[0]));
    const confirm = screen.getByRole("button", { name: "Revert this change" });
    await userEvent.dblClick(confirm);
    expect(onRevert).toHaveBeenCalledOnce();
    expect(confirm).toBeDisabled();
    await act(async () =>
      pending.resolve({ ok: false, kind: "error", message: "Server rejected undo" }),
    );
    expect(confirm).not.toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Server rejected undo");
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("keeps restore name and plan on failure and waits before notifying the caller", async () => {
    const marker: NamedRevision = {
      id: "marker",
      name: "Survey",
      projectRevision: 1,
      stateChecksum: "state",
      historyChecksum: "history",
      scenarioId: "baseline",
      actorId: "reviewer",
      actorType: "human",
      createdAt: provenance.recordedAt,
    };
    const pending = deferred<RestoreScenarioResponse>();
    const onRestore = vi.fn(() => pending.promise);
    const onRestored = vi.fn();
    render(
      <RestoreRevisionDialog
        open
        marker={marker}
        sourceOptions={[{ id: "baseline", name: "Baseline", state: "draft", presentAtHead: true }]}
        existingScenarioNames={["Baseline"]}
        onPlan={() => ({
          ok: true,
          plan: {
            commands: [{}, {}],
            omittedEvidence: [],
          } as unknown as RestoreScenarioFromRevisionPlan,
        })}
        onRestore={onRestore}
        onDismiss={vi.fn()}
        onRestored={onRestored}
      />,
    );
    const input = screen.getByLabelText("Restored scenario name");
    await userEvent.clear(input);
    await userEvent.type(input, "Recovered survey");
    const button = screen.getByRole("button", { name: "Restore as new draft scenario" });
    await userEvent.dblClick(button);
    expect(onRestore).toHaveBeenCalledOnce();
    expect(onRestored).not.toHaveBeenCalled();
    await act(async () => pending.reject(new Error("Restore failed")));
    expect(input).toHaveValue("Recovered survey");
    expect(screen.getByRole("alert")).toHaveTextContent("Restore failed");
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("retains an import preview and reason when remote apply fails", async () => {
    const pending = deferred<typeof saved>();
    const onApply = vi.fn(() => pending.promise);
    render(
      <ImportPanel
        open
        revision={2}
        projectState={currentState(fixture())}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={onApply}
      />,
    );
    const bytes = new TextEncoder().encode("id,name,lat,lon\na,New site,40,-105\n");
    const file = new File([bytes], "sites.csv", { type: "text/csv" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
    await userEvent.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/),
      file,
    );
    await userEvent.click(screen.getByRole("button", { name: "Preview mapped records" }));
    const reason = screen.getByLabelText("Reason (saved to History)");
    const originalReason = (reason as HTMLInputElement).value;
    const apply = screen.getByRole("button", { name: "Apply sites" });
    await userEvent.dblClick(apply);
    expect(onApply).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(reason).toBeDisabled();
    await act(async () => pending.reject(new Error("Import offline")));
    expect(reason).toHaveValue(originalReason);
    expect(apply).not.toBeDisabled();
    expect(screen.getByText("Import offline")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });
});

function scenarioProps() {
  const ledger = fixture();
  return {
    ledger,
    scenarios: currentState(ledger).scenarios.map((s) => ({
      ...s,
      siteCount: 1,
      deviceCount: 0,
      linkCount: 0,
      calculationCount: 0,
    })),
    activeScenarioId: "baseline",
    revision: 2,
    open: true,
    onClose: vi.fn(),
    onSelect: vi.fn(),
    onCreate: vi.fn(async () => saved),
    onClone: vi.fn(async () => saved),
    onChangeState: vi.fn(async () => saved),
    onArchive: vi.fn(async () => saved),
    onRename: vi.fn(async () => saved),
  };
}
describe("scenario acknowledgement", () => {
  it("retains a new scenario name on failure and selects only an accepted scenario", async () => {
    const input = scenarioProps();
    const pending = deferred<ScenarioActionResponse>();
    const onCreate = vi.fn(() => pending.promise);
    render(<ScenarioCompare {...input} onCreate={onCreate} />);
    const name = screen.getByLabelText("New empty scenario");
    await userEvent.type(name, "Alternative plan");
    await userEvent.dblClick(screen.getByRole("button", { name: "Create scenario" }));
    expect(onCreate).toHaveBeenCalledOnce();
    expect(input.onSelect).not.toHaveBeenCalled();
    expect(name).toHaveValue("Alternative plan");
    await act(async () => pending.resolve({ ok: false, message: "Scenario refused" }));
    expect(name).toHaveValue("Alternative plan");
    expect(screen.getByRole("status")).toHaveTextContent("Scenario refused");
    onCreate.mockResolvedValue({ ...saved, scenarioId: "accepted" });
    await userEvent.click(screen.getByRole("button", { name: "Create scenario" }));
    expect(name).toHaveValue("");
    expect(input.onSelect).toHaveBeenCalledWith("accepted");
  });

  it("awaits inline clone and rename handlers and preserves a failed rename", async () => {
    const input = scenarioProps();
    const clone = deferred<ScenarioActionResponse>();
    const rename = deferred<ScenarioActionResponse>();
    const onClone = vi.fn(() => clone.promise);
    const onRename = vi.fn(() => rename.promise);
    render(<ScenarioCompare {...input} onClone={onClone} onRename={onRename} />);
    await userEvent.dblClick(
      required(screen.getAllByRole("button", { name: "Try an alternative" })[0]),
    );
    expect(onClone).toHaveBeenCalledOnce();
    expect(input.onSelect).not.toHaveBeenCalled();
    await act(async () => clone.resolve({ ...saved, scenarioId: "clone" }));
    expect(input.onSelect).toHaveBeenCalledWith("clone");
    await userEvent.click(screen.getByRole("button", { name: "Rename Baseline" }));
    const name = screen.getByRole("textbox", { name: "Rename Baseline" });
    await userEvent.clear(name);
    await userEvent.type(name, "Survey base");
    await userEvent.dblClick(screen.getByRole("button", { name: "Save" }));
    expect(onRename).toHaveBeenCalledOnce();
    await act(async () => rename.reject(new Error("Rename offline")));
    expect(name).toHaveValue("Survey base");
    expect(screen.getByRole("status")).toHaveTextContent("Rename offline");
  });

  it("keeps governance confirmation and note when acknowledgement fails", async () => {
    const input = scenarioProps();
    const pending = deferred<ScenarioActionResponse>();
    const onChangeState = vi.fn(() => pending.promise);
    render(<ScenarioCompare {...input} onChangeState={onChangeState} />);
    await userEvent.click(
      required(screen.getAllByRole("button", { name: "Move to In review" })[0]),
    );
    const note = screen.getByLabelText("Optional note (recorded on the transaction)");
    await userEvent.type(note, "Review requested");
    await userEvent.click(
      required(screen.getAllByRole("button", { name: "Move to In review" }).at(-1)),
    );
    expect(onChangeState).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ ok: false, message: "Transition failed" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(note).toHaveValue("Review requested");
  });

  it.each([
    true,
    false,
  ])("awaits merge-review writes and preserves the reviewed plan on rejection (approved=%s)", async (approved) => {
    const pending = deferred<ScenarioActionResponse>();
    const mutate = vi.fn(() => pending.promise);
    render(
      <ScenarioMergeReview
        ledger={fixture(approved)}
        sourceScenarioId="alternative"
        targetScenarioId="baseline"
        onApply={mutate}
        onChangeState={mutate}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Review changes to apply" }));
    if (approved) await userEvent.click(screen.getByRole("checkbox"));
    const button = screen.getByRole("button", {
      name: approved ? "Apply to Baseline" : "Ready for review",
    });
    await userEvent.dblClick(button);
    expect(mutate).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
    await act(async () => pending.resolve({ ok: false, message: "Merge write failed" }));
    expect(screen.getByRole("status")).toHaveTextContent("Merge write failed");
    expect(screen.getByRole("button", { name: "Refresh change review" })).toBeVisible();
    if (approved) expect(screen.getByRole("checkbox")).toBeChecked();
  });
});

describe("read-only cloud review", () => {
  it("keeps history inspectable while disabling revision naming and revert", async () => {
    const onRevert = vi.fn();
    render(
      <HistoryDrawer
        canEdit={false}
        open
        ledger={fixture()}
        revision={2}
        onRevert={onRevert}
        onNameRevision={vi.fn()}
        onPlanRestore={vi.fn()}
        onRestoreRevision={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Revision name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Name current" })).toBeDisabled();
    for (const button of screen.queryAllByRole("button", { name: /Revert/ })) {
      expect(button).toBeDisabled();
      await userEvent.click(button);
    }
    expect(onRevert).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "All" })).toBeEnabled();
  });

  it("allows scenario comparison and selection without exposing mutations", async () => {
    const input = scenarioProps();
    render(<ScenarioCompare {...input} canEdit={false} />);
    expect(screen.getByRole("button", { name: "Create scenario" })).toBeDisabled();
    for (const button of screen.getAllByRole("button", { name: "Try an alternative" })) {
      expect(button).toBeDisabled();
      await userEvent.click(button);
    }
    expect(input.onClone).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /Compare/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Viewing" })).toBeEnabled();
  });
});

it.each([
  true,
  false,
])("allows read-only merge inspection but blocks governance and apply (approved=%s)", async (approved) => {
  const mutate = vi.fn();
  render(
    <ScenarioMergeReview
      canEdit={false}
      ledger={fixture(approved)}
      sourceScenarioId="alternative"
      targetScenarioId="baseline"
      onApply={mutate}
      onChangeState={mutate}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Review changes to apply" }));
  const button = screen.getByRole("button", {
    name: approved ? "Apply to Baseline" : "Ready for review",
  });
  expect(button).toBeDisabled();
  await userEvent.click(button);
  expect(mutate).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Refresh change review" })).toBeEnabled();
});
