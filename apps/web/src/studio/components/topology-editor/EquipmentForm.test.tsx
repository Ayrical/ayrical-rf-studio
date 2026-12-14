import type { ProjectEquipmentBinding } from "@ayrical-rf/project-core";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DEMO_5_PRODUCT_ID, equipmentBinding } from "../../test/bomFixtures";
import { EquipmentForm } from "./EquipmentForm";

/**
 * The equipment binding is where a planner turns a catalog product into an
 * orderable configuration. These tests hold the two properties that make that
 * configuration trustworthy: the values a planner chooses are the values that get
 * stored, and canonical hertz never leaks into or out of the entry field.
 */

async function fillIdentity(user: ReturnType<typeof userEvent.setup>) {
  await user.clear(screen.getByLabelText("Catalog record ID"));
  await user.type(screen.getByLabelText("Catalog record ID"), DEMO_5_PRODUCT_ID);
  await user.type(screen.getByLabelText("Manufacturer ID or name"), "Example Radio");
  await user.type(screen.getByLabelText("Model"), "Demo 5");
  await user.type(screen.getByLabelText("Project display name"), "Ridge radio");
  await user.type(screen.getByLabelText("Source title"), "Synthetic radio example");
}

function lastSubmission(onSubmit: ReturnType<typeof vi.fn>): ProjectEquipmentBinding {
  const call = onSubmit.mock.calls.at(-1);
  if (!call) throw new Error("the form never submitted");
  return call[0] as ProjectEquipmentBinding;
}

