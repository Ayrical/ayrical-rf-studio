import { useEffect, useRef } from "react";
import { type Command, matchShortcut } from "./commands";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

/**
 * In-window keyboard shortcuts — the browser-mode fallback for the command registry (native menus
 * own accelerators inside Tauri). Commands flagged `disableInTextInput` (Undo/Redo) yield to the
 * browser's native edit shortcut when a text field is focused, so typing is never hijacked. A
 * disabled command still swallows its chord (no surprise browser default), but does nothing.
 */
export function useCommandShortcuts(commands: readonly Command[]): void {
  const commandsRef = useRef(commands);
  commandsRef.current = commands;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const editable = isEditableTarget(event.target);
      for (const command of commandsRef.current) {
        if (!command.shortcut || !matchShortcut(event, command.shortcut)) continue;
        if (editable && command.disableInTextInput) return; // let the field's native shortcut win
        event.preventDefault();
        if (command.enabled) command.run();
        return;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
}
