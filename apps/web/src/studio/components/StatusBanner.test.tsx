import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusBanner } from "./StatusBanner";

describe("StatusBanner", () => {
  it("does not repeat the severity word when it is already the label", () => {
    render(<StatusBanner status="neutral" label="Preliminary" />);

    expect(screen.getByRole("status")).toHaveAccessibleName("");
    expect(screen.getByRole("status")).toHaveTextContent("Preliminary");
    expect(screen.getByRole("status")).not.toHaveTextContent("Preliminary: Preliminary");
  });
});
