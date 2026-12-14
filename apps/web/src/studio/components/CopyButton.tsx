import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface CopyButtonProps {
  /** The exact text placed on the clipboard. */
  value: string;
  /** What is being copied, for the accessible label and the announcement. */
  label: string;
  /**
   * Render the label as visible text next to the glyph. Off by default (checksums and IDs sit
   * inline beside the value they copy); a primary action a non-technical user has to find needs
   * a readable label, not a glyph. The visible text is the accessible name, so the two cannot
   * drift apart.
   */
  showLabel?: boolean;
  className?: string;
}

type CopyStatus = "idle" | "copied" | "error";

/**
 * Real clipboard affordance (plan item 12) replacing the decorative Copy glyph.
 * Copies `value`, swaps to a check for confirmation, and announces the outcome via
 * a polite live region. Reused for checksums, IDs, and any copyable value.
 */
export function CopyButton({ value, label, showLabel = false, className }: CopyButtonProps) {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard?.writeText)
        throw new Error("Clipboard unavailable. Select the value and copy it manually.");
      await clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("error");
    }
    timer.current = setTimeout(() => setStatus("idle"), 2000);
  };

  const name = status === "copied" ? `Copied ${label}` : `Copy ${label}`;
  const announcement =
    status === "copied"
      ? `Copied ${label}`
      : status === "error"
        ? `Could not copy ${label}. Select the value and copy it manually.`
        : "";

  return (
    <button
      type="button"
      className={className ? `copy-button ${className}` : "copy-button"}
      data-status={status}
      aria-label={name}
      onClick={() => void copy()}
    >
      {status === "copied" ? (
        <Check size={12} aria-hidden="true" />
      ) : (
        <Copy size={12} aria-hidden="true" />
      )}
      {showLabel ? <span className="copy-button__label">{name}</span> : null}
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </button>
  );
}
