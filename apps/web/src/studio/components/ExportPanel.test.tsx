import { calculationCommitOrder, currentSnapshot } from "@ayrical-rf/project-core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoLedger } from "../test/demoProject";
import { ExportPanel } from "./ExportPanel";

const exportFileMocks = vi.hoisted(() => ({ save: vi.fn() }));

vi.mock("../domain/exportFiles", () => ({
  saveExportFile: exportFileMocks.save,
}));

describe("ExportPanel", () => {
  const state = currentSnapshot(createDemoLedger()).state;

  beforeEach(() => {
    exportFileMocks.save.mockReset();
    exportFileMocks.save.mockResolvedValue({ displayName: "handoff.kml" });
  });

  it("opens with a customer-safe KML preview and accessible choices", async () => {
    render(
      <ExportPanel
        open
        projectName={state.project.name}
        projectState={state}
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Review and export" })).toBeVisible();
    expect(screen.getByRole("radio", { name: /KML/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Customer-safe/ })).toBeChecked();
    expect(await screen.findByText(/No IP addresses, device inventory/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save KML" })).toBeEnabled();
  });

  it("offers and saves native LINKPlanner LPP bytes", async () => {
    const user = userEvent.setup();
    render(
      <ExportPanel
        open
        projectName={state.project.name}
        projectState={state}
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );
    await user.click(screen.getByRole("radio", { name: /LINKPlanner LPP/ }));
    const save = await screen.findByRole("button", { name: "Save LPP" });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(exportFileMocks.save).toHaveBeenCalled());
    const [artifact, , kind] = exportFileMocks.save.mock.calls[0] ?? [];
    expect(artifact).toMatchObject({ fileExtension: ".lpp" });
    expect(new TextDecoder().decode(artifact.content.slice(0, 3))).toBe("BZh");
    expect(kind).toBe("lpp");
  });

  it("requires explicit internal selection and saves the previewed profile", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <ExportPanel
        open
        projectName={state.project.name}
        projectState={state}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    await user.click(screen.getByRole("radio", { name: /Internal planning/ }));
    expect(screen.getByText(/Sensitive handoff: internal entity/)).toBeVisible();
    await user.click(screen.getByRole("radio", { name: /GeoJSON/ }));
    await user.click(screen.getByRole("button", { name: "Save GeoJSON" }));

    expect(exportFileMocks.save).toHaveBeenCalledOnce();
    const [artifact, suggestedName, kind] = exportFileMocks.save.mock.calls[0] ?? [];
    expect(artifact).toMatchObject({ securityProfile: "internal", fileExtension: ".geojson" });
    expect(String(artifact.content)).toContain(state.project.id);
    expect(suggestedName).toContain("internal handoff");
    expect(kind).toBe("geojson");
    expect(onSaved).toHaveBeenCalledWith(expect.stringContaining("internal profile"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("lets a human review scenario gaps and save the exact customer handoff", async () => {
    const user = userEvent.setup();
    const ledger = createDemoLedger();
    const before = JSON.stringify(ledger);
    // jsdom has no layout; expose the dialog's visible controls to the focus trap.
    const layout = vi
      .spyOn(HTMLElement.prototype, "offsetParent", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.closest("details:not([open])") ? null : document.body;
      });
    render(
      <ExportPanel
        open
        projectName={state.project.name}
        projectState={state}
        sourceRevision={currentSnapshot(ledger).revision}
        calculationCommitOrder={calculationCommitOrder(ledger)}
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );
    await user.click(screen.getByRole("radio", { name: /PTP design review/ }));
    expect(await screen.findByText("Review priorities")).toBeVisible();
    expect(screen.getByText(/Availability and capacity are not established/)).toBeVisible();
    expect(screen.getAllByText(/No current numeric results/).length).toBeGreaterThan(0);
    await user.click(screen.getByText("Full handoff text, sources, and equipment"));
    const preview = screen.getByRole("textbox", { name: "Full design review text" });
    await user.tab();
    expect(preview).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Save design review" }));
    const [artifact, , kind] = exportFileMocks.save.mock.calls[0] ?? [];
    expect(kind).toBe("assessment");
    expect(preview).toHaveValue(artifact.content);
    expect(artifact.report.scenarios.map((scenario: { name: string }) => scenario.name)).toContain(
      "Baseline",
    );
    expect(artifact.content).not.toContain(state.project.id);
    expect(JSON.stringify(ledger)).toBe(before);
    layout.mockRestore();
  });

  it("closes on Escape and restores the previously focused control", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const { unmount } = render(
      <ExportPanel
        open
        projectName={state.project.name}
        projectState={state}
        onClose={onClose}
        onSaved={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "Close export" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("dialog", { name: "Review and export" })).toContainElement(
      document.activeElement as HTMLElement,
    );
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
