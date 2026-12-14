import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { manualProvenance } from "../../domain/topologyEditor";
import { DeviceForm } from "./DeviceForm";
import { InterfaceForm } from "./InterfaceForm";

const provenance = manualProvenance("2026-09-04T12:00:00Z");

describe("simple forms with optional details", () => {
  it("keeps inventory details out of a new-device form until requested", async () => {
    render(
      <DeviceForm
        entityId="radio"
        scenarioId="baseline"
        equipment={[]}
        sites={[]}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Device name")).toBeVisible();
    expect(screen.getByLabelText("Serial number")).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(screen.getByLabelText("Serial number")).toBeVisible();
  });

  it("preserves recorded inventory data when a user collapses details and saves", async () => {
    const onSubmit = vi.fn();
    render(
      <DeviceForm
        entityId="radio"
        scenarioId="baseline"
        equipment={[]}
        sites={[
          {
            id: "site",
            scenarioId: "baseline",
            name: "North",
            location: { latitude: 40, longitude: -105 },
            tags: [],
            provenance,
          },
        ]}
        existing={{
          id: "radio",
          scenarioId: "baseline",
          siteId: "site",
          name: "Backhaul",
          role: "radio",
          serialNumber: "TEST-123",
          firmwareVersion: "1.2",
          provenance,
        }}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByLabelText("Serial number")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save device" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ serialNumber: "TEST-123", firmwareVersion: "1.2" }),
    );
  });

  it("reveals and focuses an invalid advanced value after a collapsed form is submitted", async () => {
    const onSubmit = vi.fn();
    render(
      <InterfaceForm
        entityId="port"
        devices={[
          {
            id: "radio",
            scenarioId: "baseline",
            siteId: "site",
            name: "Backhaul",
            role: "radio",
            provenance,
          },
        ]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.type(screen.getByLabelText("Interface name"), "ether1");
    const toggle = screen.getByRole("button", { name: /^Advanced/ });
    await userEvent.click(toggle);
    fireEvent.change(screen.getByLabelText("MTU"), { target: { value: "10" } });
    await userEvent.click(toggle);
    expect(screen.getByLabelText("MTU")).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Create interface" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText("MTU")).toBeVisible();
    expect(screen.getByLabelText("MTU")).toHaveFocus();
  });
});
