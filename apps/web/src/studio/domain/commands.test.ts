import { describe, expect, it, vi } from "vitest";
import {
  buildMenuTemplate,
  type Command,
  type CommandContext,
  createCommands,
  formatAccelerator,
  formatShortcutHint,
  matchShortcut,
} from "./commands";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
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
    openBom: vi.fn(),
    openPmpReview: vi.fn(),
    openOffline: vi.fn(),
    addSite: vi.fn(),
    planLink: vi.fn(),
    ...overrides,
  };
}

function keyEvent(init: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...init,
  } as KeyboardEvent;
}

describe("command registry", () => {
  it("makes PMP results available for read-only review through View and the palette", () => {
    const openPmpReview = vi.fn();
    const commands = createCommands(context({ canEditScenario: false, openPmpReview }));
    const command = commands.find(({ id }) => id === "view.pmp")!;
    expect(command.enabled).toBe(true);
    expect(command.section).toBe("view");
    command.run();
    expect(openPmpReview).toHaveBeenCalledOnce();
    expect(
      buildMenuTemplate(commands)
        .flatMap((s) => s.items)
        .some(({ id }) => id === "view.pmp"),
    ).toBe(true);
  });
  it("keeps the native menu and the palette derived from one source so they cannot drift", () => {
    const commands = createCommands(context());
    const template = buildMenuTemplate(commands);
    const menuIds = template.flatMap((section) => section.items.map((item) => item.id)).sort();
    const paletteIds = commands.map((command) => command.id).sort();

    // Every command reachable in the palette is in exactly one menu section, and vice versa.
    expect(menuIds).toEqual(paletteIds);
    // The menu accelerator is always the registry's accelerator, never a hand-typed literal.
    for (const section of template) {
      for (const item of section.items) {
        const command = commands.find((candidate) => candidate.id === item.id);
        expect(item.accelerator).toEqual(
          command?.shortcut ? formatAccelerator(command.shortcut) : undefined,
        );
        expect(item.enabled).toBe(command?.enabled);
      }
    }
  });

  it("resolves enablement from live app state so disabled commands are honest", () => {
    const commands = createCommands(context({ canUndo: false, canEditScenario: false }));
    const byId = (id: Command["id"]) => commands.find((command) => command.id === id);

    expect(byId("edit.undo")?.enabled).toBe(false);
    expect(byId("edit.redo")?.enabled).toBe(true);
    expect(byId("file.import")?.enabled).toBe(false);
    expect(byId("edit.addSite")?.enabled).toBe(false);
    expect(byId("file.export")?.enabled).toBe(true);
  });

  it("disables Save when the document has nothing to persist", () => {
    const commands = createCommands(context({ canSaveDocument: false }));
    expect(commands.find((command) => command.id === "file.save")?.enabled).toBe(false);
  });

  it("names the undo transaction in the menu/tooltip label from the ledger reason", () => {
    const commands = createCommands(context({ undoLabel: "Import sites.csv" }));
    expect(commands.find((command) => command.id === "edit.undo")?.title).toBe(
      "Undo — Import sites.csv",
    );
  });

  it("exposes New project on every surface, always enabled, bound to the create handler", () => {
    // The product's step-1 "create a project" action must never be missing or silently disabled —
    // otherwise first launch stays trapped in the demo seed with no honest way out.
    const newProject = vi.fn();
    const commands = createCommands(
      context({ canEditScenario: false, canSaveDocument: false, newProject }),
    );
    const newCommand = commands.find((command) => command.id === "file.new");
    expect(newCommand?.section).toBe("file");
    expect(newCommand?.enabled).toBe(true);
    expect(formatAccelerator(newCommand?.shortcut ?? { key: "?" })).toBe("CmdOrCtrl+N");
    newCommand?.run();
    expect(newProject).toHaveBeenCalledOnce();

    // It is reachable through the native menu too (menu and palette share one source).
    const menuIds = buildMenuTemplate(commands).flatMap((section) =>
      section.items.map((item) => item.id),
    );
    expect(menuIds).toContain("file.new");
  });

  it("runs the wired handler when the command is invoked", () => {
    const openHistory = vi.fn();
    const commands = createCommands(context({ openHistory }));
    commands.find((command) => command.id === "view.history")?.run();
    expect(openHistory).toHaveBeenCalledOnce();
  });
});

describe("shortcut matching and formatting", () => {
  it("matches a mod chord via either Cmd or Ctrl but requires exact shift state", () => {
    const undo = { key: "z", mod: true };
    const redo = { key: "z", mod: true, shift: true };
    expect(matchShortcut(keyEvent({ metaKey: true, key: "z" }), undo)).toBe(true);
    expect(matchShortcut(keyEvent({ ctrlKey: true, key: "z" }), undo)).toBe(true);
    // Undo and redo must not collide: a shifted Z is redo, never undo.
    expect(matchShortcut(keyEvent({ metaKey: true, shiftKey: true, key: "z" }), undo)).toBe(false);
    expect(matchShortcut(keyEvent({ metaKey: true, shiftKey: true, key: "z" }), redo)).toBe(true);
  });

  it("does not fire a mod chord on a bare keypress", () => {
    expect(matchShortcut(keyEvent({ key: "s" }), { key: "s", mod: true })).toBe(false);
  });

  it("formats platform-appropriate hints", () => {
    expect(formatShortcutHint({ key: "z", mod: true, shift: true }, true)).toBe("⌘⇧Z");
    expect(formatShortcutHint({ key: "z", mod: true, shift: true }, false)).toBe("Ctrl+Shift+Z");
    expect(formatAccelerator({ key: "s", mod: true, shift: true })).toBe("CmdOrCtrl+Shift+S");
  });
});
