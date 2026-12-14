import {
  currentSnapshot,
  currentState,
  type ProjectCommand,
  type ProjectLedger,
  type Provenance,
  planCloneScenario,
  planCreateScenario,
  projectScenario,
  type RfLink,
} from "@ayrical-rf/project-core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { commitTopologyCommands } from "../domain/topologyEditor";
import { createDemoLedger } from "../test/demoProject";
import type { Scenario } from "../types";
import { ScenarioCompare } from "./ScenarioCompare";

const PROVENANCE: Provenance = {
  method: "manual",
  actorId: "user:local",
  recordedAt: "2026-07-18T14:02:00.000Z",
};

/** A ledger with the demo baseline plus a diverging clone (retuned link). */
function twoScenarioLedger(): ProjectLedger {
  const base = createDemoLedger();
  const plan = planCloneScenario(
    currentSnapshot(base).state,
    { sourceScenarioId: "baseline", target: { id: "scenario:copy", name: "Higher band" } },
    PROVENANCE,
  );
  const cloned = commitTopologyCommands(
    base,
    plan.commands,
    currentSnapshot(base).revision,
    "Clone scenario Higher band",
    "2026-07-18T14:02:00.000Z",
  ).ledger;
  const link = projectScenario(currentState(cloned), "scenario:copy").state.rfLinks[0] as RfLink;
  return commitTopologyCommands(
    cloned,
    [{ type: "put-entity", entityType: "rfLink", entity: { ...link, frequencyMHz: 12_000 } }],
    currentSnapshot(cloned).revision,
    "Retune RF link",
    "2026-07-18T14:05:00.000Z",
  ).ledger;
}

/** Two unrelated scenarios where one holds two sites sharing the other's site name. */
function ambiguousLedger(): ProjectLedger {
  const base = createDemoLedger();
  const state = currentSnapshot(base).state;
  const site = (id: string, scenarioId: string): ProjectCommand => ({
    type: "put-entity",
    entityType: "site",
    entity: {
      id,
      scenarioId,
      name: "Ridge",
      location: { latitude: 39.7, longitude: -104.9 },
      tags: [],
      provenance: PROVENANCE,
    },
  });
  return commitTopologyCommands(
    base,
    [
      ...planCreateScenario(state, { id: "scenario:left", name: "Left" }, PROVENANCE),
      ...planCreateScenario(state, { id: "scenario:right", name: "Right" }, PROVENANCE),
      site("site:left-ridge", "scenario:left"),
      site("site:right-ridge-a", "scenario:right"),
      site("site:right-ridge-b", "scenario:right"),
    ],
    currentSnapshot(base).revision,
    "Create two manual scenarios",
    "2026-07-18T14:10:00.000Z",
  ).ledger;
}

const scenarios: Scenario[] = [
  {
    id: "baseline",
    name: "Baseline",
    state: "in-review",
    siteCount: 2,
    deviceCount: 4,
    linkCount: 1,
    calculationCount: 0,
  },
  {
    id: "scenario:copy",
    name: "Higher band",
    state: "draft",
    baseScenarioId: "baseline",
    siteCount: 2,
    deviceCount: 4,
    linkCount: 1,
    calculationCount: 0,
  },
];

function props() {
  return {
    scenarios,
    scenarioGovernance: {
      baseline: { actorId: "user:local", recordedAt: "2026-07-18T14:02:00.000Z" },
    },
    activeScenarioId: "baseline",
    revision: 7,
    ledger: twoScenarioLedger(),
    unitSystem: "metric" as const,
    open: true,
    onClose: vi.fn(),
    onSelect: vi.fn(),
    onCreate: vi.fn(async () => ({ ok: true, message: "created", scenarioId: "scenario:new" })),
    onClone: vi.fn(async () => ({ ok: true, message: "cloned", scenarioId: "scenario:clone" })),
    onChangeState: vi.fn(async () => ({ ok: true, message: "updated" })),
    onArchive: vi.fn(async () => ({ ok: true, message: "archived" })),
    onRename: vi.fn(async () => ({ ok: true, message: "renamed" })),
    onJumpToLink: vi.fn(),
  };
}

