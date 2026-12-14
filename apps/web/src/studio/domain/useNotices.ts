import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import {
  AUTO_DISMISS_MS,
  INITIAL_NOTICE_STATE,
  type Notice,
  type NoticeInput,
  noticeAutoDismisses,
  noticesReducer,
  unseenBadgeCount,
} from "./notifications";

export interface NoticesApi {
  notices: Notice[];
  /** Push one outcome, or several at once (compound "did X but Y failed" outcomes). */
  notify: (input: NoticeInput | readonly NoticeInput[]) => void;
  dismiss: (id: string) => void;
  resolveCondition: (condition: string) => void;
  markAllSeen: () => void;
  /** Unseen warnings + errors — drives the bell badge. */
  unseenCount: number;
}

/**
 * Reducer-backed notice queue with per-severity auto-dismiss timers. success/info
 * self-expire; warning/error persist until the user dismisses them. `notify` and
 * the mutators are referentially stable so App's callbacks do not churn.
 */
export function useNotices(): NoticesApi {
  const [state, dispatch] = useReducer(noticesReducer, INITIAL_NOTICE_STATE);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const notify = useCallback((input: NoticeInput | readonly NoticeInput[]) => {
    const inputs = Array.isArray(input) ? input : [input as NoticeInput];
    if (inputs.length === 0) return;
    dispatch({ type: "push", inputs, now: Date.now() });
  }, []);

  const dismiss = useCallback((id: string) => dispatch({ type: "dismiss", id }), []);
  const resolveCondition = useCallback(
    (condition: string) => dispatch({ type: "resolve-condition", condition }),
    [],
  );
  const markAllSeen = useCallback(() => dispatch({ type: "mark-all-seen" }), []);

  useEffect(() => {
    const scheduled = timers.current;
    for (const notice of state.notices) {
      if (!noticeAutoDismisses(notice.severity) || scheduled.has(notice.id)) continue;
      const delay = AUTO_DISMISS_MS[notice.severity];
      if (delay === null) continue;
      const handle = setTimeout(() => {
        scheduled.delete(notice.id);
        dispatch({ type: "expire", id: notice.id });
      }, delay);
      scheduled.set(notice.id, handle);
    }
    // Drop timers whose notice was dismissed before it expired.
    for (const [id, handle] of scheduled) {
      if (!state.notices.some((notice) => notice.id === id)) {
        clearTimeout(handle);
        scheduled.delete(id);
      }
    }
  }, [state.notices]);

  useEffect(() => {
    const scheduled = timers.current;
    return () => {
      for (const handle of scheduled.values()) clearTimeout(handle);
      scheduled.clear();
    };
  }, []);

  return useMemo(
    () => ({
      notices: state.notices,
      notify,
      dismiss,
      resolveCondition,
      markAllSeen,
      unseenCount: unseenBadgeCount(state.notices),
    }),
    [state.notices, notify, dismiss, resolveCondition, markAllSeen],
  );
}
