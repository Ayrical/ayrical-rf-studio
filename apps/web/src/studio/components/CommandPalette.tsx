import { CornerDownLeft, MapPin, Radio, Router, Search } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { type Command, formatShortcutHint, isMacPlatform } from "../domain/commands";
import { fuzzyMatch } from "../domain/fuzzy";
import { EmptyState } from "./EmptyState";
import { useFocusTrap } from "./useFocusTrap";

export interface PaletteJumpTarget {
  id: string;
  kind: "site" | "link" | "device";
  label: string;
  sublabel?: string;
}

interface CommandPaletteProps {
  open: boolean;
  commands: readonly Command[];
  jumpTargets: readonly PaletteJumpTarget[];
  recentCommandIds: readonly string[];
  onRunCommand: (command: Command) => void;
  onJump: (target: PaletteJumpTarget) => void;
  onClose: () => void;
}

type PaletteItem =
  | { key: string; type: "command"; command: Command; selectable: boolean }
  | { key: string; type: "jump"; target: PaletteJumpTarget; selectable: true };

function scoreCommand(query: string, command: Command): number | null {
  const title = fuzzyMatch(query, command.title);
  if (title.matched) return title.score + 5;
  let best: number | null = null;
  for (const keyword of command.keywords) {
    const match = fuzzyMatch(query, keyword);
    if (match.matched) best = Math.max(best ?? 0, match.score);
  }
  return best;
}

const KIND_ICON = { site: MapPin, link: Radio, device: Router } as const;
const KIND_LABEL = { site: "Site", link: "Link", device: "Device" } as const;

