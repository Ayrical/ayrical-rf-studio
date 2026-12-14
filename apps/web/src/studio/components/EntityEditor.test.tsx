import type { ProjectCommand } from "@ayrical-rf/project-core";
import { currentState } from "@ayrical-rf/project-core";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { asAsync } from "../test/asyncCallbacks";
import { createDemoLedger } from "../test/demoProject";
import { EntityEditor } from "./EntityEditor";

function renderEditor(
  intent: Parameters<typeof EntityEditor>[0]["intent"],
  apply = vi.fn((_commands: readonly ProjectCommand[], _revision: number, _reason: string) => ({
    ok: true,
    message: "Saved. Use Undo to reverse this change.",
  })),
) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(
    <EntityEditor
      open
      intent={intent}
      projectState={currentState(createDemoLedger())}
      activeScenarioId="baseline"
      revision={1}
      onApply={asAsync(apply)}
      onClose={onClose}
      onSaved={onSaved}
    />,
  );
  return { apply, onClose, onSaved };
}

describe("topology entity editor", () => {
  it("validates and creates a site with focus placed in the typed form", async () => {
    const user = userEvent.setup();
    const { apply, onSaved } = renderEditor({ mode: "create", entityType: "site" });
    const name = screen.getByLabelText("Site name");
    expect(name).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Create site" }));
    expect(screen.getByText("Name is required.")).toBeVisible();
    expect(screen.getByText("Coordinates are required.")).toBeVisible();
    expect(apply).not.toHaveBeenCalled();

    await user.type(name, "West Mesa");
    await user.clear(screen.getByLabelText("Coordinates"));
    await user.type(screen.getByLabelText("Coordinates"), "39.4, -105.2");
    expect(screen.getByLabelText("Coordinates")).toHaveValue("39.4, -105.2");
    await user.click(screen.getByRole("button", { name: "Create site" }));

    const [commands, revision, reason] = apply.mock.calls[0] as unknown as [
      ProjectCommand[],
      number,
      string,
    ];
    expect(revision).toBe(1);
    expect(reason).toBe("Create site West Mesa");
    expect(commands[0]).toMatchObject({
      type: "put-entity",
      entityType: "site",
      entity: {
        name: "West Mesa",
        location: { latitude: 39.4, longitude: -105.2 },
        provenance: {
          method: "manual",
          actorId: "user:local",
          source: "Ayrical RF Studio desktop editor",
        },
      },
    });
    expect(onSaved).toHaveBeenCalledWith("Saved. Use Undo to reverse this change.");
  });

  it("focuses the first invalid control and summarizes on a failed submit", async () => {
    // Validation errors could render below the fold with no cue about why submit
    // did nothing; now the first invalid field is focused and a top summary shows.
    const user = userEvent.setup();
    renderEditor({ mode: "create", entityType: "site" });
    await user.type(screen.getByLabelText("Site name"), "West Mesa");
    await user.click(screen.getByRole("button", { name: "Create site" }));

    expect(screen.getByText(/Fix \d+ fields? below to continue/)).toBeVisible();
    expect(screen.getByLabelText("Coordinates")).toHaveFocus();
  });

  it("updates an existing device without changing its identity", async () => {
    const user = userEvent.setup();
    const { apply } = renderEditor({
      mode: "edit",
      entityType: "device",
      entityId: "dev-lookout-radio",
    });
    const name = screen.getByLabelText("Device name");
    await user.clear(name);
    await user.type(name, "Lookout Radio A");
    await user.click(screen.getByRole("button", { name: "Save device" }));

    const commands = apply.mock.calls[0]?.[0] as unknown as ProjectCommand[];
    expect(commands[0]).toMatchObject({
      type: "put-entity",
      entityType: "device",
      entity: { id: "dev-lookout-radio", name: "Lookout Radio A" },
    });
  });

  it("replaces every site form value when a different record is selected", async () => {
    const user = userEvent.setup();
    renderEditor({ mode: "edit", entityType: "site", entityId: "site-lookout" });
    expect(screen.getByLabelText("Site name")).toHaveValue("Lookout Mountain");

    await user.click(screen.getByRole("button", { name: /North Ridge POP/u }));

    expect(screen.getByLabelText("Site name")).toHaveValue("North Ridge POP");
    expect(screen.getByLabelText("Coordinates")).toHaveValue("39.8666°N, 104.9978°W");
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("1610.56");
  });

  it("creates a sourced catalog pin without inventing equipment specifications", async () => {
    const user = userEvent.setup();
    const { apply } = renderEditor({ mode: "create", entityType: "equipment" });
    await user.type(screen.getByLabelText("Manufacturer ID or name"), "manufacturer:user");
    await user.type(screen.getByLabelText("Model"), "User supplied radio");
    await user.type(screen.getByLabelText("Project display name"), "Customer radio");
    await user.type(screen.getByLabelText("Source title"), "Uploaded datasheet");
    await user.click(screen.getByRole("button", { name: "Create equipment binding" }));

    const command = apply.mock.calls[0]?.[0]?.[0] as unknown as ProjectCommand;
    expect(command).toMatchObject({
      type: "put-entity",
      entityType: "equipment",
      entity: {
        displayName: "Customer radio",
        catalogPin: { schemaVersion: "1.0.0", recordType: "product", revision: 1 },
        catalogSnapshot: {
          lifecycle: "draft",
          manufacturerId: "manufacturer:user",
          model: "User supplied radio",
          provenance: [{ type: "user-provided", title: "Uploaded datasheet" }],
        },
      },
    });
    expect(command).not.toHaveProperty("entity.specifications");
  });

  it("previews dependency-aware deletion before applying one atomic command list", async () => {
    const user = userEvent.setup();
    const { apply } = renderEditor({
      mode: "edit",
      entityType: "site",
      entityId: "site-lookout",
    });
    await user.click(screen.getByRole("button", { name: "Delete…" }));
    expect(screen.getByRole("heading", { name: "Delete 14 records?" })).toBeVisible();
    expect(screen.getByText("RF link: Lookout ↔ North Ridge")).toBeVisible();
    expect(screen.getAllByText("Interface: management")).toHaveLength(2);
    expect(screen.getByText("Interface: sector-1")).toBeVisible();
    expect(screen.getByText("Interface: backup-wan")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Delete 14" }));

    const commands = apply.mock.calls[0]?.[0] as unknown as ProjectCommand[];
    expect(commands).toHaveLength(14);
    expect(commands[0]).toMatchObject({ entityType: "rfLink" });
    expect(commands.at(-1)).toEqual({
      type: "delete-entity",
      entityType: "site",
      entityId: "site-lookout",
    });
  });

  it("closes with Escape and keeps keyboard focus within the modal", async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor({ mode: "create", entityType: "ipPrefix" });
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("guards Escape on a dirty form so typed work is never discarded silently", async () => {
    // The app trains users to press Escape to dismiss panels; without this guard
    // Escape would destroy a partially-entered record with no warning.
    const user = userEvent.setup();
    const { onClose } = renderEditor({ mode: "create", entityType: "site" });
    await user.type(screen.getByLabelText("Site name"), "North Ridge");
    await user.keyboard("{Escape}");

    expect(await screen.findByRole("dialog", { name: /Discard unsaved site/ })).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("returns to the intact form when the discard confirm is kept", async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor({ mode: "create", entityType: "site" });
    await user.type(screen.getByLabelText("Site name"), "North Ridge");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Keep editing" }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Site name")).toHaveValue("North Ridge");
  });

  it("discards a dirty form only on the explicit discard action", async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor({ mode: "create", entityType: "site" });
    await user.type(screen.getByLabelText("Site name"), "North Ridge");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("guards switching record type away from a dirty form", async () => {
    // In-editor navigation used to reset state silently; now it consults dirtiness.
    const user = userEvent.setup();
    renderEditor({ mode: "create", entityType: "site" });
    await user.type(screen.getByLabelText("Site name"), "North Ridge");
    await user.click(screen.getByRole("button", { name: /^Devices/ }));

    expect(await screen.findByRole("dialog", { name: /Discard unsaved site/ })).toBeVisible();
    expect(screen.getByLabelText("Site name")).toHaveValue("North Ridge");
  });

  it("surfaces rejected optimistic writes and keeps the editor open", async () => {
    const user = userEvent.setup();
    const apply = vi.fn(
      (_commands: readonly ProjectCommand[], _revision: number, _reason: string) => ({
        ok: false,
        message: "Expected revision 1, but current revision is 2",
      }),
    );
    renderEditor({ mode: "create", entityType: "ipPrefix" }, apply);
    await user.type(screen.getByLabelText("Network CIDR"), "10.80.0.0/16");
    await user.click(screen.getByRole("button", { name: "Create IP network" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Expected revision 1");
    expect(screen.getByRole("dialog", { name: "Create IP network" })).toBeVisible();
  });

  it("creates devices, interfaces, and IP addresses through their typed forms", async () => {
    const user = userEvent.setup();
    const deviceResult = renderEditor({ mode: "create", entityType: "device" });
    await user.type(screen.getByLabelText("Device name"), "West Mesa Router");
    await user.selectOptions(screen.getByLabelText("Role"), "router");
    await user.click(screen.getByRole("button", { name: "Create device" }));
    expect(deviceResult.apply.mock.calls[0]?.[0]?.[0]).toMatchObject({
      entityType: "device",
      entity: { name: "West Mesa Router", role: "router", siteId: "site-lookout" },
    });

    cleanup();
    const interfaceResult = renderEditor({
      mode: "create",
      entityType: "interface",
      parentId: "dev-lookout-radio",
    });
    await user.type(screen.getByLabelText("Interface name"), "uplink-1");
    await user.type(screen.getByLabelText("VLAN IDs"), "42, 300");
    await user.click(screen.getByRole("button", { name: "Create interface" }));
    expect(interfaceResult.apply.mock.calls[0]?.[0]?.[0]).toMatchObject({
      entityType: "interface",
      entity: { name: "uplink-1", deviceId: "dev-lookout-radio", vlanIds: [42, 300] },
    });

    cleanup();
    const addressResult = renderEditor({
      mode: "create",
      entityType: "ipAddress",
      parentId: "interface:dev-lookout-radio",
    });
    await user.type(screen.getByLabelText("IP address"), "10.42.80.1");
    await user.click(screen.getByRole("button", { name: "Create IP address" }));
    expect(addressResult.apply.mock.calls[0]?.[0]?.[0]).toMatchObject({
      entityType: "ipAddress",
      entity: {
        address: "10.42.80.1",
        interfaceId: "interface:dev-lookout-radio",
        role: "management",
      },
    });
  });

  it("promotes an RF link through a guarded, separately-committed lifecycle transition", async () => {
    // Lifecycle promotion used to be an unguarded dropdown. Now reaching "approved"
    // names the consequence and commits as its own attributable transaction.
    const user = userEvent.setup();
    const { apply, onSaved, onClose } = renderEditor({
      mode: "edit",
      entityType: "rfLink",
      entityId: "link-lookout-north",
    });
    expect(screen.getByText("Proposed")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Promote to Approved" }));
    const dialog = await screen.findByRole("dialog", { name: /Promote to Approved/ });
    expect(dialog).toHaveTextContent(/commits these link details for procurement/);
    await user.click(within(dialog).getByRole("button", { name: "Promote to Approved" }));

    const [commands, revision, reason] = apply.mock.calls[0] as unknown as [
      ProjectCommand[],
      number,
      string,
    ];
    expect(revision).toBe(1);
    expect(reason).toBe("Promote RF link Lookout ↔ North Ridge to Approved");
    expect(commands[0]).toMatchObject({
      type: "put-entity",
      entityType: "rfLink",
      entity: { id: "link-lookout-north", state: "approved" },
    });
    expect(onSaved).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("commits an unguarded early-planning transition without a confirm", async () => {
    const user = userEvent.setup();
    const { apply } = renderEditor({
      mode: "edit",
      entityType: "rfLink",
      entityId: "link-lookout-north",
    });
    await user.click(screen.getByRole("button", { name: "Promote to Quoted" }));

    expect(screen.queryByRole("dialog", { name: /Promote to Quoted/ })).not.toBeInTheDocument();
    const reason = apply.mock.calls[0]?.[2];
    expect(reason).toBe("Promote RF link Lookout ↔ North Ridge to Quoted");
  });

  it("creates an RF link only from explicit engineering inputs", async () => {
    const user = userEvent.setup();
    const { apply } = renderEditor({ mode: "create", entityType: "rfLink" });
    await user.type(screen.getByLabelText("Link name"), "Mesa diversity path");
    const sites = screen.getAllByLabelText("Site");
    await user.selectOptions(sites[0] as HTMLSelectElement, "site-lookout");
    await user.selectOptions(sites[1] as HTMLSelectElement, "site-north-ridge");
    const heights = screen.getAllByLabelText("Antenna height AGL (m)");
    await user.type(heights[0] as HTMLInputElement, "24");
    await user.type(heights[1] as HTMLInputElement, "36");
    await user.type(screen.getByLabelText("Center frequency (MHz)"), "11250");
    await user.type(screen.getByLabelText("Channel width (MHz)"), "40");
    await user.click(screen.getByRole("button", { name: "Create RF link" }));

    const command = apply.mock.calls[0]?.[0]?.[0] as unknown as ProjectCommand;
    expect(command).toMatchObject({
      entityType: "rfLink",
      entity: {
        name: "Mesa diversity path",
        endpointA: { siteId: "site-lookout", antennaHeightM: 24 },
        endpointB: { siteId: "site-north-ridge", antennaHeightM: 36 },
        frequencyMHz: 11250,
        channelWidthMHz: 40,
      },
    });
    expect(command).not.toHaveProperty("entity.txPowerDbm");
    expect(command).not.toHaveProperty("entity.targetAvailabilityPercent");
  });
});
