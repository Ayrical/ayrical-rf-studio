import type {
  NamedRevision,
  OmittedScenarioEvidence,
  RestoreScenarioFromRevisionPlan,
} from "@ayrical-rf/project-core";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { RestoreScenarioResponse } from "../domain/projectStore";
import type { RestorePlanOutcome, RestoreSourceOption } from "../domain/revisionRestore";
import { asAsync } from "../test/asyncCallbacks";
import { RestoreRevisionDialog } from "./RestoreRevisionDialog";

const MARKER: NamedRevision = {
  id: "revision:survey",
  name: "Survey accepted",
  projectRevision: 4,
  stateChecksum: "fnv1a64:state",
  historyChecksum: "fnv1a64:history",
  scenarioId: "baseline",
  actorId: "user:local",
  actorType: "human",
  createdAt: "2026-07-18T12:00:00.000Z",
};

const OMITTED: OmittedScenarioEvidence[] = [
  {
    entityType: "rfDesign",
    entityId: "rf-design:desktop:1",
    reason:
      "Exact RF design evidence is retained in the source scenario and must be reviewed or recreated for rebound topology IDs.",
  },
  {
    entityType: "rfCalculation",
    entityId: "rf-calculation:fspl:1",
    reason:
      "Calculation inputs and checksums identify source design/link IDs; recalculate in the cloned scenario.",
  },
];

const SOURCES: RestoreSourceOption[] = [
  { id: "baseline", name: "Baseline", state: "draft", presentAtHead: true },
  { id: "scenario:alt", name: "Alternative", state: "archived", presentAtHead: false },
];

function planOutcome(omittedEvidence: OmittedScenarioEvidence[] = OMITTED): RestorePlanOutcome {
  return {
    ok: true,
    plan: {
      // Only the command count and the omissions are read by the dialog.
      commands: [{}, {}, {}],
      idMap: {},
      omittedEvidence,
      namedRevision: MARKER,
      sourceScenarioId: "baseline",
    } as unknown as RestoreScenarioFromRevisionPlan,
  };
}

const SUCCESS: Extract<RestoreScenarioResponse, { ok: true }> = {
  ok: true,
  message: "Restored “Survey accepted” as the new draft scenario Baseline restored.",
  transactionId: "transaction:restore",
  scenarioId: "scenario:restored",
  omittedEvidence: OMITTED,
};

interface HarnessOptions {
  marker?: NamedRevision;
  existingScenarioNames?: string[];
  onPlan?: (request: { revisionId: string; sourceScenarioId?: string; name: string }) => unknown;
  onRestore?: () => RestoreScenarioResponse;
}

