import type { RfCalculationRecord } from "@ayrical-rf/project-core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createDemoProjectView } from "../test/demoProject";
import type { Site } from "../types";
import { Inspector } from "./Inspector";

describe("Inspector", () => {
  it("shows a name-only site without exposing its internal id", () => {
    const site: Site = {
      id: "site:local:eb7a3ea9-b594-4d92-9050-8d8bcf022fa5",
      name: "Test Tower 1",
      coordinates: [-105, 39],
      elevationMeters: null,
      structureHeightMeters: 0,
      status: "planned",
      devices: [],
    };

    render(<Inspector selection={{ kind: "site", id: site.id }} sites={[site]} link={null} />);

    expect(screen.getByText("Site", { selector: ".eyebrow" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Test Tower 1" })).toBeVisible();
    expect(screen.queryByText(site.id, { exact: false })).not.toBeInTheDocument();
  });

  it("keeps a tagged demo site's short code in the site eyebrow", () => {
    const view = createDemoProjectView();
    const site = view.sites[0];
    if (!site) throw new Error("Expected demo site");

    render(
      <Inspector selection={{ kind: "site", id: site.id }} sites={view.sites} link={view.link} />,
    );

    expect(screen.getByText("Site · DEN-001", { selector: ".eyebrow" })).toBeVisible();
  });

  it("shows incomplete RF-chain results without invented signal values", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");

    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={view.link}
      />,
    );

    // Banner state is derived: with no durable calculation it is preliminary/neutral,
    // not a hardcoded claim.
    expect(screen.getByText("Preliminary — geodesic only")).toBeVisible();
    expect(screen.getAllByText("Inputs required")).toHaveLength(2);
    // The RF-chain evidence row honestly reports what is not yet recorded.
    expect(
      screen.getByText("A current, matching scalar budget has not been recorded"),
    ).toBeVisible();
    expect(screen.getByText("Free-space path loss")).toBeVisible();
    expect(screen.queryByText(/example/i)).not.toBeInTheDocument();
    expect(screen.getByText("20 dBm")).toBeVisible();
    expect(screen.getByText("Not separately recorded")).toBeVisible();
    expect(screen.queryByText("11 GHz")).not.toBeInTheDocument();
    expect(screen.getByText("Distance and bearing evidence")).toBeVisible();
    expect(screen.getByText("No model warnings")).toBeInTheDocument();
    expect(screen.getByText(/@ayrical-rf\/web projectView/)).toBeInTheDocument();
    expect(screen.getByText(/RF link Lookout/)).toBeInTheDocument();
  });

  it("shows the persisted design target without presenting it as modeled availability", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");

    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={view.link}
      />,
    );

    expect(screen.getByText("Transmit power")).toBeVisible();
    expect(screen.getByText("20 dBm")).toBeVisible();
    expect(screen.getByText("Availability target")).toBeVisible();
    expect(screen.getByText("99.99%")).toBeVisible();
    const modeledAvailability = screen.getByText("Availability").closest(".metric-card");
    expect(modeledAvailability).not.toBeNull();
    expect(within(modeledAvailability as HTMLElement).getByText("Not modeled")).toBeVisible();
  });

  it("shows a recorded scalar estimate with direction and assumptions, without a service-health claim", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const calculation = {
      id: "synthetic-budget",
      rfLinkId: view.link.id,
      status: "complete",
      model: { id: "scalar-link-budget", version: "1.0.0" },
      inputs: { transmitPowerDbm: 20, pathLossDb: 120 },
      inputChecksum: "sha256:synthetic",
      warnings: [],
    } as unknown as RfCalculationRecord;
    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={{
          ...view.link,
          receiveLevelDbm: -42,
          fadeMarginDb: 28,
          scalarBudgetEvidence: calculation,
        }}
        rfCalculations={[calculation]}
      />,
    );
    expect(screen.getByText("-42.0 dBm")).toBeVisible();
    expect(screen.getByText("28.0 dB")).toBeVisible();
    expect(screen.getAllByText("Not modeled")).toHaveLength(2);
    expect(screen.getByText("Scalar link budget recorded").closest(".status-banner")).toHaveClass(
      "status-banner--neutral",
    );
    await userEvent.setup().click(screen.getByText("Recorded link budget · A → B"));
    expect(screen.getByText(/Path loss may be caller supplied/)).toBeVisible();
    expect(screen.getByText("120 dB")).toBeVisible();
    expect(screen.getByText(/Lookout Mountain → North Ridge POP/)).toBeVisible();
  });

  it("gives a device a real copy control and a humanized status, with no dead menus", () => {
    const view = createDemoProjectView();
    const device = view.sites.flatMap((site) => site.devices)[0];
    if (!device) throw new Error("Expected demo device");

    render(
      <Inspector
        selection={{ kind: "device", id: device.id }}
        sites={view.sites}
        link={view.link}
      />,
    );

    // The decorative Copy glyph is now a real clipboard affordance.
    expect(screen.getByRole("button", { name: "Copy management IP" })).toBeVisible();
    // Status is a human label, never the raw "online"/"planned" enum.
    expect(screen.queryByText("online")).not.toBeInTheDocument();
    expect(screen.queryByText("planned")).not.toBeInTheDocument();
    // The inert "More device actions" menu is gone.
    expect(screen.queryByRole("button", { name: "More device actions" })).not.toBeInTheDocument();
  });

  it("retains honest coordinate provenance in the site view", () => {
    const view = createDemoProjectView();
    const site = view.sites[0];
    if (!site) throw new Error("Expected demo site");

    render(
      <Inspector selection={{ kind: "site", id: site.id }} sites={view.sites} link={view.link} />,
    );

    expect(screen.getByText("Coordinate source")).toBeVisible();
    expect(screen.getByText("Manual")).toBeVisible();
    expect(screen.queryByText("Surveyed")).not.toBeInTheDocument();
  });

  it("shows unknown ground elevation as absent while preserving real zero", () => {
    const view = createDemoProjectView();
    const unknownSite = view.sites[0];
    const seaLevelSite = view.sites[1];
    if (!unknownSite || !seaLevelSite) throw new Error("Expected demo sites");
    unknownSite.elevationMeters = null;
    seaLevelSite.elevationMeters = 0;

    const { rerender } = render(
      <Inspector
        selection={{ kind: "site", id: unknownSite.id }}
        sites={view.sites}
        link={view.link}
      />,
    );
    const unknownMetric = screen.getByText("Ground elevation").closest(".metric-card");
    expect(unknownMetric).not.toBeNull();
    expect(within(unknownMetric as HTMLElement).getByText("—")).toBeVisible();

    rerender(
      <Inspector
        selection={{ kind: "site", id: seaLevelSite.id }}
        sites={view.sites}
        link={view.link}
      />,
    );
    const seaLevelMetric = screen.getByText("Ground elevation").closest(".metric-card");
    expect(seaLevelMetric).not.toBeNull();
    expect(within(seaLevelMetric as HTMLElement).getByText("0 m")).toBeVisible();
  });

  it("surfaces stale durable RF evidence instead of reporting it as current", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const calculation = {
      id: "calculation:stale",
      rfLinkId: view.link.id,
      status: "stale",
      model: { id: "ntia-itm-point-to-point" },
    } as RfCalculationRecord;

    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={view.link}
        rfCalculations={[calculation]}
      />,
    );

    expect(screen.getByText("Results need updating")).toBeVisible();
    // A stale record can never read as current: the "recorded calculation is current"
    // evidence row is contradicted, and the banner states the recalculation need plainly.
    expect(
      screen.getByText(
        "The link changed after these results were calculated. Recalculate before using them.",
      ),
    ).toBeVisible();
    expect(screen.getByText("Recorded calculation is current")).toBeVisible();
  });

  it("uses ledger commit order so an Inspector retry clears superseded stale history", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const stale = {
      id: "calculation:stale",
      rfLinkId: view.link.id,
      status: "stale",
      model: { id: "free-space-path-loss" },
    } as RfCalculationRecord;
    const complete = {
      id: "calculation:complete",
      rfLinkId: view.link.id,
      status: "complete",
      model: { id: "free-space-path-loss" },
    } as RfCalculationRecord;

    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={view.link}
        rfCalculations={[stale, complete]}
        rfCalculationCommitOrder={
          new Map([
            [stale.id, 1],
            [complete.id, 2],
          ])
        }
      />,
    );

    expect(screen.getByText("Free-space path loss recorded")).toBeVisible();
    expect(screen.queryByText("Results need updating")).not.toBeInTheDocument();
  });

  it("explains missing result information without exposing backend fields", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const calculation = {
      id: "calculation:blocked",
      rfLinkId: view.link.id,
      status: "blocked",
      model: { id: "average-terrain-diffraction" },
      missingInputs: [
        {
          path: "inputs.terrainModel",
          reason:
            "Required input is missing: terrain geometry classification (only average terrain is supported).",
          requiredBy: ["average-terrain-diffraction"],
        },
      ],
    } as RfCalculationRecord;

    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={view.link}
        rfCalculations={[calculation]}
      />,
    );

    const banner = screen.getByText("More information needed").closest(".status-banner");
    expect(banner).toHaveClass("status-banner--warn");
    expect(screen.getByRole("heading", { name: "Confidence" })).toBeVisible();
    expect(screen.queryByText(/engineering confidence/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Ayrical RF Studio needs a terrain type before it can calculate diffraction results. Average terrain is the only supported option right now.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/inputs\.terrainModel/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Recorded calculation blocked/)).not.toBeInTheDocument();
  });

  it("discloses redacted technical context for a failed recorded calculation", async () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const calculation = {
      id: "calculation:failed",
      rfLinkId: view.link.id,
      status: "failed",
      model: { id: "ntia-itm-point-to-point" },
      failure: {
        code: "ITM_NATIVE_COMMAND_FAILED",
        message: "Native failure at /Users/customer/private.rfstudio for input 123.",
      },
    } as RfCalculationRecord;

    render(
      <Inspector
        selection={{ kind: "link", id: view.link.id }}
        sites={view.sites}
        link={view.link}
        rfCalculations={[calculation]}
      />,
    );

    expect(screen.getByText("Results couldn't be calculated")).toBeVisible();
    await userEvent.setup().click(screen.getByText("Technical details"));
    expect(screen.getByText("ITM_NATIVE_COMMAND_FAILED", { exact: false })).toBeVisible();
    expect(screen.getByText(/\[path\].*\[number\]/)).toBeVisible();
    expect(screen.queryByText(/\/Users\/customer/)).not.toBeInTheDocument();
  });
});

