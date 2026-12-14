/*
 * Severity-tiered notice model — the app's single outcome channel.
 * ================================================================
 * Replaces the single overwritable `notice` string in App. That string let a
 * "recovery checkpoint failed" message be silently replaced by a later "Saved",
 * so a real failure vanished. The rules below make that structurally impossible:
 *
 *   - Every distinct outcome is its own Notice; pushing one NEVER drops another.
 *   - Byte-identical repeats increment the unresolved row's visible count.
 *   - success / info auto-dismiss (role=status, polite).
 *   - warning persists until dismissed or its explicitly modelled condition resolves.
 *   - error persists, uses role=alert, and is never auto-expired — a later
 *     success cannot erase it.
 *   - Compound "did X but Y failed" outcomes are pushed as SEPARATE notices
 *     (a success + an error), so the failure survives on its own.
 *
 * The reducer is pure so these guarantees are unit-testable without React/timers.
 */

export type NoticeSeverity = "success" | "info" | "warning" | "error";

export interface NoticeInlineAction {
  id: string;
  label: string;
}

export interface NoticeInput {
  severity: NoticeSeverity;
  message: string;
  /** Identifies a live condition so its notice can be removed when the condition resolves. */
  condition?: string;
  actions?: readonly NoticeInlineAction[];
}

export interface Notice extends NoticeInput {
  id: string;
  /** Monotonic sequence for stable ordering and stable React keys. */
  seq: number;
  /** True once the user has opened the notification center or dismissed it. */
  seen: boolean;
  createdAt: number;
  /** Number of byte-identical events represented by this unresolved row. */
  repeatCount: number;
}

/** Auto-dismiss delay per severity; `null` means the notice persists. */
export const AUTO_DISMISS_MS: Record<NoticeSeverity, number | null> = {
  success: 6000,
  info: 6000,
  warning: null,
  error: null,
};

/** Severities that count toward the bell badge (the crash-safety net's health). */
export const BADGED_SEVERITIES: ReadonlySet<NoticeSeverity> = new Set(["warning", "error"]);

export function noticeAutoDismisses(severity: NoticeSeverity): boolean {
  return AUTO_DISMISS_MS[severity] !== null;
}

export interface NoticeState {
  notices: Notice[];
  nextSeq: number;
}

export const INITIAL_NOTICE_STATE: NoticeState = { notices: [], nextSeq: 1 };

export type NoticeAction =
  | { type: "push"; inputs: readonly NoticeInput[]; now: number }
  | { type: "dismiss"; id: string }
  | { type: "resolve-condition"; condition: string }
  | { type: "mark-all-seen" }
  | { type: "expire"; id: string };

function makeId(seq: number): string {
  return `notice:${seq}`;
}

function sameInlineActions(
  left: readonly NoticeInlineAction[] | undefined,
  right: readonly NoticeInlineAction[] | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every(
    (action, index) => action.id === right[index]?.id && action.label === right[index]?.label,
  );
}

function matchesInput(notice: Notice, input: NoticeInput): boolean {
  return (
    notice.severity === input.severity &&
    notice.message === input.message &&
    notice.condition === input.condition &&
    sameInlineActions(notice.actions, input.actions)
  );
}

export function noticesReducer(state: NoticeState, action: NoticeAction): NoticeState {
  switch (action.type) {
    case "push": {
      if (action.inputs.length === 0) return state;
      let seq = state.nextSeq;
      const notices = [...state.notices];
      for (const input of action.inputs) {
        const existingIndex = notices.findIndex((notice) => matchesInput(notice, input));
        if (existingIndex >= 0) {
          const existing = notices[existingIndex];
          if (existing) {
            notices[existingIndex] = {
              ...existing,
              seen: false,
              repeatCount: existing.repeatCount + 1,
            };
          }
          continue;
        }
        const notice: Notice = {
          id: makeId(seq),
          seq,
          severity: input.severity,
          message: input.message,
          seen: false,
          createdAt: action.now,
          repeatCount: 1,
          ...(input.condition === undefined ? {} : { condition: input.condition }),
          ...(input.actions === undefined ? {} : { actions: input.actions }),
        };
        seq += 1;
        notices.push(notice);
      }
      // Append only across distinct outcomes: an incoming success can never displace a pending
      // error. Exact repeats remain visible as a count on the unresolved row instead of noise.
      return { notices, nextSeq: seq };
    }
    case "dismiss":
      return {
        ...state,
        notices: state.notices.filter((notice) => notice.id !== action.id),
      };
    case "resolve-condition": {
      const notices = state.notices.filter((notice) => notice.condition !== action.condition);
      return notices.length === state.notices.length ? state : { ...state, notices };
    }
    case "expire": {
      // Timers may fire for a notice whose severity persists (severity is fixed at
      // push, but this guard means an expire action can never remove a warning or
      // error even if one is somehow scheduled). This is the core anti-regression.
      const target = state.notices.find((notice) => notice.id === action.id);
      if (!target || !noticeAutoDismisses(target.severity)) return state;
      return {
        ...state,
        notices: state.notices.filter((notice) => notice.id !== action.id),
      };
    }
    case "mark-all-seen": {
      if (state.notices.every((notice) => notice.seen)) return state;
      return {
        ...state,
        notices: state.notices.map((notice) => (notice.seen ? notice : { ...notice, seen: true })),
      };
    }
  }
}

/** Notices that badge the bell: unseen warnings and errors. */
export function unseenBadgeCount(notices: readonly Notice[]): number {
  return notices.filter((notice) => !notice.seen && BADGED_SEVERITIES.has(notice.severity)).length;
}

/**
 * Splits a legacy compound outcome string into its constituent notices. The old
 * code built strings like "Saved X, but recovery refresh failed: Y". Callers that
 * already know both halves should push two typed notices directly; this helper is
 * for the few places that only have the assembled string.
 */
export function splitCompoundMessage(message: string): string[] {
  return message
    .split(/,?\s+but\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}
