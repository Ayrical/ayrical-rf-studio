import {
  BadgeCheck,
  CircleDot,
  History,
  Info,
  type LucideIcon,
  OctagonAlert,
  TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";

/**
 * Severity vocabulary shared by every status surface (item 03).
 *
 * Non-negotiable rule, enforced structurally here rather than socially: status is
 * NEVER encoded by colour alone. `StatusBanner` and `StatusPill` always render the
 * severity ICON plus a text LABEL, so the state survives greyscale, colour-blind
 * vision, and a monochrome print (WCAG 1.4.1). The five product families map to the
 * `--status-*` token triplets; `neutral` is the un-tinted "nothing asserted yet"
 * baseline (e.g. a preliminary geodesic-only link) and deliberately does NOT reuse
 * the interaction accent, which now means selection/focus, not health.
 */
export type Severity = "ok" | "warn" | "danger" | "stale" | "info" | "neutral";

interface SeverityMeta {
  readonly icon: LucideIcon;
  /** The severity in words — read out alongside the label so meaning never rides on hue. */
  readonly word: string;
}

const SEVERITY_META: Record<Severity, SeverityMeta> = {
  ok: { icon: BadgeCheck, word: "OK" },
  warn: { icon: TriangleAlert, word: "Warning" },
  danger: { icon: OctagonAlert, word: "Critical" },
  stale: { icon: History, word: "Stale" },
  info: { icon: Info, word: "Info" },
  neutral: { icon: CircleDot, word: "Preliminary" },
};

interface StatusBannerProps {
  status: Severity;
  /** The bold state line — the plain-language claim, e.g. "Terrain verified · LOS clear". */
  label: string;
  /** Supporting detail; kept at body size (item 02: a disclosure is body content, not fine print). */
  detail?: ReactNode;
  /** Optional single action (e.g. Recalculate) bound to real state, never decorative. */
  action?: { readonly label: string; readonly onClick: () => void };
  /**
   * ARIA role. `status` for polite ambient states; `alert` for danger/stale that the
   * user must not miss. Defaults are derived from severity but can be overridden.
   */
  role?: "status" | "alert";
}

function defaultRole(status: Severity): "status" | "alert" {
  return status === "danger" || status === "stale" ? "alert" : "status";
}

export function StatusBanner({ status, label, detail, action, role }: StatusBannerProps) {
  const { icon: Icon, word } = SEVERITY_META[status];
  const announcesSeverity = word.localeCompare(label, undefined, { sensitivity: "accent" }) !== 0;
  return (
    <div className={`status-banner status-banner--${status}`} role={role ?? defaultRole(status)}>
      <Icon size={17} className="status-banner__icon" aria-hidden="true" />
      <div className="status-banner__body">
        <strong className="status-banner__label">
          {announcesSeverity ? <span className="visually-hidden">{word}: </span> : null}
          {label}
        </strong>
        {detail ? <span className="status-banner__detail">{detail}</span> : null}
      </div>
      {action ? (
        <button type="button" className="status-banner__action" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

interface StatusPillProps {
  status: Severity;
  label: string;
  /** `role=status` makes the pill an ambient live region where the plan calls for it. */
  role?: "status";
  className?: string;
}

/**
 * Inline status chip. Reuses the `.pill` primitive; renders the severity icon + a
 * text label so, like the banner, it is never colour-alone. `neutral` falls back to
 * the base pill (no semantic tint).
 */
export function StatusPill({ status, label, role, className }: StatusPillProps) {
  const { icon: Icon, word } = SEVERITY_META[status];
  const dataStatus = status === "neutral" ? undefined : status;
  return (
    <span
      className={className ? `pill ${className}` : "pill"}
      {...(dataStatus ? { "data-status": dataStatus } : {})}
      {...(role ? { role } : {})}
    >
      <Icon size={12} aria-hidden="true" />
      <span className="visually-hidden">{word}: </span>
      {label}
    </span>
  );
}
