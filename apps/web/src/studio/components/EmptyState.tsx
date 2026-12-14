import type { ReactNode } from "react";

export type EmptyStateSize = "page" | "panel" | "inline";

export interface EmptyStateProps {
  /** A lucide glyph, already sized by the caller. Never carries meaning alone. */
  icon?: ReactNode;
  /** What is absent, stated as a fact. Optional for `inline`, where the row IS the title. */
  title?: string;
  /** Why it is absent and what fills it. */
  body: ReactNode;
  /** The one thing to do next. Omit rather than invent a weak action. */
  action?: ReactNode;
  size?: EmptyStateSize;
  /** Extra class for placement (grid area, min-height) — never for type or colour. */
  className?: string;
  /** `status` when the emptiness is expected; `alert` when something failed. */
  role?: "status" | "alert";
}

/**
 * The one empty state (design review A9).
 *
 * Seventeen hand-rolled blocks used three paddings, three colours, and five type
 * sizes for the same idea, and eleven of them were a bare sentence with nowhere to
 * go. This carries the shape the OnboardingOverlay already proved — title, body,
 * one action — at three densities, because an inspector panel and a one-line
 * "no results" row inside a popover are not the same object:
 *
 *   page   — a whole surface has nothing on it (crash screen, blank workspace)
 *   panel  — a named region of a panel is empty (inspector, editor, chart)
 *   inline — a list inside a popover or drawer came back empty
 *
 * Every size sits at or above `--text-sm`, the token floor for anything a reader
 * must act on; the old blocks ran to `--text-xs` for warnings.
 */
export function EmptyState({
  icon,
  title,
  body,
  action,
  size = "panel",
  className,
  role,
}: EmptyStateProps) {
  return (
    <div
      className={`empty-block empty-block--${size}${className ? ` ${className}` : ""}`}
      {...(role ? { role } : {})}
    >
      {icon ? (
        <span className="empty-block__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {title ? <p className="empty-block__title">{title}</p> : null}
      <p className="empty-block__body">{body}</p>
      {action ? <div className="empty-block__action">{action}</div> : null}
    </div>
  );
}
