import { PROJECT_SCHEMA_VERSION, type ProjectState } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  ExportLimitError,
  escapeXml,
  exportProjectGeoJson,
  exportProjectKml,
} from "../src/index.js";

const NOW = "2026-07-14T20:00:00.000Z";
const provenance = {
  method: "manual" as const,
  actorId: "user:private-actor",
  recordedAt: NOW,
  source: "private-source-system",
  notes: "provenance-secret",
};

function projectState(): ProjectState {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    project: {
      id: "project:stable-secret",
      name: "Customer Microwave Plan",
      description: "project-secret-description",
      lifecycleState: "proposed",
      createdAt: NOW,
      updatedAt: NOW,
      tags: ["project-secret-tag"],
    },
    scenarios: [
      {
        id: "scenario:stable-secret",
        name: "Baseline",
        state: "draft",
        provenance,
      },
    ],
    sites: [
      {
        id: "site:bravo-secret-id",
        scenarioId: "scenario:stable-secret",
        name: "Bravo & Ridge",
        location: { latitude: 40, longitude: -104, altitudeM: 1700 },
        structureType: "tower",
        structureHeightM: 35,
        groundElevationM: 1698,
        address: "42 Private Road",
        notes: "<script>fetch('https://evil.invalid')</script>\u0001",
        tags: ["private-site-tag"],
        provenance,
      },
      {
        id: "site:alpha-secret-id",
        scenarioId: "scenario:stable-secret",
        name: "Alpha </name><NetworkLink><Link><href>https://evil.invalid</href></Link>",
        location: { latitude: 39, longitude: -105 },
        structureType: "building",
        tags: [],
        provenance,
      },
    ],
    equipment: [
      {
        id: "equipment:private-model-id",
        catalogPin: {
          schemaVersion: "1.0.0",
          recordType: "product",
          recordId: "product:private-model-id",
          revision: 1,
        },
        displayName: "Private Manufacturer Secret Model",
        provenance,
      },
      {
        id: "equipment:private-antenna-id",
        catalogPin: {
          schemaVersion: "1.0.0",
          recordType: "product",
          recordId: "product:private-antenna-id",
          revision: 1,
        },
        displayName: "Private Manufacturer Secret Antenna",
        provenance,
      },
    ],
    devices: [
      {
        id: "device:private-radio-id",
        scenarioId: "scenario:stable-secret",
        siteId: "site:alpha-secret-id",
        name: "Private radio name",
        role: "radio",
        equipmentId: "equipment:private-model-id",
        serialNumber: "SERIAL-SECRET",
        assetTag: "ASSET-SECRET",
        firmwareVersion: "FIRMWARE-SECRET",
        notes: "device-secret-notes",
        provenance,
      },
      {
        id: "device:other-private-id",
        scenarioId: "scenario:stable-secret",
        siteId: "site:bravo-secret-id",
        name: "Other private radio",
        role: "radio",
        equipmentId: "equipment:private-model-id",
        provenance,
      },
    ],
    interfaces: [
      {
        id: "interface:private-id",
        deviceId: "device:private-radio-id",
        name: "management0",
        kind: "ethernet",
        macAddress: "00:11:22:33:44:55",
        vlanIds: [666],
        provenance,
      },
    ],
    ipPrefixes: [
      {
        id: "prefix:private-id",
        scenarioId: "scenario:stable-secret",
        cidr: "10.66.0.0/24",
        provenance,
      },
    ],
    ipAddresses: [
      {
        id: "ip:private-id",
        address: "10.66.0.1",
        interfaceId: "interface:private-id",
        prefixId: "prefix:private-id",
        role: "management",
        provenance,
      },
    ],
    rfLinks: [
      {
        id: "link:stable-secret-id",
        scenarioId: "scenario:stable-secret",
        name: "Alpha <> Bravo & Main",
        kind: "licensed-microwave",
        endpointA: {
          siteId: "site:alpha-secret-id",
          deviceId: "device:private-radio-id",
          interfaceId: "interface:private-id",
          antennaEquipmentId: "equipment:private-antenna-id",
          antennaHeightM: 20,
        },
        endpointB: {
          siteId: "site:bravo-secret-id",
          deviceId: "device:other-private-id",
          antennaHeightM: 30,
        },
        frequencyMHz: 11_175,
        channelWidthMHz: 40,
        txPowerDbm: 18,
        polarization: "vertical",
        targetAvailabilityPercent: 99.99,
        state: "proposed",
        provenance,
      },
    ],
    rfDesigns: [],
    rfCalculations: [],
    attachments: [],
  };
}

