import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { type Command, type CommandContext, createCommands } from "../domain/commands";
import { CommandPalette, type PaletteJumpTarget } from "./CommandPalette";

function commands(overrides: Partial<CommandContext> = {}): Command[] {
  return createCommands({
    canUndo: true,
    canRedo: true,
    canEditScenario: true,
    canSaveDocument: true,
    newProject: vi.fn(),
    openProject: vi.fn(),
    saveProject: vi.fn(),
    saveProjectAs: vi.fn(),
    openImport: vi.fn(),
    openExport: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    openCommandPalette: vi.fn(),
    openHistory: vi.fn(),
    openScenarios: vi.fn(),
    openPmpReview: vi.fn(),
    openBom: vi.fn(),
    openOffline: vi.fn(),
    addSite: vi.fn(),
    planLink: vi.fn(),
    ...overrides,
  });
}

const jumpTargets: PaletteJumpTarget[] = [
  { id: "site:lookout", kind: "site", label: "Lookout Mountain", sublabel: "DEN-001" },
  { id: "link:1", kind: "link", label: "Lookout ↔ North Ridge", sublabel: "11 GHz · 12 mi" },
];

function renderPalette(props: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const onRunCommand = vi.fn();
  const onJump = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <CommandPalette
      open
      commands={commands()}
      jumpTargets={jumpTargets}
      recentCommandIds={[]}
      onRunCommand={onRunCommand}
      onJump={onJump}
      onClose={onClose}
      {...props}
    />,
  );
  return { ...view, onRunCommand, onJump, onClose };
}

describe("CommandPalette", () => {
  it("fuzzy-filters actions and runs the selected one on Enter", async () => {
    const user = userEvent.setup();
    const { onRunCommand } = renderPalette();

    await user.keyboard("history");
    expect(screen.getByRole("option", { name: /History & audit/ })).toBeVisible();
    await user.keyboard("{Enter}");

    expect(onRunCommand).toHaveBeenCalledOnce();
    expect(onRunCommand.mock.calls[0]?.[0]?.id).toBe("view.history");
  });

  it("mirrors app state: a disabled command shows disabled and cannot be run", async () => {
    const user = userEvent.setup();
    const onRunCommand = vi.fn();
    render(
      <CommandPalette
        open
        commands={commands({ canUndo: false })}
        jumpTargets={jumpTargets}
        recentCommandIds={[]}
        onRunCommand={onRunCommand}
        onJump={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await user.keyboard("undo");
    const undoRow = screen.getByRole("option", { name: /Undo/ });
    expect(undoRow).toHaveAttribute("aria-disabled", "true");
    await user.click(undoRow);
    expect(onRunCommand).not.toHaveBeenCalled();
  });

  it("switches to actions-only when the query starts with '>'", async () => {
    const user = userEvent.setup();
    renderPalette();

    await user.keyboard(">lookout");
    // '>' scopes to actions, so the matching site jump target must not appear.
    expect(screen.queryByRole("option", { name: /Lookout Mountain/ })).not.toBeInTheDocument();
  });

  it("jumps to a record and closes", async () => {
    const user = userEvent.setup();
    const { onJump } = renderPalette();

    await user.keyboard("lookout");
    await user.click(screen.getByRole("option", { name: /Lookout Mountain/ }));
    expect(onJump).toHaveBeenCalledWith(
      expect.objectContaining({ id: "site:lookout", kind: "site" }),
    );
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const { onClose } = renderPalette();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("contains focus and restores the invoking control when the modal closes", async () => {
    const user = userEvent.setup();
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const view = renderPalette();

    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    expect(screen.getByRole("combobox")).toHaveFocus();
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    view.unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
