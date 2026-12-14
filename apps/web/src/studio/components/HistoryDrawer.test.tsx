import {
  commitTransaction,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentSnapshot,
  type ProjectCommand,
  type ProjectLedger,
  type Provenance,
  type RfCalculationRecord,
} from "@ayrical-rf/project-core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { RestoreScenarioResponse, RevertTransactionResponse } from "../domain/projectStore";
import { planScenarioRestore } from "../domain/revisionRestore";
import { asAsync } from "../test/asyncCallbacks";
import { HistoryDrawer } from "./HistoryDrawer";

const NOW = "2026-07-18T12:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:local", recordedAt: NOW };

function site(id: string, name: string, latitude: number): ProjectCommand {
  return {
    type: "put-entity",
    entityType: "site",
    entity: {
      id,
      scenarioId: "baseline",
      name,
      location: { latitude, longitude: -105 },
      tags: [],
      provenance,
    },
  };
}

/** A real ledger: one site, a marker naming it, then one edit and one addition afterwards. */
function markedLedger(): ProjectLedger {
  const seeded = commitTransaction(
    createProjectLedger(
      createEmptyProject({
        projectId: "project:history",
        name: "History drawer",
        createdAt: NOW,
        actorId: "user:local",
      }),
    ),
    [site("site:a", "Alpha", 40)],
    {
      transactionId: "transaction:seed",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: 0,
      reason: "Add planned site Alpha",
    },
  );
  const marked = createNamedRevision(
    seeded,
    { name: "Survey accepted", scenarioId: "baseline" },
    {
      transactionId: "transaction:mark",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: currentSnapshot(seeded).revision,
      reason: "Name revision Survey accepted",
    },
  );
  return commitTransaction(
    marked,
    [site("site:a", "Alpha ridge", 41), site("site:b", "Bravo", 42)],
    {
      transactionId: "transaction:edit",
      actorId: "user:local",
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: currentSnapshot(marked).revision,
      reason: "Retune the survey",
    },
  );
}

const RESTORED: Extract<RestoreScenarioResponse, { ok: true }> = {
  ok: true,
  message: "Restored “Survey accepted” as the new draft scenario Baseline restored.",
  transactionId: "transaction:restore",
  scenarioId: "scenario:restored",
  omittedEvidence: [],
};

/** Renders the drawer over a real ledger, planning restores through the real domain path. */
function renderMarkedDrawer(onRestoreRevision: () => RestoreScenarioResponse = () => RESTORED): {
  onClose: ReturnType<typeof vi.fn>;
  onNotice: ReturnType<typeof vi.fn>;
} {
  const ledger = markedLedger();
  const revision = currentSnapshot(ledger).revision;
  const onClose = vi.fn();
  const onNotice = vi.fn();
  render(
    <HistoryDrawer
      open
      ledger={ledger}
      revision={revision}
      onRevert={asAsync(() => ({ ok: true, message: "", transactionId: "" }))}
      onNameRevision={asAsync(() => ({ ok: true, message: "", revisionId: "", transactionId: "" }))}
      onPlanRestore={(request) =>
        planScenarioRestore(
          ledger,
          {
            revisionId: request.revisionId,
            ...(request.sourceScenarioId === undefined
              ? {}
              : { sourceScenarioId: request.sourceScenarioId }),
            targetId: "scenario:restored",
            targetName: request.name,
          },
          provenance,
          revision,
        )
      }
      onRestoreRevision={asAsync(onRestoreRevision)}
      onClose={onClose}
      onNotice={onNotice}
    />,
  );
  return { onClose, onNotice };
}

