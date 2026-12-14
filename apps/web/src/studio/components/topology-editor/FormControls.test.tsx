import type { Device, NetworkInterface, RfLink, Site } from "@ayrical-rf/project-core";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { AddressForm } from "./AddressForm";
import { DeviceForm } from "./DeviceForm";
import { EquipmentForm } from "./EquipmentForm";
import { InterfaceForm } from "./InterfaceForm";
import { PrefixForm } from "./PrefixForm";
import { RfLinkForm } from "./RfLinkForm";
import { SiteForm } from "./SiteForm";

/**
 * A blocked submit is the moment a screen-reader user is most likely to be stranded:
 * the button appears to do nothing, the caret has not moved, and inline error text
 * sits somewhere below the fold with no announcement. The contract every entity form
 * owes is the same one SiteForm established — announce that submit was blocked, mark
 * each bad control invalid, point it at its message, and land the caret on the first
 * one to fix. These tests assert that contract per form so a new form cannot quietly
 * ship without it.
 */

const site: Site = {
  id: "site:a",
  scenarioId: "baseline",
  name: "North Ridge",
  location: { latitude: 39.7, longitude: -105.2 },
  structureType: "tower",
  tags: [],
  provenance: { method: "manual", actorId: "user:test", recordedAt: "2026-07-14T00:00:00.000Z" },
};

const device: Device = {
  id: "device:a",
  scenarioId: "baseline",
  siteId: "site:a",
  name: "Core router",
  role: "router",
  provenance: { method: "manual", actorId: "user:test", recordedAt: "2026-07-14T00:00:00.000Z" },
};

const networkInterface: NetworkInterface = {
  id: "interface:a",
  deviceId: "device:a",
  name: "eth0",
  kind: "ethernet",
  vlanIds: [],
  provenance: { method: "manual", actorId: "user:test", recordedAt: "2026-07-14T00:00:00.000Z" },
};

const farSite: Site = {
  ...site,
  id: "site:b",
  name: "South Ridge",
  location: { latitude: 39.5, longitude: -105.1 },
};

const fccLink: RfLink = {
  id: "link:fcc",
  scenarioId: "baseline",
  name: "North to South",
  kind: "licensed-microwave",
  endpointA: { siteId: site.id, antennaHeightM: 30 },
  endpointB: { siteId: farSite.id, antennaHeightM: 30 },
  frequencyMHz: 11_000,
  channelWidthMHz: 80,
  state: "proposed",
  provenance: { method: "manual", actorId: "user:test", recordedAt: "2026-08-25T00:00:00.000Z" },
};

interface BlockedSubmitCase {
  name: string;
  element: ReactElement;
  submitLabel: string;
  /** The control the caret must land on: first required field left empty. */
  firstInvalidLabel: string | RegExp;
  /** How many fields the summary should report, so the count is not decorative. */
  invalidFieldCount: number;
}

const onSubmit = () => {
  throw new Error("A form with validation errors must never reach onSubmit.");
};