const CUSTOMER_SECRETS = [
  "project:stable-secret",
  "scenario:stable-secret",
  "site:alpha-secret-id",
  "link:stable-secret-id",
  "device:private-radio-id",
  "interface:private-id",
  "equipment:private-model-id",
  "equipment:private-antenna-id",
  "device:other-private-id",
  "SERIAL-SECRET",
  "ASSET-SECRET",
  "FIRMWARE-SECRET",
  "00:11:22:33:44:55",
  "10.66.0.1",
  "10.66.0.0/24",
  "42 Private Road",
  "private-site-tag",
  "user:private-actor",
  "private-source-system",
  "provenance-secret",
];

describe("customer-safe project exports", () => {
  it("defaults GeoJSON to customer-safe, export-local identifiers", () => {
    const artifact = exportProjectGeoJson(projectState());
    expect(artifact.securityProfile).toBe("customer");
    expect(artifact.fileExtension).toBe(".geojson");
    expect(artifact.includedSites).toBe(2);
    expect(artifact.includedLinks).toBe(1);
    for (const secret of CUSTOMER_SECRETS) expect(artifact.content).not.toContain(secret);

    const parsed = JSON.parse(artifact.content) as {
      type: string;
      properties: Record<string, unknown>;
      features: Array<{ id: string; properties: Record<string, unknown> }>;
    };
    expect(parsed.type).toBe("FeatureCollection");
    expect(parsed.properties.securityProfile).toBe("customer");
    expect(parsed.features.map((feature) => feature.id)).toEqual(["site-1", "site-2", "link-1"]);
    expect(parsed.features[2]?.properties).toMatchObject({
      featureType: "rfLink",
      endpointA: expect.stringContaining("Alpha"),
      endpointB: "Bravo & Ridge",
      frequencyMHz: 11_175,
      distanceKm: 140.447,
    });
  });

  it("omits unknown GeoJSON altitude without erasing a measured sea-level elevation", () => {
    const state = projectState();
    const bravo = state.sites.find(({ id }) => id === "site:bravo-secret-id");
    if (!bravo) throw new Error("expected Bravo fixture");
    delete bravo.location.altitudeM;
    bravo.groundElevationM = 0;

    const parsed = JSON.parse(exportProjectGeoJson(state).content) as {
      features: Array<{ geometry: { type: string; coordinates: unknown } }>;
    };
    expect(parsed.features.map(({ geometry }) => geometry)).toEqual([
      { type: "Point", coordinates: [-105, 39] },
      { type: "Point", coordinates: [-104, 40, 0] },
      {
        type: "LineString",
        coordinates: [
          [-105, 39],
          [-104, 40, 0],
        ],
      },
    ]);
  });

  it("keeps KML ground clamping for unknown altitude and absolute mode for real zero", () => {
    const state = projectState();
    const bravo = state.sites.find(({ id }) => id === "site:bravo-secret-id");
    if (!bravo) throw new Error("expected Bravo fixture");
    delete bravo.location.altitudeM;
    bravo.groundElevationM = 0;

    const content = exportProjectKml(state).content;
    expect(content).toContain(
      "<altitudeMode>clampToGround</altitudeMode><coordinates>-105,39</coordinates>",
    );
    expect(content).toContain(
      "<altitudeMode>absolute</altitudeMode><coordinates>-104,40,0</coordinates>",
    );
  });

  it("escapes malicious KML names and never creates remote/evaluated KML elements", () => {
    const artifact = exportProjectKml(projectState());
    expect(artifact.securityProfile).toBe("customer");
    expect(artifact.content).toContain("Alpha &lt;/name&gt;&lt;NetworkLink&gt;");
    expect(artifact.content).toContain("Alpha &lt;&gt; Bravo &amp; Main");
    expect(artifact.content).not.toContain("<NetworkLink>");
    expect(artifact.content).not.toContain("<href>");
    expect(artifact.content).not.toContain("<script>");
    expect(artifact.content).toContain(
      "<altitudeMode>relativeToGround</altitudeMode><coordinates>-105,39,20 -104,40,30</coordinates>",
    );
    expect(artifact.content).toContain(
      "<altitudeMode>clampToGround</altitudeMode><coordinates>-105,39</coordinates>",
    );
    for (const secret of CUSTOMER_SECRETS) expect(artifact.content).not.toContain(secret);
  });

  it("is deterministic even when input collection order changes", () => {
    const first = projectState();
    const reordered = projectState();
    reordered.sites.reverse();
    reordered.rfLinks.reverse();
    expect(exportProjectGeoJson(first).content).toBe(exportProjectGeoJson(reordered).content);
    expect(exportProjectKml(first).content).toBe(exportProjectKml(reordered).content);
  });

  it("reports missing endpoints without leaking internal IDs in customer warnings", () => {
    const state = projectState();
    const link = state.rfLinks[0];
    if (!link) throw new Error("expected link fixture");
    link.endpointB.siteId = "site:missing-secret-id";
    expect(() => exportProjectGeoJson(state)).toThrow();
    const artifact = exportProjectGeoJson(state, { validationMode: "best-effort" });
    expect(artifact.includedLinks).toBe(0);
    expect(artifact.warnings).toEqual([
      expect.objectContaining({ code: "link-endpoint-missing", entityType: "rfLink" }),
    ]);
    expect(artifact.warnings[0]).not.toHaveProperty("entityId");
    expect(JSON.stringify(artifact.warnings)).not.toContain("site:missing-secret-id");
  });

  it("omits invalid site geometry and invalid RF engineering values", () => {
    const invalidSiteState = projectState();
    const firstSite = invalidSiteState.sites[0];
    if (!firstSite) throw new Error("expected site fixture");
    firstSite.location.latitude = 999;
    expect(() => exportProjectGeoJson(invalidSiteState)).toThrow();
    const invalidSiteArtifact = exportProjectGeoJson(invalidSiteState, {
      validationMode: "best-effort",
    });
    expect(invalidSiteArtifact.includedSites).toBe(1);
    expect(invalidSiteArtifact.includedLinks).toBe(0);
    expect(invalidSiteArtifact.warnings.map(({ code }) => code)).toEqual([
      "invalid-site-location",
      "link-endpoint-location-invalid",
    ]);

    const invalidLinkState = projectState();
    const firstLink = invalidLinkState.rfLinks[0];
    if (!firstLink) throw new Error("expected link fixture");
    firstLink.frequencyMHz = Number.NaN;
    expect(() => exportProjectKml(invalidLinkState)).toThrow();
    const invalidLinkArtifact = exportProjectKml(invalidLinkState, {
      validationMode: "best-effort",
    });
    expect(invalidLinkArtifact.includedLinks).toBe(0);
    expect(invalidLinkArtifact.warnings[0]?.code).toBe("invalid-link-data");
  });
});