describe("ScenarioCompare workbench", () => {
  it("shows only factual stored counts and never invents an engineering recommendation", () => {
    render(<ScenarioCompare {...props()} />);
    expect(screen.getByText(/Creating an alternative keeps the original unchanged/u)).toBeVisible();
    expect(screen.getByText("Higher band")).toBeVisible();
    expect(screen.queryByText(/^Recommended$/iu)).not.toBeInTheDocument();
    // Governance attribution is rendered from ledger provenance, not fabricated.
    expect(screen.getByText(/user:local ·/u)).not.toBeVisible();
    fireEvent.click(screen.getAllByText("History details")[0] as HTMLElement);
    expect(screen.getByText(/user:local ·/u)).toBeVisible();
  });

  it("clones topology immediately but routes a lifecycle transition through a guarded confirm", async () => {
    const user = userEvent.setup();
    const handlers = props();
    render(<ScenarioCompare {...handlers} />);

    // Clone is a direct, non-destructive action.
    const cloneButtons = screen.getAllByRole("button", { name: "Try an alternative" });
    await user.click(cloneButtons[0] as HTMLButtonElement);
    expect(handlers.onClone).toHaveBeenCalledWith("baseline", "Baseline copy");

    // Promotion opens a confirm that names the consequence and takes an optional note.
    await user.click(screen.getByRole("button", { name: "Move to Approved" }));
    const confirm = screen.getByRole("alertdialog", { name: "Confirm scenario transition" });
    expect(within(confirm).getByText(/ready to apply/)).toBeVisible();
    expect(handlers.onChangeState).not.toHaveBeenCalled();

    await user.type(within(confirm).getByLabelText(/Optional note/), "Approved at design review");
    await user.click(within(confirm).getByRole("button", { name: "Move to Approved" }));
    expect(handlers.onChangeState).toHaveBeenCalledWith(
      "baseline",
      "approved",
      "Approved at design review",
    );
  });

  it("cancels a transition without mutating when the reviewer keeps editing", async () => {
    const user = userEvent.setup();
    const handlers = props();
    render(<ScenarioCompare {...handlers} />);
    await user.click(screen.getByRole("button", { name: "Move to Approved" }));
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(handlers.onChangeState).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("alertdialog", { name: "Confirm scenario transition" }),
    ).not.toBeInTheDocument();
  });

  it("diffs two scenarios by endpoint pair and surfaces the real frequency delta", async () => {
    const user = userEvent.setup();
    render(<ScenarioCompare {...props()} />);
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));

    // The retuned clone (12000 MHz vs 11175 MHz) yields a textual, sign-bearing delta.
    expect(screen.getByText("+0.825 GHz")).toBeVisible();
    // Neither scenario recorded a free-space baseline → honest "Not recorded", with a jump.
    expect(screen.getAllByText("Not recorded").length).toBeGreaterThan(0);
    expect(screen.getByText("Links")).toBeVisible();
  });

  it("shows previously hidden stored fields before human approval with exact values and units", async () => {
    const user = userEvent.setup();
    const input = props();
    const state = projectScenario(currentState(input.ledger), "scenario:copy").state;
    const link = state.rfLinks[0];
    const site = state.sites[0];
    const device = state.devices[0];
    if (!link || !site || !device) throw new Error("Missing comparison fixture");
    input.ledger = commitTopologyCommands(
      input.ledger,
      [
        { type: "put-entity", entityType: "site", entity: { ...site, notes: "Check roof access" } },
        { type: "put-entity", entityType: "device", entity: { ...device, firmwareVersion: "3.2" } },
        {
          type: "put-entity",
          entityType: "rfLink",
          entity: {
            ...link,
            endpointA: { ...link.endpointA, antennaHeightM: 47 },
            txPowerDbm: 17,
            targetAvailabilityPercent: 99.999,
          },
        },
      ],
      currentSnapshot(input.ledger).revision,
      "Review installation inputs",
      PROVENANCE.recordedAt,
    ).ledger;
    render(<ScenarioCompare {...input} />);
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));
    const section = screen.getByRole("region", { name: "Stored field changes" });
    for (const summary of section.querySelectorAll("summary")) await user.click(summary);
    expect(within(section).getByText("Check roof access")).toBeVisible();
    expect(within(section).getByText("Firmware Version")).toBeVisible();
    expect(within(section).getByText("3.2")).toBeVisible();
    const height = within(section).getByRole("row", { name: /End A · Antenna height \(m\)/ });
    expect(within(height).getByText("47")).toBeVisible();
    const power = within(section).getByRole("row", { name: /Transmit power \(dBm\)/ });
    expect(within(power).getByText("17")).toBeVisible();
    expect(
      within(section).getByRole("row", { name: /Target availability \(%\)/ }),
    ).toHaveTextContent("99.999");
    expect(input.onChangeState).not.toHaveBeenCalled();
  });

  it("states how record identity was decided instead of presenting the diff as absolute", async () => {
    // The comparison resolves identity by clone lineage then by a natural key, and bounds its
    // entry list. A reader who is not told that could take "no differences" as proof of identity.
    const user = userEvent.setup();
    render(<ScenarioCompare {...props()} />);
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("Record identity is resolved from clone lineage");
    expect(panel).toHaveTextContent(/\d+ matched · \d+ added · \d+ removed · \d+ ambiguous/u);
  });

  it("lists every candidate when two records cannot be told apart", async () => {
    // Losing one of two indistinguishable records was the old map-based diff's failure mode
    // (#165). The workbench now has to show the unresolved pair rather than a clean diff.
    const user = userEvent.setup();
    render(
      <ScenarioCompare
        {...props()}
        ledger={ambiguousLedger()}
        scenarios={[
          { ...(scenarios[0] as Scenario), id: "scenario:left", name: "Left" },
          { ...(scenarios[1] as Scenario), id: "scenario:right", name: "Right" },
        ]}
        activeScenarioId="scenario:left"
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));

    const unresolved = screen.getByRole("region", {
      name: /Records that could not be matched/u,
    });
    expect(unresolved).toHaveTextContent("Site · Ridge");
    expect(unresolved).toHaveTextContent("site:right-ridge-a");
    expect(unresolved).toHaveTextContent("site:right-ridge-b");
  });

  it("implements keyboard navigation and relationships for the workbench tabs", async () => {
    const user = userEvent.setup();
    render(<ScenarioCompare {...props()} />);
    const manage = screen.getByRole("tab", { name: "Manage" });
    const compare = screen.getByRole("tab", { name: "Compare changes" });

    manage.focus();
    await user.keyboard("{ArrowRight}");

    expect(compare).toHaveFocus();
    expect(compare).toHaveAttribute("aria-selected", "true");
    expect(compare).toHaveAttribute("aria-controls", "scenario-compare-panel");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Compare changes");

    await user.keyboard("{Home}");
    expect(manage).toHaveFocus();
    expect(manage).toHaveAttribute("aria-selected", "true");
  });

  it("jumps to a link to record a baseline from an unrecorded compare cell", async () => {
    const user = userEvent.setup();
    const handlers = props();
    render(<ScenarioCompare {...handlers} />);
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));
    await user.click(
      screen.getAllByRole("button", { name: "Record baseline" })[0] as HTMLButtonElement,
    );
    expect(handlers.onJumpToLink).toHaveBeenCalledOnce();
    const [scenarioId, linkId] = handlers.onJumpToLink.mock.calls[0] as [string, string];
    expect(scenarioId).toBe("baseline");
    expect(linkId.length).toBeGreaterThan(0);
  });

  it("traps focus and closes on Escape", async () => {
    const user = userEvent.setup();
    const handlers = props();
    render(<ScenarioCompare {...handlers} />);
    expect(screen.getByRole("button", { name: "Close scenarios" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(handlers.onClose).toHaveBeenCalledOnce();
  });

  it("focuses the safe transition choice and returns focus when the confirm closes", async () => {
    const user = userEvent.setup();
    render(<ScenarioCompare {...props()} />);
    const trigger = screen.getByRole("button", { name: "Move to Approved" });

    await user.click(trigger);
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });
  it("keeps the caret on the rename field and announces why an empty rename was refused", async () => {
    const user = userEvent.setup();
    const handlers = props();
    render(<ScenarioCompare {...handlers} />);

    await user.click(
      screen.getAllByRole("button", { name: "Rename Higher band" })[0] as HTMLElement,
    );
    const field = screen.getByRole("textbox", { name: "Rename Higher band" });
    await user.clear(field);
    await user.click(screen.getByRole("button", { name: "Save" }));

    // A refused rename used to only swap the text of a polite status paragraph at the
    // far end of the panel, so a screen-reader user heard nothing and the caret never
    // moved to the field they had to fix.
    expect(handlers.onRename).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("aria-invalid", "true");
    const describedBy = field.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const message = document.getElementById(describedBy as string);
    expect(message).toHaveTextContent("Enter a scenario name.");
    expect(message).toHaveAttribute("role", "alert");

    // Correcting the field clears the invalid state rather than leaving a stale error.
    await user.type(field, "Higher band B");
    expect(field).toHaveAttribute("aria-invalid", "false");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(handlers.onRename).toHaveBeenCalledWith("scenario:copy", "Higher band B");
  });
});
