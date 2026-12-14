import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "./CopyButton";

function setClipboard(value: { writeText: ReturnType<typeof vi.fn> } | undefined) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

afterEach(() => {
  vi.restoreAllMocks();
  setClipboard(undefined);
});

describe("CopyButton", () => {
  it("writes the exact value to the clipboard and confirms the copy", async () => {
    // The decorative Copy glyph did nothing; this proves the affordance is real.
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<CopyButton value="fnv1a64:abc123" label="checksum" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy checksum" }));
    expect(writeText).toHaveBeenCalledWith("fnv1a64:abc123");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copied checksum" })).toBeVisible(),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Copied checksum");
  });

  it("can show the label as visible text so a primary action is not a bare glyph", async () => {
    // The accessible name and the visible text come from the same string, so they cannot drift.
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<CopyButton value="prompt text" label="prompt" showLabel />);

    const button = screen.getByRole("button", { name: "Copy prompt" });
    expect(button).toHaveTextContent("Copy prompt");
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copied prompt" })).toHaveTextContent(
        "Copied prompt",
      ),
    );
  });

  it("announces a failure instead of a false success when the clipboard is unavailable", async () => {
    setClipboard(undefined);
    render(<CopyButton value="x" label="ID" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Could not copy ID. Select the value and copy it manually.",
      ),
    );
  });
});