const cases: BlockedSubmitCase[] = [
  {
    name: "SiteForm",
    element: <SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />,
    submitLabel: "Create site",
    firstInvalidLabel: "Site name",
    // Name and coordinates are required; structure height and ground elevation are not.
    invalidFieldCount: 2,
  },
  {
    name: "DeviceForm",
    element: (
      <DeviceForm
        entityId="device:new"
        equipment={[]}
        scenarioId="baseline"
        sites={[]}
        onSubmit={onSubmit}
      />
    ),
    submitLabel: "Create device",
    firstInvalidLabel: "Device name",
    invalidFieldCount: 2,
  },
  {
    name: "InterfaceForm",
    element: <InterfaceForm devices={[]} entityId="interface:new" onSubmit={onSubmit} />,
    submitLabel: "Create interface",
    firstInvalidLabel: "Interface name",
    invalidFieldCount: 2,
  },
  {
    name: "PrefixForm",
    element: <PrefixForm entityId="prefix:new" scenarioId="baseline" onSubmit={onSubmit} />,
    submitLabel: "Create IP network",
    firstInvalidLabel: /Network CIDR/u,
    invalidFieldCount: 1,
  },
  {
    name: "AddressForm",
    element: (
      <AddressForm entityId="address:new" interfaces={[]} prefixes={[]} onSubmit={onSubmit} />
    ),
    submitLabel: "Create IP address",
    firstInvalidLabel: "IP address",
    invalidFieldCount: 2,
  },
  {
    name: "EquipmentForm",
    element: <EquipmentForm entityId="equipment:new" onSubmit={onSubmit} />,
    submitLabel: "Create equipment binding",
    // The record ID is prefilled from the entity id, so the manufacturer is first to fix.
    firstInvalidLabel: "Manufacturer ID or name",
    invalidFieldCount: 4,
  },
  {
    name: "RfLinkForm",
    element: (
      <RfLinkForm
        devices={[device]}
        entityId="link:new"
        interfaces={[networkInterface]}
        scenarioId="baseline"
        sites={[site]}
        onSubmit={onSubmit}
      />
    ),
    submitLabel: "Create RF link",
    firstInvalidLabel: "Link name",
    // Name, both endpoint sites, frequency, channel width, and the far-end height.
    invalidFieldCount: 6,
  },
];

describe.each(cases)("$name blocked submit", ({
  element,
  submitLabel,
  firstInvalidLabel,
  invalidFieldCount,
}) => {
  it("announces the blocked submit and moves the caret to the first invalid control", async () => {
    const user = userEvent.setup();
    render(element);

    await user.click(screen.getByRole("button", { name: submitLabel }));

    // role="alert" mounted fresh on failure: the only cue that submit was refused.
    // The count must track the real field errors, not be decorative.
    const summary = screen.getByText(
      new RegExp(`^Fix ${invalidFieldCount} fields? below to continue\\.$`, "u"),
    );
    expect(summary).toHaveAttribute("role", "alert");

    // Without the focus move the user is left wherever they were, with no way to
    // discover which of several fields refused the submit.
    const firstInvalid = screen.getByLabelText(firstInvalidLabel);
    expect(firstInvalid).toHaveFocus();
    expect(firstInvalid).toHaveAttribute("aria-invalid", "true");

    // The message must be reachable from the control, not just visible near it.
    const describedBy = firstInvalid.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const message = document.getElementById(describedBy as string);
    expect(message?.textContent?.trim()).toBeTruthy();
  });
});

describe("useSubmitErrorFocus latch", () => {
  it("does not steal the caret while the user is still correcting fields", async () => {
    const user = userEvent.setup();
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Create site" }));
    expect(screen.getByLabelText("Site name")).toHaveFocus();

    // Typing into the second invalid field re-renders with a still-non-empty errors
    // map. An unlatched effect would yank focus back to the name field mid-keystroke.
    const coordinates = screen.getByLabelText("Coordinates");
    coordinates.focus();
    await user.type(coordinates, "39.8");

    expect(coordinates).toHaveFocus();
  });
});

describe("RfLinkForm FCC channel-width advisory", () => {
  it("warns on a width outside § 101.147(o) but still submits the authored link", async () => {
    // Waivers and special authorizations exist, so the FCC plan must inform the planner without
    // turning the legal whitelist into a form-validation block.
    const user = userEvent.setup();
    const submit = vi.fn();
    render(
      <RfLinkForm
        devices={[]}
        entityId={fccLink.id}
        existing={fccLink}
        interfaces={[]}
        scenarioId="baseline"
        sites={[site, farSite]}
        onSubmit={submit}
      />,
    );

    expect(screen.queryByText(/not FCC-authorized/u)).not.toBeInTheDocument();
    const width = screen.getByLabelText("Channel width (MHz)");
    await user.clear(width);
    await user.type(width, "112");

    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent(
      "112 MHz is not FCC-authorized in the US 11 GHz (10.7–11.7 GHz) band",
    );
    expect(warning).toHaveTextContent("1.25, 2.5, 3.75, 5, 10, 30, 40, and 80 MHz");

    await user.click(screen.getByRole("button", { name: "Save RF link" }));

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ channelWidthMHz: 112 }));
  });
});
