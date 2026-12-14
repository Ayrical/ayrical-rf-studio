import { analyzeTerrainProfile } from "@ayrical-rf/rf-core";
import type { TerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileChart } from "./ProfileChart";

/** A minimal terrain package with three samples on a 10 km path. */
function terrainPackage(elevations: readonly (number | null)[]): TerrainProfilePackage {
  const spacing = 10_000 / (elevations.length - 1);
  const missing = elevations.filter((value) => value === null).length;
  return {
    profile: {
      id: "terrain:test",
      linkId: "link:test",
      start: { longitude: 0, latitude: 0 },
      end: { longitude: 0.1, latitude: 0 },
      pathDistanceMeters: 10_000,
      spacingMeters: spacing,
      samples: elevations.map((elevationMeters, index) => ({
        distanceMeters: index * spacing,
        elevationMeters,
        source: { providerId: "test", datasetName: "Test", resolutionMeters: 10 },
      })),
      diagnostics: { complete: missing === 0, missingSampleCount: missing },
      providerId: "test",
    },
    integrity: { payloadSha256: "0".repeat(64) },
  } as unknown as TerrainProfilePackage;
}

function clearAnalysis() {
  return analyzeTerrainProfile({
    frequencyHz: 6e9,
    transmitterAntennaHeightMetersAgl: 30,
    receiverAntennaHeightMetersAgl: 30,
    profile: [
      { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
      { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 100 },
      { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
    ],
  }).value;
}

function obstructedAnalysis() {
  return analyzeTerrainProfile({
    frequencyHz: 6e9,
    transmitterAntennaHeightMetersAgl: 10,
    receiverAntennaHeightMetersAgl: 10,
    profile: [
      { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
      { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 240 },
      { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
    ],
  }).value;
}

describe("ProfileChart", () => {
  it("shows the no-terrain empty state with the path distance", () => {
    render(
      <ProfileChart
        terrain={undefined}
        analysis={undefined}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );
    expect(screen.getByText("Terrain profile not calculated")).toBeVisible();
    expect(screen.getByText(/10 km path/)).toBeVisible();
  });

  it("announces unusable terrain coverage as a failure that explains what blocks analysis", () => {
    render(
      <ProfileChart
        terrain={terrainPackage([100, null])}
        analysis={undefined}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Terrain coverage is incomplete");
    expect(screen.getByRole("alert")).toHaveTextContent("1 missing samples block analysis.");
  });

  it("renders LOS + Fresnel overlays and a positive critical-clearance callout when clear", () => {
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );
    // The callout reports the domain's minimum clearance at the critical point, sign-first.
    const callout = screen.getByText(/Critical clearance/);
    expect(callout).toHaveTextContent(/\+/);
    expect(callout).toHaveTextContent(/first Fresnel/);
    expect(callout.getAttribute("data-status")).toBe("ok");
  });

  it("flags an obstructed path with a negative clearance and danger status", () => {
    render(
      <ProfileChart
        terrain={terrainPackage([100, 240, 100])}
        analysis={obstructedAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );
    const callout = screen.getByText(/Critical clearance/);
    expect(callout).toHaveTextContent(/−/);
    expect(callout.getAttribute("data-status")).toBe("danger");
  });

  it("announces a unit-aware readout as the keyboard cursor steps across samples", async () => {
    const user = userEvent.setup();
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );
    const chart = screen.getByRole("slider", {
      name: "Terrain path profile with line-of-sight and Fresnel clearance",
    });
    chart.focus();
    await user.keyboard("{Home}");
    // At the transmitter the readout is 0 km with an explicit clearance sign.
    expect(screen.getByText("Distance").nextElementSibling).toHaveTextContent("0 m");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("Distance").nextElementSibling).toHaveTextContent("5 km");
    // The Fresnel column is a percentage of the first zone.
    expect(screen.getByText("Fresnel").nextElementSibling).toHaveTextContent("%");
  });

  it("switches readout units with the project unit system", async () => {
    const user = userEvent.setup();
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="imperial"
        stale={false}
      />,
    );
    const chart = screen.getByRole("slider");
    chart.focus();
    await user.keyboard("{End}");
    expect(screen.getByText("Distance").nextElementSibling).toHaveTextContent("mi");
    expect(screen.getByText("Terrain").nextElementSibling).toHaveTextContent("ft");
  });

  it("marks a stale analysis without hiding the overlays", () => {
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale
      />,
    );
    expect(screen.getByText(/Stale — recorded inputs changed/)).toBeVisible();
    expect(screen.getByText(/Critical clearance/)).toBeVisible();
  });

  it("renders terrain-only with a missing-sample note when coverage is incomplete", () => {
    render(
      <ProfileChart
        terrain={terrainPackage([100, null, 120, 130, 100])}
        analysis={undefined}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );
    expect(screen.getByText(/Incomplete coverage — 1 missing sample/)).toBeVisible();
  });

  it("opens an expanded view listing the model assumptions", async () => {
    const user = userEvent.setup();
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
        assumptions={["Spherical Earth with effective-radius factor 1.3333333333333333"]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Expand terrain profile" }));
    expect(screen.getByRole("dialog", { name: "Terrain path profile" })).toBeVisible();
    expect(screen.getByText("Model assumptions")).toBeVisible();
    expect(screen.getByText(/effective-radius factor/)).toBeVisible();
  });
});

/**
 * The inline chart used to paint blank until a tab switch or an expand forced a fresh
 * mount (#183). The chart writes its measured box into the SVG viewBox, and an `<svg>`
 * carrying a viewBox but no definite height derives its height from that viewBox. So
 * measuring a box the SVG contributes to makes every observation report a taller box
 * than the last: the chart ratchets upward until the fixed-height tray clips the drawn
 * terrain out of view, leaving only empty sky above it. These tests pin the two
 * properties that make that impossible — the measured box excludes the chart chrome the
 * SVG is laid out against, and the first paint uses a real measurement, not the fallback.
 */
describe("ProfileChart measurement (#183)", () => {
  /** Records what gets observed and lets a test deliver an entry by hand. */
  class FakeResizeObserver {
    static observed: Element[] = [];
    static deliver: ResizeObserverCallback | undefined;
    constructor(callback: ResizeObserverCallback) {
      FakeResizeObserver.deliver = callback;
    }
    observe(target: Element) {
      FakeResizeObserver.observed.push(target);
    }
    unobserve() {}
    disconnect() {}
  }

  function installResizeObserver() {
    FakeResizeObserver.observed = [];
    FakeResizeObserver.deliver = undefined;
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  }

  /** jsdom has no layout, so the plot box has to be told how big it is. */
  function stubLayout(width: number, height: number) {
    for (const [property, value] of [
      ["clientWidth", width],
      ["clientHeight", height],
    ] as const) {
      Object.defineProperty(HTMLDivElement.prototype, property, {
        configurable: true,
        get: () => value,
      });
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    // Hand the prototype back to jsdom's own getters.
    for (const property of ["clientWidth", "clientHeight"]) {
      delete (HTMLDivElement.prototype as unknown as Record<string, unknown>)[property];
    }
  });

  it("measures a box the drawn chart is not laid out against", () => {
    installResizeObserver();
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );

    const measured = FakeResizeObserver.observed[0];
    expect(measured).toBeDefined();
    // The SVG has to sit inside the measured box — that box is what it is stretched to.
    expect(measured?.contains(screen.getByRole("img", { name: /^Path profile/ }))).toBe(true);
    // The readout and callout must not: their heights are fixed, so a box containing
    // both them and the SVG grows by exactly their height on every re-measure.
    expect(measured?.contains(screen.getByText(/Hover or focus the chart/))).toBe(false);
    expect(measured?.contains(screen.getByText(/Critical clearance/))).toBe(false);
  });

  it("draws at the measured size on the first paint, before any observer callback", () => {
    installResizeObserver();
    stubLayout(420, 96);
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );

    // No observer entry has been delivered: this is the synchronous mount measurement.
    expect(screen.getByRole("img", { name: /^Path profile/ })).toHaveAttribute(
      "viewBox",
      "0 0 420 96",
    );
  });

  it("re-measures when a chart mounted with no layout is given one", () => {
    installResizeObserver();
    render(
      <ProfileChart
        terrain={terrainPackage([100, 100, 100])}
        analysis={clearAnalysis()}
        distanceMeters={10_000}
        unitSystem="metric"
        stale={false}
      />,
    );
    const chart = screen.getByRole("img", { name: /^Path profile/ });
    const measure = (width: number, height: number) =>
      act(() =>
        FakeResizeObserver.deliver?.(
          [{ contentRect: { width, height } } as ResizeObserverEntry],
          {} as ResizeObserver,
        ),
      );

    // Mounted while the tray is still collapsed: a zero box is not a size to draw into,
    // so the chart holds its fallback rather than collapsing to an empty viewBox.
    measure(0, 0);
    expect(chart).toHaveAttribute("viewBox", "0 0 680 150");

    // Laid out for real — the chart must pick that up without another interaction.
    measure(512, 130);
    expect(chart).toHaveAttribute("viewBox", "0 0 512 130");
  });
});
