import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { type ConfirmRequest, useConfirm } from "./useConfirm";

function Harness({ request }: { request: ConfirmRequest }) {
  const { confirm, confirmDialog } = useConfirm();
  const [outcome, setOutcome] = useState<string>("pending");
  return (
    <div>
      <button
        type="button"
        onClick={async () => setOutcome((await confirm(request)) ? "proceeded" : "kept")}
      >
        ask
      </button>
      <span data-testid="outcome">{outcome}</span>
      {confirmDialog}
    </div>
  );
}

const DISCARD_REQUEST: ConfirmRequest = {
  title: "Discard unsaved site 'North Ridge'?",
  confirmLabel: "Discard changes",
  cancelLabel: "Keep editing",
  tone: "danger",
};

describe("useConfirm decision dialogs", () => {
  it("focuses the safe choice by default so a discard is never the default action", async () => {
    const user = userEvent.setup();
    render(<Harness request={DISCARD_REQUEST} />);
    await user.click(screen.getByRole("button", { name: "ask" }));
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  });

  it("resolves false on Escape — the safe outcome, keeping the work", async () => {
    const user = userEvent.setup();
    render(<Harness request={DISCARD_REQUEST} />);
    await user.click(screen.getByRole("button", { name: "ask" }));
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("outcome")).toHaveTextContent("kept");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("resolves true only when the explicit proceed choice is clicked", async () => {
    const user = userEvent.setup();
    render(<Harness request={DISCARD_REQUEST} />);
    await user.click(screen.getByRole("button", { name: "ask" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByTestId("outcome")).toHaveTextContent("proceeded");
  });

  it("labels choices by outcome, never OK/Cancel", async () => {
    const user = userEvent.setup();
    render(<Harness request={DISCARD_REQUEST} />);
    await user.click(screen.getByRole("button", { name: "ask" }));
    expect(screen.queryByRole("button", { name: "OK" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: DISCARD_REQUEST.title })).toBeVisible();
  });
});