describe("equipment bill-of-materials configuration", () => {
  /**
   * Topology and antenna choice are the two inputs that most change which parts get
   * ordered, so they are the ones on the everyday path. If either were stored wrong,
   * the resolved BOM would name the wrong radio SKU while looking perfectly plausible.
   */
  it("stores the chosen topology and antenna against the pinned product", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EquipmentForm entityId="equipment:new" onSubmit={onSubmit} />);

    await fillIdentity(user);
    await user.selectOptions(screen.getByLabelText("Topology"), "1+0");
    await user.selectOptions(screen.getByLabelText("Antenna"), "integrated");
    await user.click(screen.getByRole("button", { name: /Create equipment binding/ }));

    const submitted = lastSubmission(onSubmit);
    expect(submitted.configuration).toEqual({
      // project-core rejects a configuration whose productId differs from the pin, so
      // the product is derived from the record, never typed a second time.
      productId: DEMO_5_PRODUCT_ID,
      topology: "1+0",
      antennaSelection: "integrated",
    });
    expect(submitted.catalogPin.recordId).toBe(DEMO_5_PRODUCT_ID);
  });

  /**
   * A configuration carrying only a productId would read as "configured" while
   * resolving to nothing. Absent is the honest state, and the BOM panel has copy for
   * it; a hollow configuration would defeat that.
   */
  it("writes no configuration at all when the planner chose nothing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EquipmentForm entityId="equipment:new" onSubmit={onSubmit} />);

    await fillIdentity(user);
    await user.click(screen.getByRole("button", { name: /Create equipment binding/ }));

    expect(lastSubmission(onSubmit).configuration).toBeUndefined();
  });

  /**
   * The stored unit is hertz and the read/entry unit is gigahertz. A drift anywhere in
   * that round trip changes a pinned catalog frequency, so the test asserts both
   * directions: 11 GHz in stores exactly 11000000000, and a record holding
   * 11000000000 shows "11" with GHz selected — never the raw hertz.
   */
  it("round-trips 11 GHz to canonical hertz and back into the field", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EquipmentForm entityId="equipment:new" onSubmit={onSubmit} />);

    await fillIdentity(user);
    await user.click(screen.getByRole("button", { name: /^Advanced/ }));
    await user.type(screen.getByLabelText("Centre frequency"), "11");
    await user.selectOptions(screen.getByLabelText("Centre frequency unit"), "GHz");
    await user.type(screen.getByLabelText("Channel width (MHz)"), "40");
    await user.click(screen.getByRole("button", { name: /Create equipment binding/ }));

    const submitted = lastSubmission(onSubmit);
    expect(submitted.configuration?.centerFrequencyHz).toBe(11_000_000_000);
    expect(submitted.configuration?.channelWidthHz).toBe(40_000_000);

    // Re-open the saved record: the field must show the number that was typed.
    const existing = equipmentBinding({
      productId: DEMO_5_PRODUCT_ID,
      centerFrequencyHz: 11_000_000_000,
      channelWidthHz: 40_000_000,
    });
    render(<EquipmentForm entityId={existing.id} existing={existing} onSubmit={vi.fn()} />);
    const reopened = screen.getAllByLabelText("Centre frequency").at(-1);
    expect(reopened).toHaveValue("11");
    expect(screen.getAllByLabelText("Centre frequency unit").at(-1)).toHaveValue("GHz");
    expect(screen.getAllByLabelText("Channel width (MHz)").at(-1)).toHaveValue("40");
  });

  /**
   * A unit selector that could be quietly wrong is worse than no selector. Typing the
   * unit is the planner stating it outright, and that statement wins.
   */
  it("honours a typed MHz suffix over the GHz selector", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EquipmentForm entityId="equipment:new" onSubmit={onSubmit} />);

    await fillIdentity(user);
    await user.click(screen.getByRole("button", { name: /^Advanced/ }));
    await user.type(screen.getByLabelText("Centre frequency"), "5800 MHz");
    await user.click(screen.getByRole("button", { name: /Create equipment binding/ }));

    expect(lastSubmission(onSubmit).configuration?.centerFrequencyHz).toBe(5_800_000_000);
  });

  it("blocks submit and explains a frequency that is not a number", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EquipmentForm entityId="equipment:new" onSubmit={onSubmit} />);

    await fillIdentity(user);
    await user.click(screen.getByRole("button", { name: /^Advanced/ }));
    await user.type(screen.getByLabelText("Centre frequency"), "eleven");
    await user.click(screen.getByRole("button", { name: /Create equipment binding/ }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/Centre frequency must be a number/)).toBeVisible();
    // The caret has to land on the field to fix, matching every other entity form.
    expect(screen.getByLabelText("Centre frequency")).toHaveFocus();
  });

  it("says whether the loaded catalog can resolve anything for this product", async () => {
    const user = userEvent.setup();
    render(<EquipmentForm entityId="equipment:new" onSubmit={vi.fn()} />);

    expect(screen.getByText(/No synthetic bill-of-materials rules match/)).toBeVisible();
    await user.clear(screen.getByLabelText("Catalog record ID"));
    await user.type(screen.getByLabelText("Catalog record ID"), DEMO_5_PRODUCT_ID);
    expect(
      screen.getByText(
        "Synthetic catalog holds 2 bill-of-materials rules for Demo 5. These parts are fictional.",
      ),
    ).toBeVisible();
  });
});

describe("advanced disclosure", () => {
  /**
   * Simple by default (#321): the everyday path is topology and antenna. The expert
   * fields still have to be reachable from the keyboard alone, and the toggle must
   * announce its state — a disclosure that only responds to a mouse hides half the
   * form from a screen-reader user.
   */
  it("opens from the keyboard and announces its state", async () => {
    const user = userEvent.setup();
    render(<EquipmentForm entityId="equipment:new" onSubmit={vi.fn()} />);

    const toggle = screen.getByRole("button", { name: /^Advanced/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // `hidden` on the region, not a conditional render: the browser keeps hidden
    // content out of the tab order and out of the accessibility tree.
    expect(screen.getByLabelText("Power option")).not.toBeVisible();

    toggle.focus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Power option")).toBeVisible();

    await user.keyboard(" ");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  /**
   * Collapsing fields that already hold values hides real engineering data behind a
   * control the reader has no reason to click. A record that carries advanced values
   * opens with them showing.
   */
  it("starts open when the record already carries advanced values", () => {
    const existing = equipmentBinding({
      productId: DEMO_5_PRODUCT_ID,
      powerOption: "Demo power supply",
    });
    render(<EquipmentForm entityId={existing.id} existing={existing} onSubmit={vi.fn()} />);

    expect(screen.getByRole("button", { name: /^Advanced/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByLabelText("Power option")).toHaveValue("Demo power supply");
  });
});
