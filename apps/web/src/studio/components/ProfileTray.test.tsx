import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type RfCalculationRecord,
  type RfDesignRecord,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import { createTerrainProfilePackage, sha256Text } from "@ayrical-rf/terrain-core";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { persistTerrainProfile } from "../domain/terrainPersistence";
import { terrainLinkContext } from "../domain/terrainWorkflow";
import { createDemoProjectView } from "../test/demoProject";
import type { PlannedLink, Site } from "../types";
import { ProfileTray } from "./ProfileTray";

const scope = { projectId: "cloud-profile", userId: "profile-editor" };
const TERRAIN_FIXTURE_TIME = "2026-07-14T18:00:00.000Z";

function terrainPackage(link: PlannedLink, sites: readonly Site[]) {
  const context = terrainLinkContext(link, sites);
  const source = {
    providerId: "fixture",
    datasetName: "Fixture terrain",
    serviceVersion: "1",
    endpoint: "https://example.test/terrain",
    retrievedAt: TERRAIN_FIXTURE_TIME,
    rasterId: 1,
    acquisitionDate: "2025-01-01",
    resolutionMeters: 10,
    responseSha256: sha256Text("fixture terrain response"),
  };
  return createTerrainProfilePackage({
    id: `terrain:${link.id}:fixture`,
    linkId: link.id,
    generatedAt: TERRAIN_FIXTURE_TIME,
    providerId: source.providerId,
    start: context.plan.start,
    end: context.plan.end,
    pathDistanceMeters: context.plan.pathDistanceMeters,
    spacingMeters: context.plan.spacingMeters,
    samples: context.plan.samples.map((sample) => ({
      ...sample,
      elevationMeters: 1_800 + sample.index,
      source,
    })),
    diagnostics: {
      complete: true,
      missingSampleCount: 0,
      coverageGaps: [],
      warnings: [],
    },
  });
}

