import { createTerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { terrainLinkContext } from "../domain/terrainWorkflow";
import type { PlannedLink, Site } from "../types";
import { ProfileTray } from "./ProfileTray";

const mocks = vi.hoisted(() => ({ replay: vi.fn(), latest: vi.fn() }));
vi.mock("../domain/cogAcquisition", () => ({
  replayCogEvidence: mocks.replay,
  acquireCogTerrain: vi.fn(),
}));
vi.mock("../domain/rfAudit", () => ({ latestTerrainDesign: mocks.latest }));
vi.mock("./ProfileChart", () => ({ ProfileChart: () => null }));
vi.mock("../domain/terrainPersistence", () => ({
  loadTerrainProfile: async () => undefined,
  persistTerrainProfile: vi.fn(),
}));
vi.mock("../domain/itmClient", () => ({
  getItmEngineCapability: () => ({ available: true }),
  calculateItmPointToPoint: vi.fn(),
  ITM_IMPLEMENTATION: "wasm",
  ITM_MODEL_NAME: "ITM",
  ITM_SOURCE_COMMIT: "commit",
  ITM_SOURCE_REPOSITORY: "source",
}));
const sites: Site[] = [
  {
    id: "a",
    name: "A",
    coordinates: [-96.9995, 34.9995],
    elevationMeters: null,
    structureHeightMeters: 40,
    status: "planned",
    devices: [],
  },
  {
    id: "b",
    name: "B",
    coordinates: [-96.9795, 34.9995],
    elevationMeters: null,
    structureHeightMeters: 40,
    status: "planned",
    devices: [],
  },
];
const link: PlannedLink = {
  id: "link",
  name: "Path",
  endpointIds: ["a", "b"],
  antennaHeightsMetersAgl: [40, 40],
  frequencyGhz: 5.8,
  channelMhz: 20,
  distanceMeters: 1800,
  initialBearingDegrees: null,
  pathLossDb: null,
  capacityMbps: null,
  availability: null,
  receiveLevelDbm: null,
  fadeMarginDb: null,
  status: "draft",
  analysisStatus: "preliminary",
  geodesicEvidence: {
    calculationId: "geo",
    calculationVersion: "1",
    implementation: "fixture",
    assumptions: [],
    warnings: [],
    provenance: [],
  },
};
function setup() {
  const { plan } = terrainLinkContext(link, sites);
  const sourceSha = "a".repeat(64);
  const date = "2026-09-21T00:00:00.000Z";
  const terrain = createTerrainProfilePackage({
    id: "terrain",
    linkId: link.id,
    generatedAt: date,
    providerId: "project-cog-range",
    ...plan,
    samples: plan.samples.map((sample) => ({
      ...sample,
      elevationMeters: 1500,
      source: {
        providerId: "project-cog-range",
        datasetName: "fixture",
        serviceVersion: "1",
        endpoint: `urn:sha256:${sourceSha}`,
        retrievedAt: date,
        rasterId: 0,
        acquisitionDate: null,
        resolutionMeters: null,
        responseSha256: sourceSha,
        raster: {
          horizontalCrs: 4326,
          verticalCrs: 5703,
          verticalUnits: "metre",
          datumPolicy: "preserve-source-no-transformation",
          resampling: "nearest-neighbor",
          rasterType: "pixel-is-area",
          pixelWidthDegrees: 0.001,
          pixelHeightDegrees: 0.001,
          width: 32,
          height: 16,
          column: sample.index,
          row: 0,
          status: "value",
        },
      },
    })),
    diagnostics: { complete: true, missingSampleCount: 0, coverageGaps: [], warnings: [] },
    cogEvidence: {
      kind: "cog-range-v1",
      sha256: "b".repeat(64),
      byteSize: 100,
      projectId: "cloud",
      sources: [
        {
          kind: "project-cog-v1",
          projectId: "cloud",
          sha256: sourceSha,
          byteSize: 100,
          name: "fixture",
          surface: "terrain",
          retrievedAt: date,
          vertical: { crs: 5703, units: "metre", basis: "tiff" },
        },
      ],
    },
  });
  mocks.latest.mockReturnValue({ terrain, design: { id: "design", status: "ready" } });
  const record = vi.fn(async () => ({ ok: true, message: "recorded" }));
  render(
    <ProfileTray
      projectId="local"
      cloudProjectId="cloud"
      userId="alice"
      scenarioId="baseline"
      link={link}
      sites={sites}
      projectRevision={1}
      collapsed={false}
      onToggle={() => {}}
      onCompare={() => {}}
      canCompare={false}
      onRecordEngineeringModels={record}
    />,
  );
  return record;
}
afterEach(() => vi.clearAllMocks());
it("does not record transient missing-terrain audits while durable byte replay is pending", async () => {
  let resolve!: () => void;
  mocks.replay.mockReturnValue(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  const record = setup();
  await waitFor(() => expect(mocks.replay).toHaveBeenCalledOnce());
  expect(record).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Run ITM" })).toBeNull();
  await act(async () => resolve());
  await screen.findByRole("button", { name: "Run ITM" });
  await waitFor(() => expect(record).toHaveBeenCalledOnce());
});
it("withholds calculation and automatic audit writes when stored evidence is unavailable", async () => {
  mocks.replay.mockRejectedValue(new Error("evidence bytes unavailable"));
  const record = setup();
  await screen.findByText(/evidence bytes unavailable/);
  expect(record).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Run ITM" })).toBeNull();
});
