import { createEmptyProject } from "@ayrical-rf/project-core";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ScenarioFieldTable,
  scenarioRecordNameKey,
  scenarioRecordNames,
} from "./ScenarioFieldTable";

describe("scenario field values", () => {
  it("distinguishes a rebind between same-named ports and preserves free text that happens to equal an ID", () => {
    render(
      <ScenarioFieldTable
        caption="Port reassignment"
        beforeLabel="Baseline"
        afterLabel="Alternative"
        beforeNames={
          new Map([
            [scenarioRecordNameKey("interface", "port-a"), "Wireless @ Radio @ Hill"],
            [scenarioRecordNameKey("interface", "port-b"), "Wireless @ Radio @ Hill"],
          ])
        }
        fields={[
          { path: "endpointA.interfaceId", before: "port-a", after: "port-b" },
          { path: "notes", before: "port-a", after: "port-b" },
          { path: "endpointA.mechanicalTiltDeg", before: 0, after: -2 },
        ]}
      />,
    );
    const port = screen.getByRole("row", { name: /End A · Interface/ });
    expect(within(port).getByText("Wireless @ Radio @ Hill (port-a)")).toBeVisible();
    expect(within(port).getByText("Wireless @ Radio @ Hill (port-b)")).toBeVisible();
    const notes = screen.getByRole("row", { name: /Notes/ });
    expect(within(notes).getByText("port-a")).toBeVisible();
    expect(within(notes).getByText("port-b")).toBeVisible();
    expect(screen.getByRole("rowheader", { name: "End A · Mechanical tilt (°)" })).toBeVisible();
  });
  it("names references and units inside a newly added endpoint while showing absent values explicitly", () => {
    render(
      <ScenarioFieldTable
        caption="New endpoint"
        beforeLabel="Before"
        afterLabel="After"
        beforeNames={
          new Map([
            [scenarioRecordNameKey("site", "site-a"), "Hill"],
            [scenarioRecordNameKey("device", "radio-a"), "Backhaul radio @ Hill"],
          ])
        }
        fields={[
          {
            path: "endpointA",
            before: null,
            after: { siteId: "site-a", deviceId: "radio-a", antennaHeightM: 25 },
          },
        ]}
      />,
    );
    const row = screen.getByRole("row", { name: /End A Not set/ });
    expect(within(row).getByText("Not set")).toBeVisible();
    expect(
      within(row).getByText("Site: Hill; Device: Backhaul radio @ Hill; Antenna height (m): 25"),
    ).toBeVisible();
  });
  it("resolves names by entity type when a site and device use the same local ID", () => {
    const provenance = {
      method: "manual" as const,
      actorId: "review",
      recordedAt: "2026-09-07T12:00:00.000Z",
    };
    const state = createEmptyProject({
      projectId: "review",
      name: "Review",
      actorId: provenance.actorId,
      createdAt: provenance.recordedAt,
    });
    state.sites.push({
      id: "shared-id",
      scenarioId: "baseline",
      name: "Hill",
      location: { latitude: 40, longitude: -105 },
      tags: [],
      provenance,
    });
    state.devices.push({
      id: "shared-id",
      scenarioId: "baseline",
      siteId: "shared-id",
      name: "Radio",
      role: "radio",
      provenance,
    });
    render(
      <ScenarioFieldTable
        caption="Typed references"
        beforeLabel="Before"
        afterLabel="After"
        beforeNames={scenarioRecordNames(state)}
        fields={[
          {
            path: "endpointA",
            before: null,
            after: { siteId: "shared-id", deviceId: "shared-id" },
          },
        ]}
      />,
    );
    expect(screen.getByText("Site: Hill; Device: Radio @ Hill")).toBeVisible();
  });
});