function fakeLedger(): ProjectLedger {
  const calculation = {
    id: "rf-calculation:itm:1",
    rfLinkId: "link:ab",
    status: "failed",
    model: {
      id: "ntia-itm-point-to-point",
      version: "1.2.2+sha-abc",
      implementation: "@ayrical-rf/terrain-core",
    },
  } as RfCalculationRecord;
  return {
    format: "rfstudio.project.portable",
    formatVersion: 1,
    transactions: [
      {
        id: "tx:add",
        commandChecksum: "a",
        chainChecksum: "a",
        actorId: "user:local",
        actorType: "human",
        occurredAt: NOW,
        baseRevision: 0,
        committedRevision: 1,
        reason: "Add planned site North Ridge",
        events: [{ type: "entity.upserted", entityType: "site", after: { id: "site:x" } }],
      },
      {
        id: "tx:itm",
        commandChecksum: "b",
        chainChecksum: "b",
        actorId: "agent:mcp",
        actorType: "agent",
        occurredAt: NOW,
        baseRevision: 1,
        committedRevision: 2,
        reason: "Record native NTIA ITM point-to-point attempt",
        events: [{ type: "entity.upserted", entityType: "rfCalculation", after: calculation }],
      },
    ],
    snapshots: [],
  } as unknown as ProjectLedger;
}

function renderDrawer(onRevert: (id: string, revision: number) => RevertTransactionResponse) {
  const onNotice = vi.fn();
  const onNameRevision = vi.fn(
    () =>
      ({
        ok: true,
        message: "Named revision",
        revisionId: "revision:1",
        transactionId: "transaction:marker",
      }) as const,
  );
  render(
    <HistoryDrawer
      open
      ledger={fakeLedger()}
      revision={2}
      onRevert={asAsync(onRevert)}
      onNameRevision={asAsync(onNameRevision)}
      onPlanRestore={() => ({ ok: false, kind: "missing-revision", message: "" })}
      onRestoreRevision={asAsync(() => ({ ok: false, kind: "error", message: "" }))}
      onClose={vi.fn()}
      onNotice={onNotice}
    />,
  );
  return { onNotice, onNameRevision };
}