describe("internal project exports", () => {
  it("includes sensitive engineering metadata only after explicit opt-in", () => {
    const artifact = exportProjectGeoJson(projectState(), { securityProfile: "internal" });
    expect(artifact.content).toContain("project:stable-secret");
    expect(artifact.content).toContain("site:alpha-secret-id");
    expect(artifact.content).toContain("device:private-radio-id");
    expect(artifact.content).toContain("42 Private Road");
    expect(artifact.content).toContain("user:private-actor");
    // The export remains topology-focused, not a dump of device/IP inventory.
    expect(artifact.content).not.toContain("SERIAL-SECRET");
    expect(artifact.content).not.toContain("10.66.0.1");
  });

  it("sanitizes XML controls and reports truncation with IDs in internal mode", () => {
    const artifact = exportProjectKml(projectState(), {
      securityProfile: "internal",
      limits: { maxTextCharacters: 24 },
    });
    expect(artifact.content).not.toContain("\u0001");
    expect(artifact.warnings).toContainEqual(
      expect.objectContaining({ code: "text-truncated", entityId: "site:bravo-secret-id" }),
    );
  });
});

describe("export bounds and primitives", () => {
  it("enforces entity, text, output, and hard resource limits", () => {
    expect(() => exportProjectKml(projectState(), { limits: { maxSites: 1 } })).toThrow(
      ExportLimitError,
    );
    expect(() => exportProjectKml(projectState(), { limits: { maxOutputBytes: 100 } })).toThrow(
      /output limit/,
    );
    expect(() =>
      exportProjectKml(projectState(), { limits: { maxSites: Number.MAX_SAFE_INTEGER } }),
    ).toThrow(/maxSites/);
  });

  it("escapes all XML metacharacters", () => {
    expect(escapeXml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
  });
});
