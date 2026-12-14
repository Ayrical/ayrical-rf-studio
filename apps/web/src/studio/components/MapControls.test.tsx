import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { OFFLINE_MAP_CONTEXT } from "../domain/mapContext";
import { MapControls } from "./MapControls";

function renderControls(overrides: Partial<Parameters<typeof MapControls>[0]> = {}) {
  const props = {
    onAddSite: vi.fn(),
    onSelect: vi.fn(),
    onPlanLink: vi.fn(),
    onOpenOffline: vi.fn(),
    onOpenImport: vi.fn(),
    ...overrides,
  };

  render(<MapControls {...props} />);
  return props;
}

describe("MapControls", () => {
  it("opens the existing creation workflows from the planning toolbar", () => {
    const props = renderControls();

    fireEvent.click(screen.getByRole("button", { name: "Add site" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan link" }));

    expect(props.onAddSite).toHaveBeenCalledOnce();
    expect(props.onPlanLink).toHaveBeenCalledOnce();
  });

  it("establishes Regional data as the return-focus target for pointer activation", () => {
    const props = renderControls();
    const trigger = screen.getByRole("button", { name: "Regional data" });

    fireEvent.click(trigger);

    expect(trigger).toHaveFocus();
    expect(props.onOpenOffline).toHaveBeenCalledOnce();
  });

  it("does not present the unfinished measure tool", () => {
    renderControls();

    expect(screen.queryByRole("button", { name: "Measure" })).not.toBeInTheDocument();
  });

  it("clears placement when Select is activated", async () => {
    const user = userEvent.setup();
    const props = renderControls({ placementActive: true });

    await user.click(screen.getByRole("button", { name: "Select" }));

    expect(props.onSelect).toHaveBeenCalledOnce();
  });

  it("keeps expanded provenance reachable and restores Layers focus after Escape", async () => {
    const user = userEvent.setup();
    renderControls();
    const trigger = screen.getByRole("button", { name: "Layers" });

    await user.click(trigger);
    expect(screen.getByRole("button", { name: "Close layers" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: /View basemap provenance/ }));
    expect(screen.getByText(/Basemap: USGS The National Map/u)).toBeVisible();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Map layers" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("returns an active 3D view to 2D when Offline is selected", async () => {
    const user = userEvent.setup();
    const onMapContextChange = vi.fn();
    renderControls({
      mapContext: {
        schemaVersion: 1,
        basemap: "topographic",
        dimension: "3d",
        terrainExaggeration: 1,
        showCoordinateGrid: false,
      },
      onMapContextChange,
    });

    await user.click(screen.getByRole("button", { name: "Layers" }));
    await user.click(screen.getByRole("radio", { name: /Offline/u }));
    expect(onMapContextChange).toHaveBeenCalledWith({
      basemap: "offline",
      dimension: "2d",
    });
  });

  // #184: the edge graticule/pointer readout is off by default and reachable
  // only through this one labelled Layers option.
  it("exposes the coordinate grid as an off-by-default opt-in Layers option", async () => {
    const user = userEvent.setup();
    const onMapContextChange = vi.fn();
    renderControls({ onMapContextChange });

    await user.click(screen.getByRole("button", { name: "Layers" }));
    const toggle = screen.getByRole("checkbox", {
      name: /Coordinate grid & pointer readout/u,
    });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    expect(onMapContextChange).toHaveBeenCalledWith({ showCoordinateGrid: true });
  });

  it("selects an online basemap when contextual 3D is requested from Offline", async () => {
    const user = userEvent.setup();
    const onMapContextChange = vi.fn();
    renderControls({ mapContext: OFFLINE_MAP_CONTEXT, onMapContextChange });

    await user.click(screen.getByRole("button", { name: "Layers" }));
    await user.click(screen.getByRole("radio", { name: /Contextual 3D/u }));
    expect(onMapContextChange).toHaveBeenCalledWith({
      dimension: "3d",
      basemap: "topographic",
    });
  });

  it("presents the effective flat Offline context while preserving a 3D preference for retry", async () => {
    const user = userEvent.setup();
    renderControls({
      mapContext: {
        schemaVersion: 1,
        basemap: "topographic",
        dimension: "3d",
        terrainExaggeration: 1.5,
        showCoordinateGrid: false,
      },
      onlineFallback: true,
    });

    await user.click(screen.getByRole("button", { name: "Layers" }));
    expect(screen.getByRole("radio", { name: /Offline/u })).toBeChecked();
    expect(screen.getByRole("radio", { name: "2D" })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Contextual 3D/u })).not.toBeChecked();
    expect(screen.queryByRole("slider", { name: /Terrain exaggeration/u })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/Topographic tiles are not loading/u);
    expect(screen.getByText(/Bundled world outline/u)).toBeVisible();

    await user.click(screen.getByRole("button", { name: /View basemap provenance/u }));
    expect(screen.getByText(/Basemap: Natural Earth/u)).toBeVisible();
    expect(screen.queryByText(/Visual terrain: Mapzen/u)).not.toBeInTheDocument();
  });
});