describe("HistoryDrawer", () => {
  it("renders attributed transactions and surfaces the durable RF model run with its status", () => {
    renderDrawer(() => ({ ok: true, message: "", transactionId: "" }));

    expect(screen.getByText("Add planned site North Ridge")).toBeVisible();
    expect(screen.getByText(/Record native NTIA ITM/)).toBeVisible();
    // Wave-2 terrain/ITM runs must render meaningfully: model identity + attempt status.
    expect(screen.getByText(/NTIA ITM point-to-point · failed/)).toBeVisible();
    expect(screen.getByText("1.2.2+sha-abc")).toBeVisible();
    // The agent write is attributed, not anonymous.
    expect(screen.getByText(/Agent · agent:mcp/)).toBeVisible();
  });

  it("requires an explicit sighted confirmation before calling the domain revert path", async () => {
    const user = userEvent.setup();
    const onRevert = vi.fn(
      () => ({ ok: true, message: "Reverted", transactionId: "tx:r" }) as const,
    );
    renderDrawer(onRevert);

    const addRow = screen.getByText("Add planned site North Ridge").closest("li");
    if (!addRow) throw new Error("Expected the add-site row");
    await user.click(within(addRow).getByRole("button", { name: /Revert…/ }));
    // The confirm appears and nothing has been reverted yet — no blind action.
    expect(onRevert).not.toHaveBeenCalled();
    await user.click(within(addRow).getByRole("button", { name: "Revert this change" }));
    expect(onRevert).toHaveBeenCalledWith("tx:add", 2);
  });

  it("shows the domain's typed conflict outcome instead of failing silently", async () => {
    const user = userEvent.setup();
    const onRevert = vi.fn(
      () =>
        ({
          ok: false,
          kind: "conflict",
          message: "site 'site:x' has changed since the transaction being reverted",
        }) as const,
    );
    const { onNotice } = renderDrawer(onRevert);

    const addRow = screen.getByText("Add planned site North Ridge").closest("li");
    if (!addRow) throw new Error("Expected the add-site row");
    await user.click(within(addRow).getByRole("button", { name: /Revert…/ }));
    await user.click(within(addRow).getByRole("button", { name: "Revert this change" }));

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/Cannot revert cleanly/);
    expect(alert).toHaveTextContent(/has changed since the transaction being reverted/);
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("restores focus to the invoking control after Escape closes history", async () => {
    const user = userEvent.setup();
    function HistoryHarness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open history
          </button>
          <HistoryDrawer
            open={open}
            ledger={fakeLedger()}
            revision={2}
            onRevert={asAsync(() => ({ ok: true, message: "", transactionId: "" }))}
            onNameRevision={asAsync(() => ({
              ok: true,
              message: "",
              revisionId: "",
              transactionId: "",
            }))}
            onPlanRestore={() => ({ ok: false, kind: "missing-revision", message: "" })}
            onRestoreRevision={asAsync(() => ({ ok: false, kind: "error", message: "" }))}
            onClose={() => setOpen(false)}
          />
        </>
      );
    }

    render(<HistoryHarness />);
    const trigger = screen.getByRole("button", { name: "Open history" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "Close history" })).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(
      screen.queryByRole("dialog", { name: "Project history and audit" }),
    ).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("names the current revision from the history surface", async () => {
    const user = userEvent.setup();
    const { onNameRevision, onNotice } = renderDrawer(() => ({
      ok: true,
      message: "",
      transactionId: "",
    }));

    await user.type(screen.getByLabelText("Revision name"), "Survey accepted");
    await user.click(screen.getByRole("button", { name: "Name current" }));

    expect(onNameRevision).toHaveBeenCalledWith("Survey accepted", 2);
    expect(onNotice).toHaveBeenCalledWith("Named revision");
  });

  it("selects a named revision from the keyboard and reveals its per-record preview", async () => {
    // A marker is only useful if it can be inspected. The row is the control, so the selection is
    // reachable by keyboard alone, keeps focus where the user put it, and states what it revealed.
    const user = userEvent.setup();
    renderMarkedDrawer();
    const marker = screen.getByRole("button", { name: /Survey accepted/ });
    expect(marker).toHaveAttribute("aria-expanded", "false");

    marker.focus();
    await user.keyboard("{Enter}");

    expect(marker).toHaveFocus();
    expect(marker).toHaveAttribute("aria-expanded", "true");
    const region = document.getElementById(marker.getAttribute("aria-controls") ?? "");
    if (!region) throw new Error("Expected the marker to control its preview region");
    // One site edited, one added since the marker — named records, not a bare count.
    expect(region).toHaveTextContent("1 created · 1 updated · 0 deleted");
    expect(region).toHaveTextContent("Updated");
    expect(region).toHaveTextContent("site:a");
    expect(region).toHaveTextContent("Created");
    expect(region).toHaveTextContent("site:b");
    expect(region).toHaveTextContent("/location/latitude");
    expect(region).toHaveTextContent("the counts cover every change");

    await user.keyboard("{Enter}");
    expect(marker).toHaveAttribute("aria-expanded", "false");
  });

  it("restores a selected revision through the confirmation and announces the outcome", async () => {
    // Restore is offered only from a marker the operator has actually looked at, and only behind a
    // confirmation that has already shown what it will and will not carry over.
    const user = userEvent.setup();
    const onRestoreRevision = vi.fn(() => RESTORED);
    const { onNotice } = renderMarkedDrawer(onRestoreRevision);

    await user.click(screen.getByRole("button", { name: /Survey accepted/ }));
    await user.click(screen.getByRole("button", { name: /Restore as new scenario/ }));

    const dialog = screen.getByRole("dialog", { name: "Restore from “Survey accepted”" });
    expect(dialog).toHaveTextContent(
      "No existing scenario is reset and no later work is discarded",
    );
    expect(onRestoreRevision).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Restore as new draft scenario" }));

    expect(onRestoreRevision).toHaveBeenCalledWith({
      revisionId: expect.stringContaining("revision"),
      sourceScenarioId: "baseline",
      name: "Baseline restored",
    });
    expect(onNotice).toHaveBeenCalledWith(RESTORED.message);
    expect(screen.getByRole("status")).toHaveTextContent("new draft scenario Baseline restored");
  });

  it("lets Escape close the restore confirmation without closing history underneath it", async () => {
    // The drawer keeps its own document-level Escape handler. Without a guard it would fire for the
    // same key that dismisses the modal, and one Escape would tear down both surfaces at once.
    const user = userEvent.setup();
    const { onClose } = renderMarkedDrawer();

    await user.click(screen.getByRole("button", { name: /Survey accepted/ }));
    await user.click(screen.getByRole("button", { name: /Restore as new scenario/ }));
    await user.keyboard("{Escape}");

    expect(
      screen.queryByRole("dialog", { name: "Restore from “Survey accepted”" }),
    ).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Project history and audit" })).toBeVisible();
  });
});
