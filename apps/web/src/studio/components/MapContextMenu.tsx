import { useEffect, useRef } from "react";

export interface MapContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly onSelect: () => void;
  readonly danger?: boolean;
}

interface MapContextMenuProps {
  readonly x: number;
  readonly y: number;
  readonly heading: string;
  readonly items: readonly MapContextMenuItem[];
  readonly onClose: () => void;
}

/**
 * Accessible right-click / menu-key context menu for the map. `role="menu"` with
 * arrow-key roving focus and Escape-to-close, so keyboard users reach the same
 * actions the pointer does. Positioned at the event point; the caller clamps it
 * to the viewport.
 */
export function MapContextMenu({ x, y, heading, items, onClose }: MapContextMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    listRef.current?.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (listRef.current && !listRef.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [onClose]);

  const focusByOffset = (offset: number) => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']") ?? [],
    );
    if (buttons.length === 0) return;
    const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = (activeIndex + offset + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  };

  return (
    <div
      ref={listRef}
      className="map-context-menu"
      role="menu"
      aria-label={heading}
      style={{ left: x, top: y }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          focusByOffset(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          focusByOffset(-1);
        }
      }}
    >
      <span className="map-context-menu__heading">{heading}</span>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={item.danger ? "map-context-menu__item is-danger" : "map-context-menu__item"}
          onClick={() => {
            item.onSelect();
            onClose();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
