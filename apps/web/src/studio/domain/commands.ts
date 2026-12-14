/**
 * The command registry — the single source of truth for every global user action.
 *
 * One table drives all three surfaces so they cannot drift (asserted in commands.test.ts):
 *   - the native application menu (via {@link buildMenuTemplate} + platform accelerators),
 *   - in-window keyboard shortcuts (via {@link matchShortcut}, the browser-mode fallback),
 *   - the Cmd/Ctrl+K command palette (which lists exactly these commands).
 *
 * A command's `enabled`/`run` are resolved per render from a {@link CommandContext} so disabled
 * states are honest — enablement mirrors real app state, never a stale guess.
 */

export type CommandId =
  | "file.new"
  | "file.open"
  | "file.save"
  | "file.saveAs"
  | "file.import"
  | "file.export"
  | "edit.undo"
  | "edit.redo"
  | "edit.addSite"
  | "edit.planLink"
  | "view.commandPalette"
  | "view.history"
  | "view.scenarios"
  | "view.bom"
  | "view.pmp"
  | "view.offline"
  | "view.settings";

export type CommandSection = "file" | "edit" | "view";

/**
 * A platform-neutral shortcut. `mod` is Cmd on macOS and Ctrl elsewhere (Tauri "CmdOrCtrl").
 * Every registered shortcut uses `mod` so none collide with bare typing in a focused field.
 */
export interface Shortcut {
  readonly key: string;
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
}

export interface CommandContext {
  // --- enablement (mirrors live app state) ---
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly canEditScenario: boolean;
  readonly canSaveDocument: boolean;
  // --- dynamic labels (name the transaction the way ledger reasons already do) ---
  readonly undoLabel?: string;
  readonly redoLabel?: string;
  /** File command titles where the document is not a cloud project (local files, #542). */
  readonly saveTitle?: string;
  readonly saveAsTitle?: string;
  // --- handlers (wired to the existing app composition) ---
  readonly newProject: () => void;
  readonly openProject: () => void;
  readonly saveProject: () => void;
  readonly saveProjectAs: () => void;
  readonly openImport: () => void;
  readonly openExport: () => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly openCommandPalette: () => void;
  readonly openHistory: () => void;
  readonly openScenarios: () => void;
  readonly openBom: () => void;
  readonly openPmpReview: () => void;
  readonly openOffline: () => void;
  readonly openSettings?: () => void;
  readonly addSite: () => void;
  readonly planLink: () => void;
}

interface CommandBlueprint {
  readonly id: CommandId;
  readonly section: CommandSection;
  readonly title: string;
  readonly keywords: readonly string[];
  readonly shortcut?: Shortcut;
  /** Suppressed while a text input is focused so the browser's native edit shortcut wins. */
  readonly disableInTextInput?: boolean;
  readonly resolve: (ctx: CommandContext) => {
    enabled: boolean;
    run: () => void;
    title?: string;
  };
}

export interface Command {
  readonly id: CommandId;
  readonly section: CommandSection;
  readonly title: string;
  readonly keywords: readonly string[];
  readonly shortcut?: Shortcut;
  readonly disableInTextInput: boolean;
  readonly enabled: boolean;
  readonly run: () => void;
}

/**
 * The registry. Order is meaningful: it is the menu order and the palette's default order.
 */
