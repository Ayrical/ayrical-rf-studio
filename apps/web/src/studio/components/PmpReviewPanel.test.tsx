import { cloneJson } from "@ayrical-rf/project-core";
import { recordPmpEvaluation } from "@ayrical-rf/rf-project";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { addPmp, pmpInput, pmpLedger, pmpOptions } from "../test/pmpFixtures";
import { PmpReviewPanel } from "./PmpReviewPanel";

function show(ledger = addPmp(), scenarioId = "baseline", onClose = vi.fn()) {
  render(<PmpReviewPanel open ledger={ledger} scenarioId={scenarioId} onClose={onClose} />);
  return onClose;
}
describe("PMP results panel", () => {
  it("distinguishes sectors at the same tower by frequency and azimuth", () => {
    const input = pmpInput();
    input.sector.id = "second-sector";
    input.sector.frequencyMHz = 6000;
    input.sector.ap.azimuthDeg = 120;
    for (const association of input.associations) association.sectorId = "second-sector";
    const ledger = recordPmpEvaluation(
      addPmp(),
      { id: "second", scenarioId: "baseline", inputs: input },
      pmpOptions("second", 1),
    ).ledger;
    show(ledger);
    expect(
      screen.getByRole("heading", { name: /Hill tower.*5,800 MHz.*90° azimuth/ }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: /Hill tower.*6,000 MHz.*120° azimuth/ }),
    ).toBeVisible();
  });
  it("preserves small nonzero goodput and airtime instead of implying zero service", () => {
    show(addPmp(undefined, "small", 0.00001));
    const farm = screen.getByRole("row", { name: /Farm/ });
    expect(within(farm).getByText("0.000001667 / 10")).toBeVisible();
    expect(within(farm).getByText("0.000002083%")).toBeVisible();
  });
  it("shows readable current subscriber evidence and explains the model limits", () => {
    const ledger = addPmp();
    const before = cloneJson(ledger);
    show(ledger);
    expect(screen.getByRole("dialog", { name: "PMP results" })).toHaveAccessibleDescription(
      /Valley plan/,
    );
    const farm = screen.getByRole("row", { name: /Farm/ });
    expect(within(farm).getByText("31.82")).toBeVisible();
    expect(within(farm).getByText("10 / 10")).toBeVisible();
    expect(within(farm).getByText("12.5%")).toBeVisible();
    expect(screen.getByText(/do not establish service availability/)).toBeVisible();
    expect(screen.getByRole("region", { name: /Hill tower.*subscriber results/ })).toHaveAttribute(
      "tabindex",
      "0",
    );
    expect(screen.getByText("evaluation-private-id")).not.toBeVisible();
    expect(
      screen.getByRole("heading", { name: /Hill tower.*5,800 MHz.*90° azimuth/ }),
    ).toBeVisible();
    expect(
      screen.getByText(/Payload efficiency is 80% and retransmission efficiency is 100%/),
    ).toBeVisible();
    expect(ledger).toEqual(before);
  });
  it("withholds all result numbers when dependencies differ, including the table and summary", () => {
    const ledger = addPmp();
    ledger.snapshots.at(-1)!.state.sites[0]!.location.latitude += 0.1;
    show(ledger);
    expect(screen.getByRole("alert")).toHaveTextContent("Results need a new evaluation");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/estimated application goodput against/)).toBeNull();
    expect(screen.queryByText("31.82")).toBeNull();
  });
  it("gives a concrete agent handoff for an empty scenario", () => {
    show(pmpLedger());
    expect(screen.getByText("No saved PMP evaluations")).toBeVisible();
    expect(screen.getByText("evaluate_pmp_sector")).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("exposes evidence on request and closes accessibly from the keyboard", async () => {
    const user = userEvent.setup();
    const onClose = show();
    await user.click(screen.getByText("Saved evidence and sources"));
    expect(screen.getByText("evaluation-private-id")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Supplied hardware and mode sources" }),
    ).toBeVisible();
    expect(screen.getAllByText(/Radio:/).length).toBe(3);
    expect(screen.getAllByText(/Antenna:/).length).toBe(3);
    expect(screen.getAllByText(/selected mode: high/).length).toBe(2);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("labels candidate and no-mode results without suggesting scheduled throughput", () => {
    const input = pmpInput();
    input.associations[0]!.state = "candidate";
    input.associations[1]!.path.basicLossDb = 200;
    const ledger = recordPmpEvaluation(
      pmpLedger(),
      { id: "limited", scenarioId: "baseline", inputs: input },
      pmpOptions("limited", 0),
    ).ledger;
    show(ledger);
    expect(screen.getByRole("row", { name: /Farm Candidate/ })).toHaveTextContent("0 / 10");
    expect(screen.getByRole("row", { name: /School Associated/ })).toHaveTextContent("0 / 100");
    expect(screen.getByText(/No supplied equipment mode meets/)).toBeVisible();
  });
});
