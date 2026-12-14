import { COORDINATE_REGIONS } from "@ayrical-rf/import-core";
import type { Site } from "@ayrical-rf/project-core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoordinateRegionContext } from "../../domain/regionPreference";
import { SiteForm } from "./SiteForm";

function epqsResponse(elevationMeters: number) {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        value: String(elevationMeters),
        rasterId: 85567,
        resolution: 1,
        attributes: { AcquisitionDate: "2/6/2021" },
      }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SiteForm coordinate enrichment", () => {
  it("labels a USGS elevation estimate without attributing typed coordinates to USGS", async () => {
    const fetchMock = vi.fn(async () => epqsResponse(1672.854858398));
    vi.stubGlobal("fetch", fetchMock);
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText("Site name"), "Ridge");
    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "40, -105" },
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByLabelText(/USGS 3DEP estimate/u)).toBeInTheDocument());
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("1672.9");

    await user.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      groundElevationM: 1672.854858398,
      provenance: { method: "manual" },
    });
    expect(onSubmit.mock.calls[0]?.[0].provenance.source).not.toBe(
      "https://epqs.nationalmap.gov/v1/json",
    );
  });

  it("fills a missing elevation when an imported existing site is opened", async () => {
    const fetchMock = vi.fn(async () => epqsResponse(381.25));
    vi.stubGlobal("fetch", fetchMock);
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <SiteForm
        entityId="site:imported"
        scenarioId="baseline"
        existing={{
          id: "site:imported",
          scenarioId: "baseline",
          name: "Imported well",
          location: { latitude: 34.842577, longitude: -97.71954 },
          structureType: "tower",
          tags: ["planned"],
          provenance: {
            method: "import",
            actorId: "import:lpp",
            recordedAt: "2026-08-31T00:00:00.000Z",
          },
        }}
        onSubmit={onSubmit}
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("381.3"));
    await user.click(screen.getByRole("button", { name: "Save site" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        groundElevationM: 381.25,
        provenance: expect.objectContaining({ method: "import" }),
      }),
    );
  });

  it("does not look up or overwrite an existing ground elevation", () => {
    const fetchMock = vi.fn(async () => epqsResponse(9999));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <SiteForm
        entityId="site:surveyed"
        scenarioId="baseline"
        existing={{
          id: "site:surveyed",
          scenarioId: "baseline",
          name: "Surveyed site",
          location: { latitude: 34.84, longitude: -97.72 },
          structureType: "tower",
          groundElevationM: 410,
          tags: ["planned"],
          provenance: {
            method: "manual",
            actorId: "user:local",
            recordedAt: "2026-08-31T00:00:00.000Z",
          },
        }}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("410");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never overwrites a manual elevation with a stale lookup response", async () => {
    let resolveResponse!: (value: ReturnType<typeof epqsResponse>) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<ReturnType<typeof epqsResponse>>((resolve) => {
          resolveResponse = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText("Site name"), "Manual ridge");
    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "40, -105" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    fireEvent.change(screen.getByLabelText(/Ground elevation/u), {
      target: { value: "123" },
    });
    resolveResponse(epqsResponse(2222.5));
    await Promise.resolve();
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("123");

    await user.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      groundElevationM: 123,
      provenance: { method: "manual" },
    });
  });

  it("clears coordinate-derived elevation immediately and ignores the stale response", async () => {
    const resolvers: Array<(value: ReturnType<typeof epqsResponse>) => void> = [];
    const fetchMock = vi.fn(
      () =>
        new Promise<ReturnType<typeof epqsResponse>>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSubmit = vi.fn();
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText("Site name"), { target: { value: "Moving point" } });
    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "40, -105" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    resolvers[0]?.(epqsResponse(2222.5));
    await waitFor(() => expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("2222.5"));

    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "40, -104" },
    });
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("");
    expect(screen.queryByLabelText(/USGS 3DEP estimate/u)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty("groundElevationM");
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ provenance: { method: "manual" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    resolvers[0]?.(epqsResponse(9999));
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("");
    resolvers[1]?.(epqsResponse(1700));
    await waitFor(() => expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("1700"));

    fireEvent.change(screen.getByLabelText("Coordinates"), { target: { value: "invalid" } });
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps fetched elevation for a formatting-only coordinate edit", async () => {
    const fetchMock = vi.fn(async () => epqsResponse(2222.5));
    vi.stubGlobal("fetch", fetchMock);
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "40, -105" },
    });
    await waitFor(() => expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("2222.5"));

    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "40,  -105 " },
    });
    expect(screen.getByLabelText(/Ground elevation/u)).toHaveValue("2222.5");
    expect(screen.getByLabelText(/USGS 3DEP estimate/u)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("shows one visible, accessible error for invalid coordinate text and clears it when emptied", () => {
    const onSubmit = vi.fn();
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />);

    const coordinates = screen.getByLabelText("Coordinates");
    fireEvent.change(coordinates, { target: { value: "not a coordinate" } });

    expect(coordinates).toHaveAttribute("aria-invalid", "true");
    const describedBy = coordinates.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const errorNode = document.getElementById(describedBy as string);
    expect(errorNode).not.toBeNull();
    expect(errorNode?.textContent?.trim().length).toBeGreaterThan(0);

    fireEvent.change(coordinates, { target: { value: "" } });
    expect(coordinates).toHaveAttribute("aria-invalid", "false");
  });

  it("submits a bare Google Maps pair with inferred west longitude", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const onSubmit = vi.fn();
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("Site name"), { target: { value: "Denver" } });
    fireEvent.change(screen.getByLabelText("Coordinates"), {
      target: { value: "39.7392, 104.9903" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ location: { latitude: 39.7392, longitude: -104.9903 } }),
    );
    expect(screen.getByText(/Assumed west longitude/u)).toBeVisible();
  });

  it("round-trips an out-of-region existing site without reinterpreting it", async () => {
    // A bare "8, 45" seed would win the region tiebreak as longitude-first and
    // silently swap this site's coordinates on save; the explicit-hemisphere
    // seed keeps the stored location an identity through inference.
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <SiteForm
        entityId="site:remote"
        scenarioId="baseline"
        existing={{
          id: "site:remote",
          scenarioId: "baseline",
          name: "Gulf of Aden relay",
          location: { latitude: 8, longitude: 45 },
          structureType: "tower",
          tags: ["planned"],
          provenance: {
            method: "manual",
            actorId: "user:local",
            recordedAt: "2026-07-01T00:00:00.000Z",
          },
        }}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByLabelText("Coordinates")).toHaveValue("8°N, 45°E");
    await user.click(screen.getByRole("button", { name: "Save site" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ location: { latitude: 8, longitude: 45 } }),
    );
  });

  it("preserves an untouched existing location at full precision", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <SiteForm
        entityId="site:precise"
        scenarioId="baseline"
        existing={{
          id: "site:precise",
          scenarioId: "baseline",
          name: "Precise site",
          location: { latitude: 37.123456789, longitude: -122.987654321 },
          structureType: "tower",
          tags: ["planned"],
          provenance: {
            method: "manual",
            actorId: "user:local",
            recordedAt: "2026-07-01T00:00:00.000Z",
          },
        }}
        onSubmit={onSubmit}
      />,
    );

    await user.clear(screen.getByLabelText("Site name"));
    await user.type(screen.getByLabelText("Site name"), "Renamed precise site");
    await user.click(screen.getByRole("button", { name: "Save site" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        location: { latitude: 37.123456789, longitude: -122.987654321 },
      }),
    );
  });

  it("pins the accepted reading when the region preference changes mid-edit", () => {
    // "40, 75" reads (40, -75) under the US region but (40, 75) under Europe —
    // a Settings change with the field untouched must not relocate the pending
    // site 11,000 km on submit. The pin rewrites to explicit hemispheres.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const unitedStates = COORDINATE_REGIONS.find(({ id }) => id === "united-states");
    const europe = COORDINATE_REGIONS.find(({ id }) => id === "europe");
    if (!unitedStates || !europe) throw new Error("region registry incomplete");
    const onSubmit = vi.fn();
    const { rerender } = render(
      <CoordinateRegionContext.Provider value={unitedStates}>
        <SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />
      </CoordinateRegionContext.Provider>,
    );
    fireEvent.change(screen.getByLabelText("Site name"), { target: { value: "Pinned" } });
    fireEvent.change(screen.getByLabelText("Coordinates"), { target: { value: "40, 75" } });
    expect(screen.getByText(/Read as 40, −75/u)).toBeVisible();

    rerender(
      <CoordinateRegionContext.Provider value={europe}>
        <SiteForm entityId="site:new" scenarioId="baseline" onSubmit={onSubmit} />
      </CoordinateRegionContext.Provider>,
    );
    expect(screen.getByLabelText("Coordinates")).toHaveValue("40°N, 75°W");
    fireEvent.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ location: { latitude: 40, longitude: -75 } }),
    );
  });

  // Eight decimals (~1 mm) claimed a survey precision a map click cannot have.
  // Six (~0.11 m) is honest — but the truncation is a DISPLAY change only, so an
  // untouched field must still commit the exact coordinates it was seeded with.
  it("echoes at most six decimals while committing the seeded position exactly", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const onSubmit = vi.fn();
    const clicked = { latitude: 39.7321045678, longitude: -105.2373712345 };
    render(
      <SiteForm
        entityId="site:new"
        scenarioId="baseline"
        initialCoordinates={clicked}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.change(screen.getByLabelText("Site name"), { target: { value: "Placed" } });
    expect(screen.getByLabelText("Coordinates")).toHaveValue("39.732105°N, 105.237371°W");
    expect(screen.getByText(/^Read as 39\.732105, −105\.237371$/u)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Create site" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ location: clicked }));
  });

  it("offers two stable explicit alternate readings for a both-valid pair", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(<SiteForm entityId="site:new" scenarioId="baseline" onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Coordinates"), { target: { value: "40, 75" } });
    expect(screen.getByRole("button", { name: "Use 40, 75" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Use 75, 40" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use 40, 75" }));
    expect(screen.getByLabelText("Coordinates")).toHaveValue("40°N, 75°E");
    expect(screen.getByText(/^Read as 40, 75$/u)).toBeVisible();
    expect(screen.queryByText(/Assumed/u)).not.toBeInTheDocument();
  });

  it("preserves imported coordinate provenance when an edit leaves coordinates untouched", async () => {
    const existing: Site = {
      id: "site:imported",
      scenarioId: "baseline",
      name: "Imported ridge",
      location: { latitude: 40, longitude: -105 },
      groundElevationM: 2_000,
      tags: ["planned"],
      provenance: {
        method: "import",
        actorId: "user:importer",
        recordedAt: "2026-07-20T12:00:00.000Z",
        source: "sites.csv",
      },
    };
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <SiteForm
        entityId={existing.id}
        scenarioId={existing.scenarioId}
        existing={existing}
        onSubmit={onSubmit}
      />,
    );

    await user.clear(screen.getByLabelText("Site name"));
    await user.type(screen.getByLabelText("Site name"), "Renamed ridge");
    await user.click(screen.getByRole("button", { name: "Save site" }));

    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      name: "Renamed ridge",
      location: existing.location,
      provenance: existing.provenance,
    });
  });
});