const BLUEPRINTS: readonly CommandBlueprint[] = [
  {
    // Resolves the "New Project" deferral: product scope step 1 is "Create or open a project", but
    // only Open existed. This entry gives the menu, palette, and Cmd/Ctrl+N one honest create action
    // so first launch is no longer trapped in the silent demo seed. Always enabled: creating a fresh
    // project is legal from any document state (App guards an unsaved working copy before discarding).
    id: "file.new",
    section: "file",
    title: "New project…",
    keywords: ["new", "create", "project", "start", "blank", "empty"],
    shortcut: { key: "n", mod: true },
    resolve: (ctx) => ({ enabled: true, run: ctx.newProject }),
  },
  {
    id: "file.open",
    section: "file",
    title: "Open project…",
    keywords: ["open", "load", "file"],
    shortcut: { key: "o", mod: true },
    resolve: (ctx) => ({ enabled: true, run: ctx.openProject }),
  },
  {
    id: "file.save",
    section: "file",
    title: "Retry pending cloud change",
    keywords: ["save", "persist", "write"],
    shortcut: { key: "s", mod: true },
    resolve: (ctx) => ({
      enabled: ctx.canSaveDocument,
      run: ctx.saveProject,
      ...(ctx.saveTitle ? { title: ctx.saveTitle } : {}),
    }),
  },
  {
    id: "file.saveAs",
    section: "file",
    title: "Download project",
    keywords: ["save as", "copy", "export project", "duplicate"],
    shortcut: { key: "s", mod: true, shift: true },
    resolve: (ctx) => ({
      enabled: true,
      run: ctx.saveProjectAs,
      ...(ctx.saveAsTitle ? { title: ctx.saveAsTitle } : {}),
    }),
  },
  {
    id: "file.import",
    section: "file",
    title: "Import survey data…",
    keywords: ["import", "csv", "survey", "sites"],
    resolve: (ctx) => ({ enabled: ctx.canEditScenario, run: ctx.openImport }),
  },
  {
    id: "file.export",
    section: "file",
    title: "Export handoff…",
    keywords: ["export", "handoff", "report", "redaction"],
    resolve: (ctx) => ({ enabled: true, run: ctx.openExport }),
  },
  {
    id: "edit.undo",
    section: "edit",
    title: "Undo",
    keywords: ["undo", "revert", "back"],
    shortcut: { key: "z", mod: true },
    disableInTextInput: true,
    resolve: (ctx) => ({
      enabled: ctx.canUndo,
      run: ctx.undo,
      title: ctx.undoLabel ? `Undo — ${ctx.undoLabel}` : "Undo",
    }),
  },
  {
    id: "edit.redo",
    section: "edit",
    title: "Redo",
    keywords: ["redo", "forward", "reapply"],
    shortcut: { key: "z", mod: true, shift: true },
    disableInTextInput: true,
    resolve: (ctx) => ({
      enabled: ctx.canRedo,
      run: ctx.redo,
      title: ctx.redoLabel ? `Redo — ${ctx.redoLabel}` : "Redo",
    }),
  },
  {
    id: "edit.addSite",
    section: "edit",
    title: "Add site…",
    keywords: ["add", "new", "site", "tower", "create"],
    resolve: (ctx) => ({ enabled: ctx.canEditScenario, run: ctx.addSite }),
  },
  {
    id: "edit.planLink",
    section: "edit",
    title: "Plan RF link…",
    keywords: ["plan", "link", "rf", "path", "create"],
    resolve: (ctx) => ({ enabled: ctx.canEditScenario, run: ctx.planLink }),
  },
  {
    id: "view.commandPalette",
    section: "view",
    title: "Command palette",
    keywords: ["command", "palette", "search", "run"],
    shortcut: { key: "k", mod: true },
    resolve: (ctx) => ({ enabled: true, run: ctx.openCommandPalette }),
  },
  {
    id: "view.history",
    section: "view",
    title: "History & audit",
    keywords: ["history", "audit", "ledger", "activity", "who changed"],
    shortcut: { key: "y", mod: true },
    resolve: (ctx) => ({ enabled: true, run: ctx.openHistory }),
  },
  {
    id: "view.scenarios",
    section: "view",
    title: "Scenarios",
    keywords: ["scenario", "compare", "workbench"],
    resolve: (ctx) => ({ enabled: true, run: ctx.openScenarios }),
  },
  {
    // The procurement bill of materials (#335, #327). A View command rather than a
    // File/Export one: this is a working read of the project against the vendor
    // catalog, not an artefact that leaves the app.
    id: "view.bom",
    section: "view",
    title: "Bill of materials",
    keywords: ["bom", "bill of materials", "parts", "procurement", "sku", "part number", "order"],
    resolve: (ctx) => ({ enabled: true, run: ctx.openBom }),
  },
  {
    id: "view.pmp",
    section: "view",
    title: "PMP results",
    keywords: ["pmp", "sector", "subscriber", "capacity", "point-to-multipoint"],
    resolve: (ctx) => ({ enabled: true, run: ctx.openPmpReview }),
  },
  {
    id: "view.offline",
    section: "view",
    title: "Terrain sources",
    keywords: ["offline", "terrain", "cache", "readiness"],
    resolve: (ctx) => ({ enabled: true, run: ctx.openOffline }),
  },
  {
    id: "view.settings",
    section: "view",
    title: "Settings",
    keywords: [
      "settings",
      "preferences",
      "mcp",
      "cli",
      "help",
      "downloads",
      "agent",
      "ai",
      "assistant",
      "connect",
      "claude",
      "codex",
    ],
    shortcut: { key: ",", mod: true },
    resolve: (ctx) => ({ enabled: true, run: ctx.openSettings ?? (() => undefined) }),
  },
];