export function CommandPalette({
  open,
  commands,
  jumpTargets,
  recentCommandIds,
  onRunCommand,
  onJump,
  onClose,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string>();
  const { containerRef: dialogRef } = useFocusTrap<HTMLDivElement>({
    active: open,
    onEscape: onClose,
  });
  const listId = useId();
  const mac = isMacPlatform();

  useEffect(() => {
    if (!open) return;
    setQuery("");
  }, [open]);

  const actionsOnly = query.trimStart().startsWith(">");
  const effectiveQuery = actionsOnly ? query.trimStart().slice(1).trim() : query.trim();

  const { commandItems, jumpItems } = useMemo(() => {
    const scored = commands
      .map((command) => ({ command, score: scoreCommand(effectiveQuery, command) }))
      .filter((entry): entry is { command: Command; score: number } => entry.score !== null);
    if (effectiveQuery.length === 0 && recentCommandIds.length > 0) {
      const rank = new Map(recentCommandIds.map((id, index) => [id, index]));
      scored.sort((a, b) => {
        const ra = rank.get(a.command.id) ?? Number.POSITIVE_INFINITY;
        const rb = rank.get(b.command.id) ?? Number.POSITIVE_INFINITY;
        return ra - rb;
      });
    } else {
      scored.sort((a, b) => b.score - a.score);
    }
    const commandItems: PaletteItem[] = scored.map(({ command }) => ({
      key: `command:${command.id}`,
      type: "command",
      command,
      selectable: command.enabled,
    }));

    const jumpItems: PaletteItem[] =
      actionsOnly || effectiveQuery.length === 0
        ? []
        : jumpTargets
            .map((target) => ({
              target,
              score: Math.max(
                fuzzyMatch(effectiveQuery, target.label).score,
                target.sublabel ? fuzzyMatch(effectiveQuery, target.sublabel).score : 0,
              ),
              matched:
                fuzzyMatch(effectiveQuery, target.label).matched ||
                (target.sublabel ? fuzzyMatch(effectiveQuery, target.sublabel).matched : false),
            }))
            .filter((entry) => entry.matched)
            .sort((a, b) => b.score - a.score)
            .slice(0, 8)
            .map(({ target }) => ({
              key: `jump:${target.kind}:${target.id}`,
              type: "jump" as const,
              target,
              selectable: true as const,
            }));

    return { commandItems, jumpItems };
  }, [actionsOnly, commands, effectiveQuery, jumpTargets, recentCommandIds]);

  const selectableKeys = useMemo(
    () => [...commandItems, ...jumpItems].filter((item) => item.selectable).map((item) => item.key),
    [commandItems, jumpItems],
  );

  // Keep the active row valid as the filtered list changes.
  useEffect(() => {
    if (selectableKeys.length === 0) {
      setActiveKey(undefined);
    } else if (!activeKey || !selectableKeys.includes(activeKey)) {
      setActiveKey(selectableKeys[0]);
    }
  }, [activeKey, selectableKeys]);

  if (!open) return null;

  const activate = (key: string | undefined) => {
    if (!key) return;
    const item = [...commandItems, ...jumpItems].find((candidate) => candidate.key === key);
    if (!item) return;
    if (item.type === "command") {
      if (!item.command.enabled) return;
      onRunCommand(item.command);
    } else {
      onJump(item.target);
    }
  };

  const move = (delta: number) => {
    if (selectableKeys.length === 0) return;
    const index = activeKey ? selectableKeys.indexOf(activeKey) : -1;
    const next = (index + delta + selectableKeys.length) % selectableKeys.length;
    setActiveKey(selectableKeys[next]);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      activate(activeKey);
    }
  };

  const renderCommandRow = (item: Extract<PaletteItem, { type: "command" }>) => {
    const { command } = item;
    const active = command.enabled && item.key === activeKey;
    return (
      <button
        key={item.key}
        id={`${listId}-${item.key}`}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={active}
        aria-disabled={!command.enabled}
        className={`command-palette__row${active ? " command-palette__row--active" : ""}${command.enabled ? "" : " command-palette__row--disabled"}`}
        onMouseEnter={() => command.enabled && setActiveKey(item.key)}
        onClick={() => activate(item.key)}
      >
        <span className="command-palette__label">{command.title}</span>
        {command.shortcut ? (
          <kbd className="command-palette__hint">{formatShortcutHint(command.shortcut, mac)}</kbd>
        ) : null}
      </button>
    );
  };

  const renderJumpRow = (item: Extract<PaletteItem, { type: "jump" }>) => {
    const { target } = item;
    const active = item.key === activeKey;
    const Icon = KIND_ICON[target.kind];
    return (
      <button
        key={item.key}
        id={`${listId}-${item.key}`}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={active}
        className={`command-palette__row${active ? " command-palette__row--active" : ""}`}
        onMouseEnter={() => setActiveKey(item.key)}
        onClick={() => activate(item.key)}
      >
        <Icon size={14} aria-hidden="true" className="command-palette__row-icon" />
        <span className="command-palette__label">{target.label}</span>
        {target.sublabel ? (
          <span className="command-palette__sublabel numeric">{target.sublabel}</span>
        ) : null}
        <span className="command-palette__kind">{KIND_LABEL[target.kind]}</span>
      </button>
    );
  };

  const empty = commandItems.length === 0 && jumpItems.length === 0;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside scrim; Escape dismisses for keyboard users.
    <div className="command-palette-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <label className="command-palette__search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Run a command or jump to a record</span>
          <input
            data-autofocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeKey ? `${listId}-${activeKey}` : undefined}
            placeholder="Run a command, or type > for actions only…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd className="command-palette__hint">Esc</kbd>
        </label>
        {empty ? (
          <EmptyState
            size="inline"
            body={<>No commands or records match “{effectiveQuery}”.</>}
            role="status"
          />
        ) : (
          <div className="command-palette__list" role="listbox" id={listId} aria-label="Results">
            {commandItems.length > 0 ? (
              <p className="command-palette__group">
                {effectiveQuery.length === 0 && recentCommandIds.length > 0
                  ? "Recent & actions"
                  : "Actions"}
              </p>
            ) : null}
            {commandItems.map((item) => (item.type === "command" ? renderCommandRow(item) : null))}
            {jumpItems.length > 0 ? <p className="command-palette__group">Jump to</p> : null}
            {jumpItems.map((item) => (item.type === "jump" ? renderJumpRow(item) : null))}
          </div>
        )}
        <footer className="command-palette__footer">
          <span>
            <CornerDownLeft size={12} aria-hidden="true" /> select
          </span>
          <span>↑↓ navigate</span>
          <span>&gt; actions only</span>
        </footer>
      </div>
    </div>
  );
}