// The device/site "status" field is NOT telemetry: projectView.ts derives it from
// whether the site's tags contain the string "planned". Nothing is ever pinged. These
// tests hold the presentation to that truth — it must reflect the real value, be
// readable without colour, and never borrow the vocabulary reserved for computed
// engineering evidence (issue #124).
describe("Inspector device and site status", () => {
  function siteWithDevices(status: "online" | "planned"): Site {
    return {
      id: `site:${status}`,
      name: `Site ${status}`,
      code: "SITE-1",
      coordinates: [-105, 39],
      elevationMeters: 1600,
      structureHeightMeters: 30,
      status,
      devices: [
        {
          id: `device:${status}`,
          name: "Radio A",
          model: "Demo 11",
          managementIp: "10.0.0.1",
          status,
        },
      ],
    };
  }

  it("shows each device's real status as text in the site's device list", () => {
    // Regression: this slot was a hardcoded-mint `Activity` heartbeat that was never
    // bound to device.status, so a device that does not physically exist yet rendered
    // identically to a deployed one. The state must be readable, and it must be the
    // device's own.
    const planned = siteWithDevices("planned");
    const { unmount } = render(
      <Inspector selection={{ kind: "site", id: planned.id }} sites={[planned]} link={null} />,
    );

    const plannedCard = screen.getByText("Radio A").closest(".device-card");
    expect(plannedCard).not.toBeNull();
    expect(within(plannedCard as HTMLElement).getByText("Planned")).toBeVisible();
    expect(within(plannedCard as HTMLElement).queryByText("Existing")).not.toBeInTheDocument();

    unmount();
    const existing = siteWithDevices("online");
    render(
      <Inspector selection={{ kind: "site", id: existing.id }} sites={[existing]} link={null} />,
    );

    const existingCard = screen.getByText("Radio A").closest(".device-card");
    expect(existingCard).not.toBeNull();
    expect(within(existingCard as HTMLElement).getByText("Existing")).toBeVisible();
  });

  it("never labels a site 'Online', which claims a check the app never makes", () => {
    // "Online" reads as live reachability. What was actually established is that the
    // site's tags do not contain "planned". "Existing" is the claim we can support.
    const existing = siteWithDevices("online");
    render(
      <Inspector selection={{ kind: "site", id: existing.id }} sites={[existing]} link={null} />,
    );

    const statusCard = screen.getByText("Status").closest(".metric-card");
    expect(statusCard).not.toBeNull();
    expect(within(statusCard as HTMLElement).getByText("Existing")).toBeVisible();
    expect(screen.queryByText("Online")).not.toBeInTheDocument();
  });

  it("does not tint an existing site with the mint tone reserved for engineering-good", () => {
    // tokens.css reserves mint for a computed "healthy link". A site whose tags happen
    // not to say "planned" has passed no engineering check, so it earns no tint — that
    // is what keeps a green metric card meaningful everywhere else in the inspector.
    const existing = siteWithDevices("online");
    render(
      <Inspector selection={{ kind: "site", id: existing.id }} sites={[existing]} link={null} />,
    );

    // `Metric` puts the tone class on the value element, so assert there — the wrapper
    // card never carries it and would pass this vacuously.
    const statusCard = screen.getByText("Status").closest(".metric-card");
    expect(statusCard).not.toBeNull();
    const value = within(statusCard as HTMLElement).getByText("Existing");
    expect(value.tagName).toBe("STRONG");
    expect(value).not.toHaveClass("metric-card--good");
    expect(value.className).toBe("");
  });

  it("states where a device's status came from instead of asserting it is healthy", () => {
    // The banner previously used severity "ok" — the same mint/"OK" a link earns from
    // recorded RF evidence in this very file. Two very different evidentiary bars must
    // not share one signal, and the reader needs to know this is planning data.
    const existing = siteWithDevices("online");
    const device = existing.devices[0];
    if (!device) throw new Error("Expected device");
    render(
      <Inspector selection={{ kind: "device", id: device.id }} sites={[existing]} link={null} />,
    );

    const banner = screen.getByText("Site state: Existing").closest(".status-banner");
    expect(banner).not.toBeNull();
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveTextContent(/the device is not monitored/i);
    expect(banner).not.toHaveClass("status-banner--ok");
  });

  it("shows the backup-egress planning caveat instead of presenting inventory as failover", () => {
    const view = createDemoProjectView();
    const device = view.sites
      .flatMap((site) => site.devices)
      .find(({ name }) => name === "Demo Backup Egress");
    if (!device) throw new Error("Expected backup-egress demo device");

    render(
      <Inspector
        selection={{ kind: "device", id: device.id }}
        sites={view.sites}
        link={view.link}
      />,
    );

    expect(screen.getByText("Site state: Existing")).toBeVisible();
    expect(screen.getByText("Planning notes")).toBeVisible();
    const planningNotes = screen.getByText(/Planned backup egress only/i);
    expect(planningNotes).toBeVisible();
    expect(planningNotes.closest(".property-list__planning-notes")).not.toBeNull();
    expect(screen.getByText(/are not modeled/i)).toBeVisible();
  });
});