export const COMMAND_SECTIONS: readonly { id: CommandSection; title: string }[] = [
  { id: "file", title: "File" },
  { id: "edit", title: "Edit" },
  { id: "view", title: "View" },
];

/** Resolves the registry against live app state. Both the palette and menu consume this list. */
export function createCommands(ctx: CommandContext): Command[] {
  return BLUEPRINTS.map((blueprint) => {
    const resolved = blueprint.resolve(ctx);
    return {
      id: blueprint.id,
      section: blueprint.section,
      title: resolved.title ?? blueprint.title,
      keywords: blueprint.keywords,
      ...(blueprint.shortcut === undefined ? {} : { shortcut: blueprint.shortcut }),
      disableInTextInput: blueprint.disableInTextInput ?? false,
      enabled: resolved.enabled,
      run: resolved.run,
    };
  });
}

// --- Shortcut formatting & matching -----------------------------------------

/** True on Apple platforms, where accelerators render with ⌘/⇧/⌥ glyphs. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Tauri accelerator string, e.g. `CmdOrCtrl+Shift+Z`. */
export function formatAccelerator(shortcut: Shortcut): string {
  const parts: string[] = [];
  if (shortcut.mod) parts.push("CmdOrCtrl");
  if (shortcut.shift) parts.push("Shift");
  if (shortcut.alt) parts.push("Alt");
  parts.push(shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key);
  return parts.join("+");
}

/** Human-readable hint for palette rows and tooltips (⌘⇧Z on macOS, Ctrl+Shift+Z elsewhere). */
export function formatShortcutHint(shortcut: Shortcut, mac = isMacPlatform()): string {
  const key = shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key;
  if (mac) {
    return `${shortcut.mod ? "⌘" : ""}${shortcut.shift ? "⇧" : ""}${shortcut.alt ? "⌥" : ""}${key}`;
  }
  const parts: string[] = [];
  if (shortcut.mod) parts.push("Ctrl");
  if (shortcut.shift) parts.push("Shift");
  if (shortcut.alt) parts.push("Alt");
  parts.push(key);
  return parts.join("+");
}

/** Exact-modifier match. `mod` accepts either Cmd or Ctrl so one binding works cross-platform. */
export function matchShortcut(event: KeyboardEvent, shortcut: Shortcut): boolean {
  const mod = event.metaKey || event.ctrlKey;
  if (Boolean(shortcut.mod) !== mod) return false;
  if (Boolean(shortcut.shift) !== event.shiftKey) return false;
  if (Boolean(shortcut.alt) !== event.altKey) return false;
  return event.key.toLowerCase() === shortcut.key.toLowerCase();
}

// --- Native menu template (pure; the Tauri binding consumes this) -----------

export interface MenuItemTemplate {
  id: CommandId;
  title: string;
  accelerator?: string;
  enabled: boolean;
}

export interface MenuSectionTemplate {
  id: CommandSection;
  title: string;
  items: MenuItemTemplate[];
}

/**
 * Builds the native-menu template from the SAME resolved command list the palette renders. Every
 * command appears exactly once, under its section, carrying the registry's accelerator — so the
 * menu can never drift from the palette or the in-window shortcuts.
 */
export function buildMenuTemplate(commands: readonly Command[]): MenuSectionTemplate[] {
  return COMMAND_SECTIONS.map(({ id, title }) => ({
    id,
    title,
    items: commands
      .filter((command) => command.section === id)
      .map((command) => ({
        id: command.id,
        title: command.title,
        ...(command.shortcut === undefined
          ? {}
          : { accelerator: formatAccelerator(command.shortcut) }),
        enabled: command.enabled,
      })),
  }));
}
