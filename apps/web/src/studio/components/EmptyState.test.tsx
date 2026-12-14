import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EmptyState } from "./EmptyState";

describe("EmptyState", () => {
  // The whole point of the shared block: an empty state names what is absent AND
  // what to do about it. The fourteen it replaces were mostly a bare sentence.
  it("renders title, body, and the next action together", () => {
    render(
      <EmptyState
        title="No link selected"
        body="Add or import sites, then use Plan link to create an RF path."
        action={<button type="button">Plan link</button>}
      />,
    );
    expect(screen.getByText("No link selected")).toBeTruthy();
    expect(screen.getByText(/use Plan link/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plan link" })).toBeTruthy();
  });

  // An inline list-empty row inside a popover has no room for a heading; the
  // component must not force one, and must not leave an empty heading behind.
  it("omits the title, icon, and action slots when they are not supplied", () => {
    const { container } = render(<EmptyState size="inline" body="No named revisions yet." />);
    expect(container.querySelector(".empty-block__title")).toBeNull();
    expect(container.querySelector(".empty-block__icon")).toBeNull();
    expect(container.querySelector(".empty-block__action")).toBeNull();
    expect(container.querySelector(".empty-block--inline")).not.toBeNull();
  });

  // Density is a class, never a per-caller font-size: that divergence is exactly
  // what produced three paddings and five type sizes for one idea.
  it("carries its density as a modifier class and defaults to panel", () => {
    const { container } = render(<EmptyState body="x" />);
    expect(container.querySelector(".empty-block--panel")).not.toBeNull();
  });

  // Decorative glyphs must never be announced; the title and body carry meaning.
  it("hides the icon from assistive technology", () => {
    const { container } = render(<EmptyState body="x" icon={<svg aria-label="ignored" />} />);
    expect(container.querySelector(".empty-block__icon")?.getAttribute("aria-hidden")).toBe("true");
  });

  // Failures must announce themselves; expected emptiness must not interrupt.
  it("announces only when the caller says the emptiness is a failure", () => {
    const { rerender } = render(<EmptyState body="Terrain acquisition failed." role="alert" />);
    expect(screen.getByRole("alert")).toBeTruthy();
    rerender(<EmptyState body="No transactions yet." />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
