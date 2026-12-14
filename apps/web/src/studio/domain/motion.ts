/*
 * Motion vocabulary — the single JS-side reduced-motion guard (item 22).
 *
 * CSS carries the vocabulary (durations/easings in tokens.css, applied through
 * primitives + the global `prefers-reduced-motion` block). This module is the
 * one place JS-driven motion consults that preference, so any duration the app
 * hands to the DOM collapses to zero when the user asks for reduced motion —
 * exactly like the CSS path, from one tested helper.
 */

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** True when the user (or OS) has requested reduced motion. Safe outside a DOM. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * Resolve a motion duration (ms). Returns 0 under reduced motion so callers can
 * pass the result straight to a transition/animation and get an instant result.
 * `reduced` is injectable for testing; it defaults to the live preference.
 */
export function resolveMotionDuration(
  ms: number,
  reduced: boolean = prefersReducedMotion(),
): number {
  if (reduced) return 0;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}
