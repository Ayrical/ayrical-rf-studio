import { describe, expect, it } from "vitest";
import {
  AUTO_DISMISS_MS,
  INITIAL_NOTICE_STATE,
  type NoticeState,
  noticeAutoDismisses,
  noticesReducer,
  splitCompoundMessage,
  unseenBadgeCount,
} from "./notifications";

function push(
  state: NoticeState,
  severity: Parameters<typeof noticeAutoDismisses>[0],
  message: string,
  now = 0,
): NoticeState {
  return noticesReducer(state, { type: "push", inputs: [{ severity, message }], now });
}

describe("notice severity policy", () => {
  it("keeps success and info as auto-dismissing, warning and error as persistent", () => {
    // This is the tier contract the whole feedback system rests on. If a warning
    // or error ever became auto-dismissing, a failure could vanish on its own.
    expect(noticeAutoDismisses("success")).toBe(true);
    expect(noticeAutoDismisses("info")).toBe(true);
    expect(noticeAutoDismisses("warning")).toBe(false);
    expect(noticeAutoDismisses("error")).toBe(false);
    expect(AUTO_DISMISS_MS.warning).toBeNull();
    expect(AUTO_DISMISS_MS.error).toBeNull();
  });
});

describe("notices reducer", () => {
  it("appends every distinct pushed notice — a success never displaces a pending error", () => {
    // The exact regression the queue exists to prevent: the old single overwritable
    // string let "recovery checkpoint failed" be replaced by a later "Saved".
    let state = push(INITIAL_NOTICE_STATE, "error", "Recovery checkpoint failed");
    state = push(state, "success", "Saved project file");
    expect(state.notices.map((notice) => notice.message)).toEqual([
      "Recovery checkpoint failed",
      "Saved project file",
    ]);
    expect(state.notices[0]?.severity).toBe("error");
  });

  it("coalesces byte-identical unresolved notices and re-badges the repeated event", () => {
    // Repeated delivery is still represented rather than swallowed, but one underlying problem
    // must remain one row and one badge instead of flooding both surfaces with duplicates.
    let state = push(INITIAL_NOTICE_STATE, "warning", "Automatic recovery is unavailable");
    const originalId = state.notices[0]?.id;
    state = noticesReducer(state, { type: "mark-all-seen" });
    state = push(state, "warning", "Automatic recovery is unavailable");
    state = push(state, "warning", "Automatic recovery is unavailable");

    expect(state.notices).toHaveLength(1);
    expect(state.notices[0]).toMatchObject({ id: originalId, repeatCount: 3, seen: false });
    expect(unseenBadgeCount(state.notices)).toBe(1);
    expect(state.nextSeq).toBe(2);
  });

  it("resolves a live-condition notice and treats a later recurrence as new", () => {
    // A condition ending is different from dedupe: it removes the live warning. If the condition
    // returns later, the new notice needs fresh identity, count, and unread state.
    const input = {
      severity: "warning" as const,
      message: "Automatic recovery is unavailable",
      condition: "storage-quota-exceeded",
    };
    let state = noticesReducer(INITIAL_NOTICE_STATE, { type: "push", inputs: [input], now: 0 });
    const firstId = state.notices[0]?.id;
    state = noticesReducer(state, {
      type: "resolve-condition",
      condition: "storage-quota-exceeded",
    });
    expect(state.notices).toHaveLength(0);

    state = noticesReducer(state, { type: "push", inputs: [input], now: 1 });
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0]).toMatchObject({ repeatCount: 1, seen: false });
    expect(state.notices[0]?.id).not.toBe(firstId);
  });

  it("refuses to expire a persistent notice even when an expire action fires", () => {
    // The timer path can only ever schedule success/info, but the reducer enforces
    // the invariant independently: an error is never removed by expiry.
    let state = push(INITIAL_NOTICE_STATE, "error", "Save failed");
    const errorId = state.notices[0]?.id ?? "";
    state = noticesReducer(state, { type: "expire", id: errorId });
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0]?.message).toBe("Save failed");
  });

  it("expires an auto-dismissing success notice", () => {
    let state = push(INITIAL_NOTICE_STATE, "success", "Saved");
    const id = state.notices[0]?.id ?? "";
    state = noticesReducer(state, { type: "expire", id });
    expect(state.notices).toHaveLength(0);
  });

  it("dismisses a specific notice by id and leaves the rest", () => {
    let state = push(INITIAL_NOTICE_STATE, "warning", "First");
    state = push(state, "error", "Second");
    const firstId = state.notices[0]?.id ?? "";
    state = noticesReducer(state, { type: "dismiss", id: firstId });
    expect(state.notices.map((notice) => notice.message)).toEqual(["Second"]);
  });

  it("badges only unseen warnings and errors, and clears on mark-all-seen", () => {
    let state = push(INITIAL_NOTICE_STATE, "success", "ok");
    state = push(state, "warning", "heads up");
    state = push(state, "error", "broke");
    expect(unseenBadgeCount(state.notices)).toBe(2);
    state = noticesReducer(state, { type: "mark-all-seen" });
    expect(unseenBadgeCount(state.notices)).toBe(0);
  });

  it("assigns stable, unique ids and sequence across pushes", () => {
    let state = push(INITIAL_NOTICE_STATE, "info", "a");
    state = push(state, "info", "b");
    const ids = state.notices.map((notice) => notice.id);
    expect(new Set(ids).size).toBe(2);
    expect(state.notices[1]?.seq).toBeGreaterThan(state.notices[0]?.seq ?? 0);
  });
});

describe("compound message splitting", () => {
  it("splits a 'did X but Y failed' string into its parts", () => {
    expect(
      splitCompoundMessage(
        "Saved project file demo.altx, but the recovery checkpoint could not be removed: locked",
      ),
    ).toEqual([
      "Saved project file demo.altx",
      "the recovery checkpoint could not be removed: locked",
    ]);
  });

  it("returns a single part for a simple message", () => {
    expect(splitCompoundMessage("Saved project file")).toEqual(["Saved project file"]);
  });
});
