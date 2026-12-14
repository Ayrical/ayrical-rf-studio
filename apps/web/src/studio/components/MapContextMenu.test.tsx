import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MapContextMenu } from "./MapContextMenu";

describe("MapContextMenu", () => {
  it("restores focus to the invoking map control after Escape", async () => {
    const user = userEvent.setup();
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();
    const view = render(
      <MapContextMenu
        x={20}
        y={30}
        heading="Site actions"
        items={[{ id: "edit", label: "Edit site", onSelect: vi.fn() }]}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole("menuitem", { name: "Edit site" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();

    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
