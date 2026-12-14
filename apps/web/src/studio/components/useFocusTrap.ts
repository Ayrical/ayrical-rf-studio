import { type RefObject, useCallback, useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableWithin(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => element.offsetParent !== null || element === document.activeElement,
  );
}

export interface FocusTrapOptions {
  active: boolean;
  /** Invoked on Escape. The dialog decides what Escape means (usually the safe choice). */
  onEscape?: () => void;
}

export interface FocusTrap<T extends HTMLElement> {
  /** Attach to the dialog container. */
  containerRef: RefObject<T | null>;
  /**
   * Return focus to the control that opened the trap. Idempotent for one activation, and
   * called by the teardown as well, so a dialog can restore eagerly from an explicit
   * close button without the teardown then firing a second, competing restoration. Every
   * close path therefore shares one restoration, which is what an assistive technology
   * needs: it hears the same single focus change whichever way the dialog was closed.
   */
  restoreFocus: () => void;
}

/**
 * Single focus-trap primitive replacing the per-component hand-rolled traps. While
 * active it: moves focus into the container (honoring a `[data-autofocus]` element),
 * cycles Tab/Shift+Tab within it, routes Escape to `onEscape`, and restores focus to
 * the previously-focused element on teardown. Attach the returned ref to the dialog.
 */
export function useFocusTrap<T extends HTMLElement = HTMLElement>({
  active,
  onEscape,
}: FocusTrapOptions): FocusTrap<T> {
  const containerRef = useRef<T | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoredRef = useRef(true);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  const restoreFocus = useCallback(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    openerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    restoredRef.current = false;

    const initial =
      container?.querySelector<HTMLElement>("[data-autofocus]") ??
      focusableWithin(container)[0] ??
      container;
    // The container first, then the control inside it. Landing straight on the control
    // announces the control and nothing about the task: Orca speaks the focused entry's
    // label, value and required state but never the dialog's name or description. The
    // container is what carries aria-labelledby/aria-describedby, so it has to be a focus
    // stop of its own for the task to be announced. A container without tabindex="-1" is
    // not focusable and this is a no-op, leaving such dialogs exactly as they were.
    if (container && container !== initial) container.focus();
    initial?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onEscapeRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableWithin(container);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      const activeElement = document.activeElement;
      if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (activeElement instanceof HTMLElement && !container?.contains(activeElement)) {
        // Focus escaped the trap (e.g. programmatic move); pull it back.
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      restoreFocus();
    };
  }, [active, restoreFocus]);

  return { containerRef, restoreFocus };
}
