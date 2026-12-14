import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Notice } from "../domain/notifications";
import { ToastQueue } from "./ToastQueue";

function notice(partial: Partial<Notice> & Pick<Notice, "severity" | "message">): Notice {
  return {
    id: `notice:${partial.message}`,
    seq: 1,
    seen: false,
    createdAt: 0,
    repeatCount: 1,
    ...partial,
  };
}

describe("ToastQueue", () => {
  it("announces errors assertively via role=alert and other outcomes politely", () => {
    // The severity split is the accessibility contract: an error interrupts, a
    // success does not — but neither is silently dropped.
    render(
      <ToastQueue
        notices={[
          notice({ severity: "error", message: "Save failed" }),
          notice({ severity: "success", message: "Saved" }),
        ]}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Save failed");
    expect(screen.getByText("Saved").closest(".toast")).toHaveAttribute("role", "status");
  });

  it("dismisses the specific notice the user closes", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <ToastQueue
        notices={[notice({ severity: "warning", message: "Heads up", id: "notice:w" })]}
        onDismiss={onDismiss}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Dismiss warning" }));
    expect(onDismiss).toHaveBeenCalledWith("notice:w");
  });

  it("surfaces a repeat count and inline recovery actions", async () => {
    // Coalescing cannot hide frequency, and quota recovery must be possible directly from the
    // warning instead of sending the user to an unrelated export workflow.
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(
      <ToastQueue
        notices={[
          notice({
            severity: "warning",
            message: "Unsaved work could be lost.",
            repeatCount: 4,
            actions: [
              { id: "save-project", label: "Save project" },
              { id: "save-project-as", label: "Save as…" },
            ],
          }),
        ]}
        onDismiss={vi.fn()}
        onAction={onAction}
      />,
    );

    expect(screen.getByText("Repeated 4 times")).toHaveClass("visually-hidden");
    expect(screen.getByText("×4")).toHaveAttribute("aria-hidden", "true");
    await user.click(screen.getByRole("button", { name: "Save project" }));
    await user.click(screen.getByRole("button", { name: "Save as…" }));
    expect(onAction).toHaveBeenNthCalledWith(1, "save-project");
    expect(onAction).toHaveBeenNthCalledWith(2, "save-project-as");
  });
});