function Harness({ marker = MARKER, existingScenarioNames, onPlan, onRestore }: HarnessOptions) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Restore as new scenario…
      </button>
      {open ? (
        <RestoreRevisionDialog
          open
          marker={marker}
          sourceOptions={SOURCES}
          existingScenarioNames={existingScenarioNames ?? ["Baseline"]}
          onPlan={(onPlan ?? (() => planOutcome())) as never}
          onRestore={asAsync(onRestore ?? (() => SUCCESS))}
          onDismiss={() => setOpen(false)}
          onRestored={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

async function open(options: HarnessOptions = {}) {
  const user = userEvent.setup();
  render(<Harness {...options} />);
  const trigger = screen.getByRole("button", { name: "Restore as new scenario…" });
  trigger.focus();
  await user.click(trigger);
  return { user, trigger };
}

describe("RestoreRevisionDialog", () => {
  it("identifies omitted documents as attachments before confirming a restore", async () => {
    await open({
      onPlan: () =>
        planOutcome([
          {
            entityType: "attachment",
            entityId: "attachment:inspection",
            reason: "Review and attach this document explicitly to the restored target.",
          },
        ]),
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("1 attachment stay in the source scenario");
    expect(dialog).toHaveTextContent("Attachment");
    expect(dialog).toHaveTextContent("attachment:inspection");
    expect(dialog).not.toHaveTextContent("1 RF calculation record");
  });

  it("lists the RF evidence that will not be restored before offering the confirm", async () => {
    // The domain returns the omissions on the plan precisely so they can be shown *before* the
    // write. Learning after the fact that the restored scenario has no calculation evidence would
    // invite an engineer to trust numbers that were never carried over.
    await open();

    const dialog = screen.getByRole("dialog", { name: "Restore from “Survey accepted”" });
    expect(dialog).toHaveTextContent("Evidence that is not restored");
    expect(dialog).toHaveTextContent("rf-design:desktop:1");
    expect(dialog).toHaveTextContent("rf-calculation:fspl:1");
    expect(dialog).toHaveTextContent(
      "Recalculate RF in the restored scenario before relying on it",
    );
    // And it says plainly that nothing existing is touched.
    expect(dialog).toHaveTextContent(
      "No existing scenario is reset and no later work is discarded",
    );
    expect(screen.getByRole("button", { name: "Restore as new draft scenario" })).toBeEnabled();
  });

  it("states that a restore of an archived source arrives as an editable draft", async () => {
    // Archived scenarios are read-only. A restore neither reopens the archived scenario nor
    // produces another read-only copy, and the operator has to know which of those it is.
    const projectWide: NamedRevision = { ...MARKER };
    delete (projectWide as { scenarioId?: string }).scenarioId;
    const { user } = await open({ marker: projectWide });

    await user.selectOptions(
      screen.getByRole("combobox", { name: /Historical scenario to restore/ }),
      "scenario:alt",
    );

    expect(screen.getByRole("dialog")).toHaveTextContent(
      "The restored copy is created as an editable draft",
    );
    // A source that is gone from the project is still restorable, and says why that is safe.
    expect(screen.getByRole("dialog")).toHaveTextContent("no longer in the project");
  });

  it("requires an explicit source scenario when the marker covers the whole project", async () => {
    // A project-wide marker names no scenario, so choosing one silently would restore records the
    // operator never selected.
    const projectWide: NamedRevision = { ...MARKER };
    delete (projectWide as { scenarioId?: string }).scenarioId;
    await open({ marker: projectWide });

    expect(
      screen.getByRole("combobox", { name: /Historical scenario to restore/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "the scenario to restore has to be chosen",
    );
  });

  it("prefills a unique name and refuses a duplicate one next to the field", async () => {
    // The domain rejects a duplicate name anyway; catching it here keeps the problem, the field
    // and the caret in the same place instead of failing at commit time.
    const { user } = await open({ existingScenarioNames: ["Baseline", "Baseline restored"] });

    const field = screen.getByRole("textbox", { name: "Restored scenario name" });
    // "Baseline restored" is taken, so the proposal steps to the next unused name.
    expect(field).toHaveValue("Baseline restored 2");

    await user.clear(field);
    await user.type(field, "baseline");

    expect(field).toHaveAttribute("aria-invalid", "true");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("already exists");
    expect(field).toHaveAccessibleDescription(/already exists/);
    expect(screen.getByRole("button", { name: "Restore as new draft scenario" })).toBeDisabled();
  });

  it("never offers a blind confirm when the restore cannot be planned", async () => {
    // A restore that the domain would refuse must say so before the button, not after it.
    await open({
      onPlan: () => ({
        ok: false,
        kind: "stale-revision",
        message: "This project moved to revision 9 while the restore was being prepared.",
      }),
    });

    expect(screen.getByRole("alert")).toHaveTextContent("moved to revision 9");
    expect(screen.getByRole("button", { name: "Restore as new draft scenario" })).toBeDisabled();
  });

  it("commits through the domain path and reports a refusal instead of closing silently", async () => {
    const onRestore = vi.fn(
      () =>
        ({
          ok: false,
          kind: "name-in-use",
          message: "A scenario named “X” already exists.",
        }) as const,
    );
    const { user } = await open({ onRestore });

    await user.click(screen.getByRole("button", { name: "Restore as new draft scenario" }));

    expect(onRestore).toHaveBeenCalledWith({
      revisionId: "revision:survey",
      sourceScenarioId: "baseline",
      name: "Baseline restored",
    });
    // Still open, with the refusal announced — a failed restore is never a silent no-op.
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("already exists");
  });

  // The restore trigger lives inside the history drawer's marker preview; losing focus on close
  // would strand a keyboard or screen-reader user at the top of the document.
  it("returns focus to the invoking control on Escape", async () => {
    const { user, trigger } = await open();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the invoking control on an explicit cancel", async () => {
    const { user, trigger } = await open();

    await user.click(screen.getByRole("button", { name: "Keep the project as it is" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("puts the first focus stop on the dialog itself, then the name it will use", async () => {
    // The container carries the task's name and description; landing straight on the field would
    // announce the control and nothing about what is being restored.
    const stops: string[] = [];
    const record = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      stops.push(target.getAttribute("role") ?? target.tagName.toLowerCase());
    };
    document.addEventListener("focusin", record);
    await open();
    document.removeEventListener("focusin", record);

    expect(stops.slice(-2)).toEqual(["dialog", "input"]);
    expect(screen.getByRole("textbox", { name: "Restored scenario name" })).toHaveFocus();
  });
});