describe("ProfileTray terrain acquisition", () => {
  beforeEach(() => {
    scope.projectId = `cloud-profile-${crypto.randomUUID()}`;
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("restores a verified terrain profile after remount without reacquiring it", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const context = terrainLinkContext(view.link, view.sites);
    const cached = terrainPackage(view.link, view.sites);
    await persistTerrainProfile(scope, context.cacheKey, cached);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const props = {
      projectId: "project:test",
      scenarioId: "baseline",
      link: view.link,
      sites: view.sites,
      projectRevision: 1,
      collapsed: false,
      onToggle: vi.fn(),
      onCompare: vi.fn(),
      canCompare: false,
    };
    const rendered = render(
      <ProfileTray cloudProjectId={scope.projectId} userId={scope.userId} {...props} />,
    );

    expect(
      await screen.findByText(
        new RegExp(
          `Loaded ${cached.profile.samples.length} verified terrain samples from this session cache`,
        ),
      ),
    ).toBeVisible();
    expect(screen.getByText("Terrain loaded")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();

    rendered.unmount();
    render(<ProfileTray cloudProjectId={scope.projectId} userId={scope.userId} {...props} />);
    expect(
      await screen.findByText(
        new RegExp(
          `Loaded ${cached.profile.samples.length} verified terrain samples from this session cache`,
        ),
      ),
    ).toBeVisible();
    expect(screen.getByText("Terrain loaded")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps cache hydration status stable across revision-only rerenders", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const context = terrainLinkContext(view.link, view.sites);
    await persistTerrainProfile(scope, context.cacheKey, terrainPackage(view.link, view.sites));
    const props = {
      projectId: "project:test",
      scenarioId: "baseline",
      link: view.link,
      sites: view.sites,
      collapsed: false,
      onToggle: vi.fn(),
      onCompare: vi.fn(),
      canCompare: false,
    };
    const rendered = render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        {...props}
        projectRevision={1}
      />,
    );

    expect(
      await screen.findByText(/Loaded .* verified terrain samples from this session cache/),
    ).toBeVisible();
    rendered.rerender(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        {...props}
        projectRevision={2}
      />,
    );

    expect(
      screen.getByText(/Loaded .* verified terrain samples from this session cache/),
    ).toBeVisible();
    expect(screen.queryByText(/Checking verified terrain cache/)).not.toBeInTheDocument();
    expect(screen.getByText("Terrain loaded")).toBeVisible();
  });

  it("analyzes a verified profile without inventing clearance or RF availability", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const context = terrainLinkContext(view.link, view.sites);
    await persistTerrainProfile(scope, context.cacheKey, terrainPackage(view.link, view.sites));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
        engineeringInputs={{
          multipath: {
            fadeDepthDb: 35,
            meanTerrainExcludesTrees: true,
            geoclimaticFactorWorstMonthPercent: 0.0001,
            refractivityIncreaseDnd75NUnits: 20,
            pathClearanceCondition: "grazing-or-better-at-k-1.33",
          },
          diffraction: {
            terrainModel: "average",
            clutterTreatment: "included-in-obstruction-clearance",
          },
          clutter: {
            percentageLocations: 50,
            clutteredTerminalCount: 2,
            environment: "urban-or-suburban",
            terminalHeightCondition: "well-below-clutter",
            underlyingModelClutterAccounting: "not-accounted",
            provenance: [
              {
                sourceId: "fixture:terminal-classification",
                sourceType: "measurement",
                name: "Test terminal classification",
              },
            ],
          },
        }}
      />,
    );

    expect(await screen.findByText("Terrain loaded", {}, { timeout: 5_000 })).toBeVisible();
    // The analysed path profile renders LOS + Fresnel clearance, not a bare polyline: the
    // interactive chart exposes the domain's minimum-clearance verdict as its accessible value.
    const chart = screen.getByRole("slider", {
      name: "Terrain path profile with line-of-sight and Fresnel clearance",
    });
    expect(chart).toBeVisible();
    expect(chart).toHaveAttribute("aria-valuetext", expect.stringContaining("minimum clearance"));
    expect(screen.getByText(/fixture; checksum verified/)).toBeVisible();
    expect(screen.getByText(/Line of sight clear|Terrain intersects line of sight/)).toBeVisible();
    expect(screen.getByText("Terrain calculation evidence")).toBeVisible();
    expect(screen.getByText("Input provenance")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run ITM" })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("tab", { name: "Results" }));
    expect(screen.getAllByText(/model assumption\(s\)/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/input source\(s\)/i).length).toBeGreaterThan(0);
  });

  it("explains missing model details without exposing backend fields or invented availability", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const user = userEvent.setup();
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Results" }));

    expect(screen.getByRole("tabpanel", { name: "Results" })).toBeVisible();
    const readiness = screen.getByRole("region", { name: "Link readiness" });
    expect(within(readiness).getAllByText("Not calculated")).toHaveLength(3);
    expect(screen.getByRole("heading", { name: "Will the path clear terrain?" })).toBeVisible();
    expect(screen.getByText("What signal level should we expect?")).toBeVisible();
    expect(screen.getByText(/It is not a received signal level/)).toBeVisible();
    expect(screen.queryByText(/99\.99%/)).not.toBeInTheDocument();
    expect(screen.getByText("P.2108-1")).not.toBeVisible();
    expect(within(readiness).getByText(/Supply a sourced climate factor/)).toBeVisible();
    expect(within(readiness).getByText(/Supply sourced atmospheric bending data/)).toBeVisible();
    await user.click(screen.getByText("Engineering details", { exact: true }));
    expect(screen.getByText("P.2108-1")).toBeVisible();
    expect(
      screen.getByText(/No climate, clutter, or terrain applicability facts are inferred/),
    ).toBeVisible();
    expect(screen.queryByText("terrainEvidence")).not.toBeInTheDocument();
    expect(screen.queryByText("geoclimaticFactorWorstMonthPercent")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review terrain profile" }));
    expect(screen.getByRole("tab", { name: "Path profile" })).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Path profile" })).toBeVisible();
  });

  it("presents the last committed free-space evidence even when an older attempt claims a later time", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const design: RfDesignRecord = {
      id: "design:desktop:1",
      recordVersion: 2,
      revision: 1,
      scenarioId: "baseline",
      rfLinkId: view.link.id,
      dependencyFingerprint: `sha256:${"b".repeat(64)}`,
      name: "Desktop free-space baseline",
      status: "ready",
      endpointA: { radio: {}, antenna: { heightAglM: 24.384 } },
      endpointB: { radio: {}, antenna: { heightAglM: 36.576 } },
      path: {
        frequencyMHz: 11_175,
        channelWidthMHz: view.link.channelMhz,
        distanceKm: view.link.distanceMeters / 1_000,
      },
      requestedModels: ["free-space-path-loss"],
      missingInputs: [],
      references: [],
      provenance: {
        method: "manual",
        actorId: "user:local",
        recordedAt: "2026-07-14T18:00:00.000Z",
      },
    };
    const calculationInputs = {
      distanceMeters: view.link.distanceMeters,
      frequencyMHz: 11_175,
    };
    const calculation: RfCalculationRecord = {
      id: "calculation:desktop:1",
      recordVersion: 2,
      scenarioId: "baseline",
      rfLinkId: view.link.id,
      designId: design.id,
      designRevision: 1,
      dependencyFingerprint: design.dependencyFingerprint,
      model: {
        id: "free-space-path-loss",
        version: "1.0.0",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      status: "complete",
      inputs: calculationInputs,
      inputChecksum: sha256Checksum(calculationInputs),
      outputs: {
        geodesic: { distanceMeters: view.link.distanceMeters },
        freeSpacePathLoss: { pathLossDb: 141.47 },
      },
      missingInputs: [],
      warnings: ["Ideal free-space loss only."],
      references: [],
      calculatedAt: "2026-07-14T18:00:00.000Z",
      provenance: {
        method: "derived",
        actorId: "user:local",
        recordedAt: "2026-07-14T18:00:00.000Z",
      },
    };
    const tiedOlderCalculation: RfCalculationRecord = {
      ...calculation,
      id: "calculation:desktop:z-older",
      calculatedAt: "2099-01-01T00:00:00.000Z",
      outputs: { pathLossDb: 999 },
    };
    const onRecordIdealFspl = vi.fn(async () => ({
      ok: true,
      message: "Recorded audited RF calculation.",
    }));
    const user = userEvent.setup();
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
        durableDesigns={[design]}
        durableCalculations={[calculation, tiedOlderCalculation]}
        durableCalculationCommitOrder={
          new Map([
            [tiedOlderCalculation.id, 1],
            [calculation.id, 2],
          ])
        }
        onRecordIdealFspl={onRecordIdealFspl}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Results" }));

    expect(screen.getByRole("article", { name: "Recorded RF calculation" })).toBeVisible();
    expect(screen.getByText("141.47 dB")).toBeVisible();
    expect(screen.getByText(`${(view.link.distanceMeters / 1_000).toFixed(3)} km`)).toBeVisible();
    expect(screen.getByText(/Desktop free-space baseline · revision 1/)).not.toBeVisible();
    await user.click(screen.getByText("Baseline engineering details"));
    expect(screen.getByText(/Desktop free-space baseline · revision 1/)).toBeVisible();
    expect(screen.queryByText(/availability.*calculated/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Record signal-loss baseline" }));
    expect(onRecordIdealFspl).toHaveBeenCalledWith(view.link.id, 1);
    expect(await screen.findByText("Recorded audited RF calculation.")).toBeVisible();
  });

  it("does not call an uncalculated profile stale merely because a scalar design exists", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const design: RfDesignRecord = {
      id: "design:scalar",
      recordVersion: 2,
      revision: 1,
      scenarioId: "baseline",
      rfLinkId: view.link.id,
      dependencyFingerprint: `sha256:${"b".repeat(64)}`,
      name: "Scalar budget",
      status: "ready",
      endpointA: { radio: {}, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: {},
      requestedModels: ["scalar-link-budget"],
      missingInputs: [],
      references: [],
      provenance: { method: "manual", actorId: "user:local", recordedAt: TERRAIN_FIXTURE_TIME },
    };
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
        durableDesigns={[design]}
      />,
    );
    expect(screen.queryByText("Needs updating")).not.toBeInTheDocument();
    expect(screen.getByText("Preliminary")).toBeVisible();
  });

  it("keeps failed-result copy friendly while disclosing redacted technical context", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const failedCalculation = {
      id: "calculation:desktop:failed",
      recordVersion: 2,
      scenarioId: "baseline",
      rfLinkId: view.link.id,
      designId: "design:desktop:failed",
      designRevision: 1,
      dependencyFingerprint: `sha256:${"d".repeat(64)}`,
      model: {
        id: "free-space-path-loss",
        version: "1.0.0",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      status: "failed",
      inputs: {},
      inputChecksum: `sha256:${"e".repeat(64)}`,
      failure: {
        code: "FSPL_RUNTIME_FAILED",
        message: "Native calculation failed at /Users/customer/private.rfstudio with input 123.",
      },
      missingInputs: [],
      warnings: [],
      references: [],
      provenance: {
        method: "derived",
        actorId: "user:local",
        recordedAt: "2026-07-14T18:00:00.000Z",
      },
    } as RfCalculationRecord;
    const user = userEvent.setup();
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
        durableCalculations={[failedCalculation]}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Results" }));

    expect(
      screen
        .getAllByText("Couldn't calculate")
        .some((node) => node.classList.contains("profile-status-pill")),
    ).toBe(true);
    expect(screen.getAllByText("Couldn't calculate")[0]).toBeVisible();
    await user.click(screen.getByText("Technical details"));
    expect(screen.getByText("FSPL_RUNTIME_FAILED", { exact: false })).toBeVisible();
    expect(screen.getByText(/\[path\].*\[number\]/)).toBeVisible();
    expect(screen.queryByText(/\/Users\/customer/)).not.toBeInTheDocument();
    expect(screen.queryByText("failed")).not.toBeInTheDocument();
  });

  it("summarizes blocked and partial calculations without calling them failures", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const partialCalculation = {
      id: "calculation:desktop:partial",
      recordVersion: 2,
      scenarioId: "baseline",
      rfLinkId: view.link.id,
      designId: "design:desktop:partial",
      designRevision: 1,
      dependencyFingerprint: `sha256:${"d".repeat(64)}`,
      model: {
        id: "free-space-path-loss",
        version: "1.0.0",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      status: "partial",
      inputs: {},
      inputChecksum: `sha256:${"e".repeat(64)}`,
      outputs: { pathLossDb: 141.47 },
      missingInputs: [
        { path: "inputs.distanceMeters", reason: "Distance needs review", requiredBy: ["fspl"] },
      ],
      warnings: [],
      references: [],
      provenance: {
        method: "derived",
        actorId: "user:local",
        recordedAt: "2026-07-14T18:00:00.000Z",
      },
    } as RfCalculationRecord;

    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
        durableCalculations={[partialCalculation]}
      />,
    );

    expect(screen.getByText("More information needed")).toBeVisible();
  });

  it("never presents stale ITM and reliability records as current", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const staleCalculation: RfCalculationRecord = {
      id: "calculation:itm:stale",
      recordVersion: 2,
      scenarioId: "baseline",
      rfLinkId: view.link.id,
      designId: "design:terrain:stale",
      designRevision: 1,
      dependencyFingerprint: `sha256:${"c".repeat(64)}`,
      model: {
        id: "ntia-itm-point-to-point",
        version: "fixture-commit",
        implementation: "native fixture",
      },
      status: "stale",
      inputs: { frequencyMhz: view.link.frequencyGhz * 1_000 },
      inputChecksum: sha256Checksum({ frequencyMhz: view.link.frequencyGhz * 1_000 }),
      outputs: { basicTransmissionLossDb: 137.25 },
      missingInputs: [],
      warnings: ["RF link changed"],
      references: [],
      calculatedAt: "2026-07-14T18:00:00.000Z",
      stalenessReason: "RF link engineering inputs changed after the ITM run.",
      provenance: {
        method: "derived",
        actorId: "user:local",
        recordedAt: "2026-07-14T18:00:00.000Z",
      },
    };
    const staleMultipath: RfCalculationRecord = {
      ...staleCalculation,
      id: "calculation:multipath:stale",
      model: {
        id: "itu-r-p530-multipath",
        version: "P.530-19",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      outputs: { fadeExceedanceWorstMonthPercent: 0.001 },
    };
    const user = userEvent.setup();
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={3}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
        durableCalculations={[staleCalculation, staleMultipath]}
      />,
    );

    expect(screen.getByText(/Terrain: not loaded/)).toHaveTextContent(
      "ITM loss: 137.3 dB · needs updating",
    );
    await user.click(screen.getByRole("tab", { name: "Results" }));
    const fading = screen.getByRole("article", { name: "Atmospheric fading" });
    expect(within(fading).getByText("Needs updating")).toBeVisible();
    expect(
      within(fading).getByText(/Recalculate and record it for the current link/),
    ).toBeVisible();
    expect(screen.getByText("No current result")).not.toBeVisible();
    await user.click(screen.getByText("Engineering details", { exact: true }));
    expect(screen.getByText("No current result")).toBeVisible();
    expect(screen.getAllByText("Needs updating").length).toBeGreaterThan(0);
    expect(screen.queryByText("stale")).not.toBeInTheDocument();
    expect(
      screen.getByText("The link changed after these results were calculated. Recalculate them."),
    ).toBeVisible();
  });

  it("keeps a valid coincident-endpoint project open with unavailable analysis controls", async () => {
    const view = createDemoProjectView();
    if (!view.link || !view.sites[0] || !view.sites[1]) throw new Error("Expected demo path");
    const coincidentSites = [
      view.sites[0],
      { ...view.sites[1], coordinates: [...view.sites[0].coordinates] as [number, number] },
    ];
    const coincidentLink = {
      ...view.link,
      distanceMeters: 0,
      initialBearingDegrees: null,
      pathLossDb: null,
    };

    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={coincidentLink}
        sites={coincidentSites}
        projectRevision={1}
        collapsed={false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
      />,
    );

    expect(
      await screen.findByText(/require distinct endpoints at least 1 metre apart/i),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Acquire COG" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import package" })).toBeDisabled();
  });
});

