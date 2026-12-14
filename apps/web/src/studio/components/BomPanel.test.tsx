import type { BomLookup } from "@ayrical-rf/catalog-core";
import { createSyntheticBomLookup } from "@ayrical-rf/catalog-data";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { bomProjectState, DEMO_5_PRODUCT_ID, INTEGRATED_1_PLUS_0 } from "../test/bomFixtures";
import { BomPanel } from "./BomPanel";

const GENERATED_AT = "2026-08-21T12:00:00.000Z";

function renderPanel(
  state = bomProjectState(INTEGRATED_1_PLUS_0),
  catalogLookup?: BomLookup,
  onClose = vi.fn(),
) {
  render(
    <BomPanel
      open
      projectName="Ridge backhaul"
      projectState={state}
      generatedAt={GENERATED_AT}
      {...(catalogLookup ? { catalogLookup } : {})}
      onClose={onClose}
    />,
  );
  return { onClose };
}

describe("bill of materials panel", () => {
  it("lists example part numbers, quantities and the reason for each item", () => {
    renderPanel();

    const radio = screen.getByRole("row", { name: /EX-5-I/ });
    // Two ends share one binding and the rule's items are per-end: a quantity of 1
    // would leave the second site without a radio.
    expect(within(radio).getByText("2")).toBeVisible();
    expect(within(radio).getByText("Integrated radio at each end")).toBeVisible();
    expect(within(radio).getByText("Required")).toBeVisible();
    expect(screen.getByRole("row", { name: /EX-POWER/ })).toBeVisible();
  });

  it("identifies synthetic draft data in the banner and on every line", () => {
    renderPanel();

    const banner = screen.getByRole("alert");
    expect(banner).toHaveTextContent("Synthetic equipment catalog");
    expect(banner).toHaveTextContent(/part numbers are fictional/);
    expect(banner).toHaveTextContent(/Do not use this list to order equipment/);

    const rows = screen.getAllByRole("row", { name: /EX-5-I|EX-POWER/ });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(within(row).getByText("Synthetic draft")).toBeVisible();
  });

  /**
   * The resolver refuses to substitute a near-match part number (ADR 0005). If the UI
   * dropped the entry the table would look complete while silently missing a required
   * item, so the refusal is rendered as a named gap with the reason stated.
   */
  it("renders a withheld part number as a deliberate gap, not a dropped line", () => {
    const shipped = createSyntheticBomLookup();
    const missingItems: BomLookup = {
      orderableItem: () => undefined,
      bomRulesForProduct: (productId) => shipped.bomRulesForProduct(productId),
    };
    renderPanel(bomProjectState(INTEGRATED_1_PLUS_0), missingItems);

    expect(screen.getByRole("heading", { name: /^Unresolved \(/ })).toBeVisible();
    expect(screen.getAllByText("Part number withheld").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/leaves the gap rather than substituting a near-match part number/)[0],
    ).toBeVisible();
    expect(screen.getAllByText("BOM_ITEM_MISSING").length).toBeGreaterThan(0);
  });

  /**
   * A half-configured record produces no lines for a reason the planner can act on.
   * Showing only an empty table would read as "nothing to order".
   */
  it("names the configuration field a half-configured record still needs", () => {
    renderPanel(bomProjectState({ productId: DEMO_5_PRODUCT_ID, topology: "1+0" }));

    expect(screen.getAllByText("Configuration incomplete").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Set Antenna on the equipment configuration/)[0]).toBeVisible();
  });

  /**
   * No configuration is a normal state, not a failure. The panel has to say which
   * equipment to open and what to set, or the planner is left staring at an empty
   * table with no idea whether the project or the catalog is at fault.
   */
  it("guides the planner instead of rendering an empty table when nothing is configured", () => {
    renderPanel(bomProjectState());

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("No parts resolved yet")).toBeVisible();
    const guidance = screen.getByText("No parts resolved yet").closest(".empty-block");
    expect(guidance).toHaveTextContent("Demo 5 backhaul radio");
    expect(guidance).toHaveTextContent(/no bill-of-materials configuration/);
    expect(guidance).toHaveTextContent(/set Topology and Antenna/);
  });

  it("echoes the configuration it resolved from in readable units, never raw hertz", () => {
    renderPanel();

    const inputs = screen.getByRole("heading", { name: "Resolved from" }).parentElement;
    expect(inputs).not.toBeNull();
    expect(within(inputs as HTMLElement).getByText(/5\.8 GHz/)).toBeVisible();
    expect(within(inputs as HTMLElement).getByText(/40 MHz channel/)).toBeVisible();
    expect(screen.queryByText(/5800000000/)).toBeNull();
  });

  it("closes from the keyboard the way every other dialog in the app does", async () => {
    const user = userEvent.setup();
    const { onClose } = renderPanel();

    expect(screen.getByRole("dialog", { name: "Bill of materials" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