// The tray's two views are mutually exclusive alternatives, not two independent buttons.
// Rendering them as plain buttons hid that relationship entirely from assistive tech: a
// screen-reader user could not tell which view was showing, that the other existed as an
// alternative, or that the region below belonged to the trigger they just pressed. These
// tests pin the WAI-ARIA tabs contract that carries that meaning (issue #117).
describe("ProfileTray view tabs", () => {
  function renderTray(overrides: { collapsed?: boolean } = {}) {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    render(
      <ProfileTray
        cloudProjectId={scope.projectId}
        userId={scope.userId}
        projectId="project:test"
        scenarioId="baseline"
        link={view.link}
        sites={view.sites}
        projectRevision={1}
        collapsed={overrides.collapsed ?? false}
        onToggle={vi.fn()}
        onCompare={vi.fn()}
        canCompare={false}
      />,
    );
    return {
      profileTab: screen.getByRole("tab", { name: "Path profile" }),
      engineeringTab: screen.getByRole("tab", { name: "Results" }),
    };
  }

  beforeEach(() => {
    scope.projectId = `cloud-profile-${crypto.randomUUID()}`;
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("groups only the view triggers in the tablist, not the surrounding tray controls", () => {
    renderTray();

    // The status pill, Scenarios button and collapse toggle share the tab bar visually but
    // are not alternatives to each other. Sweeping them into the tablist would make a
    // screen reader announce "tab 3 of 5" for a status pill and let arrow keys land on
    // controls that do not switch views.
    const tablist = screen.getByRole("tablist", { name: "Link profile views" });
    expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
    expect(within(tablist).queryByRole("button", { name: "Scenarios" })).not.toBeInTheDocument();
    expect(within(tablist).queryByRole("button", { name: "Hide profile" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Scenarios" })).toBeVisible();
  });

  it("announces exactly one selected tab and moves that selection when the view changes", async () => {
    const user = userEvent.setup();
    const { profileTab, engineeringTab } = renderTray();

    // aria-selected is the only channel through which assistive tech learns which view is
    // showing; the accent underline is invisible to it. Both tabs must always carry the
    // attribute so "not selected" is stated rather than merely absent.
    expect(profileTab).toHaveAttribute("aria-selected", "true");
    expect(engineeringTab).toHaveAttribute("aria-selected", "false");

    await user.click(engineeringTab);

    expect(engineeringTab).toHaveAttribute("aria-selected", "true");
    expect(profileTab).toHaveAttribute("aria-selected", "false");
  });

  it("keeps a single tab stop and lets arrow, Home and End keys move the selection", async () => {
    const user = userEvent.setup();
    const { profileTab, engineeringTab } = renderTray();

    // Roving tabindex: a tab set is one stop in the Tab sequence, and the arrow keys choose
    // within it. Leaving both tabs tabbable would force keyboard users through every view
    // trigger on the way to the tray content.
    expect(profileTab).toHaveAttribute("tabindex", "0");
    expect(engineeringTab).toHaveAttribute("tabindex", "-1");

    profileTab.focus();
    await user.keyboard("{ArrowRight}");

    // Selection follows focus, so arrowing actually switches the view rather than just
    // moving a highlight the user then has to confirm.
    expect(engineeringTab).toHaveFocus();
    expect(engineeringTab).toHaveAttribute("aria-selected", "true");
    expect(engineeringTab).toHaveAttribute("tabindex", "0");
    expect(profileTab).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel", { name: "Results" })).toBeVisible();

    await user.keyboard("{ArrowLeft}");

    expect(profileTab).toHaveFocus();
    expect(profileTab).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{End}");

    expect(engineeringTab).toHaveFocus();
    expect(engineeringTab).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Home}");

    expect(profileTab).toHaveFocus();
    expect(profileTab).toHaveAttribute("aria-selected", "true");
  });

  it("wraps arrow navigation at both ends of the tablist", async () => {
    const user = userEvent.setup();
    const { profileTab, engineeringTab } = renderTray();

    // Wrapping is what the APG specifies for a horizontal tablist; without it a user who
    // arrows past the end gets silence and has no feedback that they reached a boundary.
    profileTab.focus();
    await user.keyboard("{ArrowLeft}");
    expect(engineeringTab).toHaveFocus();

    await user.keyboard("{ArrowRight}");
    expect(profileTab).toHaveFocus();
  });

  it("labels each panel by its tab and points the tab at the panel it controls", async () => {
    const user = userEvent.setup();
    const { profileTab, engineeringTab } = renderTray();

    // The aria-controls/aria-labelledby pair is what tells a screen-reader user that the
    // content below belongs to the trigger they activated, and lets them jump straight to
    // it. Without it the panel is an orphan region somewhere further down the page.
    const profilePanel = screen.getByRole("tabpanel", { name: "Path profile" });
    expect(profileTab).toHaveAttribute("aria-controls", profilePanel.id);
    expect(profilePanel).toHaveAttribute("aria-labelledby", profileTab.id);
    // Only the selected view's panel exists, so the unselected tab must not advertise one.
    expect(screen.queryByRole("tabpanel", { name: "Results" })).not.toBeInTheDocument();

    await user.click(engineeringTab);

    const engineeringPanel = screen.getByRole("tabpanel", { name: "Results" });
    expect(engineeringTab).toHaveAttribute("aria-controls", engineeringPanel.id);
    expect(engineeringPanel).toHaveAttribute("aria-labelledby", engineeringTab.id);
    expect(screen.queryByRole("tabpanel", { name: "Path profile" })).not.toBeInTheDocument();
  });

  it("does not claim to control a panel while the tray is collapsed", () => {
    const { profileTab, engineeringTab } = renderTray({ collapsed: true });

    // A collapsed tray renders no panel at all. A dangling aria-controls IDREF would send
    // a screen-reader user to an element that does not exist.
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
    expect(profileTab).not.toHaveAttribute("aria-controls");
    expect(engineeringTab).not.toHaveAttribute("aria-controls");
  });
});

// The tray is one cell of the workspace grid, painted a stacking level above the side
// panels. When its contents demanded more width than the cell had, CSS grid did not clip
// or scroll them — it let them paint straight over the inspector (#274).
//
// The width the tray gets is decided by the map track, which the user resizes with the
// splitters; it has nothing to do with the window width. So the split inside the tray has
// to be budgeted against the narrowest map track the workspace can ever produce. jsdom
// applies no stylesheet, so the budget is asserted at its source, the way the status-dot
// differentiator is in TopologyExplorer.test.tsx.
describe("ProfileTray cell containment", () => {
  const css = (file: string) =>
    readFileSync(join(process.cwd(), "src/studio/styles", file), "utf8");

  /** Body of the first rule whose selector is exactly `selector`, comments removed. */
  const ruleBody = (sheet: string, selector: string) =>
    (sheet.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? "").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );

  const declaration = (body: string, property: string) =>
    body.match(new RegExp(`(?:^|;)\\s*${property}\\s*:([^;]*)`))?.[1]?.trim() ?? "";

  /** Every `minmax(<floor>, <ceiling>)` in a track list, in order. */
  const minmaxTracks = (trackList: string) =>
    [...trackList.matchAll(/minmax\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/g)].map((match) => ({
      floor: match[1] ?? "",
      ceiling: match[2] ?? "",
    }));

  /** A track length in px. Unitless zero is the only length CSS lets drop its unit. */
  const px = (value: string) => {
    if (value === "0") return 0;
    const parsed = /^(\d+(?:\.\d+)?)px$/.exec(value);
    if (!parsed?.[1]) throw new Error(`Expected a px length, got "${value}"`);
    return Number(parsed[1]);
  };

  it("budgets the chart|results split to fit the narrowest map track", () => {
    const workspaceColumns = declaration(
      ruleBody(css("workspace.css"), ".workspace"),
      "grid-template-columns",
    );
    // Of the five columns — panel / splitter / map / splitter / panel — only the map track
    // is flexible, and its floor is the least width the tray can ever be handed.
    const mapTrack = minmaxTracks(workspaceColumns).find((track) => track.ceiling === "1fr");
    if (!mapTrack) throw new Error("Expected a flexible map track in .workspace");

    const [chart, results] = minmaxTracks(
      declaration(ruleBody(css("profile.css"), ".profile-content"), "grid-template-columns"),
    );
    if (!chart || !results) throw new Error("Expected two minmax tracks in .profile-content");

    // The invariant #274 violated: the split's combined floor was 640px against a 360px
    // cell, so it overflowed and painted over the inspector. Raising the chart floor past
    // the map-track floor reintroduces the bug, which is what this assertion catches.
    expect(px(chart.floor) + px(results.floor)).toBeLessThanOrEqual(px(mapTrack.floor));
    // The results column is the one that absorbs the shortfall, so its floor must be zero;
    // any non-zero floor lets it push back against the cell again.
    expect(px(results.floor)).toBe(0);
    // ...while still reaching a real design width whenever the tray can afford it.
    expect(px(results.ceiling)).toBeGreaterThan(0);
  });

  it("clips the tray to its cell and caps the column it lays the panel out in", () => {
    const tray = ruleBody(css("profile.css"), ".profile-tray");

    // An implicit `auto` column is floored at its item's min-content contribution, so the
    // tray's own column grew past the cell before the panel was ever measured. Declaring
    // it capped is what makes the tray's width, not its contents', authoritative.
    expect(minmaxTracks(declaration(tray, "grid-template-columns"))).toEqual([
      { floor: "0", ceiling: "1fr" },
    ]);
    // The backstop: whatever a tab panel does, a cell may not paint over its neighbour.
    // Safe for the expanded-chart dialog, whose backdrop is position:fixed.
    expect(declaration(tray, "overflow")).toBe("hidden");
  });

  it("caps the content row and scrolls long results inside the tray", () => {
    const profile = css("profile.css");
    const content = ruleBody(profile, ".profile-content");
    const results = ruleBody(profile, ".profile-results");

    // An implicit `auto` row uses the results column's min-content height. The
    // evidence stack is taller than the default tray, so that row used to escape
    // the tray and clip the chart's distance axis and readout at the window edge.
    expect(minmaxTracks(declaration(content, "grid-template-rows"))).toEqual([
      { floor: "0", ceiling: "1fr" },
    ]);
    // Evidence may be longer than the bounded row. It must scroll locally instead
    // of increasing the fixed app shell's scrollable height.
    expect(declaration(results, "min-height")).toBe("0");
    expect(declaration(results, "overflow")).toBe("auto");
  });

  it("never re-cuts the split from the window width while the workspace is a grid", () => {
    const responsive = css("responsive.css");
    // Below 760px the workspace stops being a grid and stacks into a flex column, so the
    // tray spans the window and viewport rules are meaningful again. Above it the tray is
    // sized by the splitters, and keying its split to the window — as the removed 1250px
    // and 1020px overrides did — measures the wrong axis and re-opens #274.
    const stackedAt = responsive.indexOf("@media (max-width: 760px)");
    expect(stackedAt).toBeGreaterThan(-1);
    expect(responsive.slice(0, stackedAt)).not.toMatch(/\.profile-content\s*\{/);
  });
});
