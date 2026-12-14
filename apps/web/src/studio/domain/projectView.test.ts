import {
  assertProjectLedgerIntegrity,
  createEmptyProject,
  createProjectLedger,
  currentState,
  exportProjectJson,
  importProjectJson,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { createDemoLedger, createDemoProjectView, createProjectView } from "../test/demoProject";

describe("portable project view adapter", () => {
  it("builds a valid IP-level project and deterministic portable package", () => {
    const ledger = createDemoLedger();
    const state = currentState(ledger);

    expect(() => assertProjectLedgerIntegrity(ledger)).not.toThrow();
    expect(state.sites).toHaveLength(2);
    expect(state.equipment).toHaveLength(6);
    expect(state.devices).toHaveLength(6);
    expect(state.interfaces).toHaveLength(6);
    expect(state.ipAddresses).toHaveLength(6);
    expect(exportProjectJson(importProjectJson(exportProjectJson(ledger)))).toBe(
      exportProjectJson(ledger),
    );
  });

  it("derives geometry and free-space loss while leaving incomplete RF results absent", () => {
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected the demonstration link");

    // Canonical SI: the view carries metres only (~10–20 mi = 16.1–32.2 km).
    expect(view.link.distanceMeters).toBeGreaterThan(16_000);
    expect(view.link.distanceMeters).toBeLessThan(32_200);
    expect(view.link.receiveLevelDbm).toBeNull();
    expect(view.link.fadeMarginDb).toBeNull();
    expect(view.link.status).toBe("draft");
    expect(view.link.pathLossDb).toBeGreaterThan(0);
    expect(view.link.initialBearingDegrees).not.toBeNull();
    expect(view.link.capacityMbps).toBeNull();
    expect(view.link.availability).toBeNull();
    expect(view.link.txPowerDbm).toBe(20);
    expect(view.link.targetAvailabilityPercent).toBe(99.99);
    expect(view.link.geodesicEvidence.assumptions.length).toBeGreaterThan(0);
    expect(view.link.geodesicEvidence.provenance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: "site-lookout" }),
        expect.objectContaining({ sourceId: "site-north-ridge" }),
        expect.objectContaining({ sourceId: "link-lookout-north" }),
      ]),
    );
    expect(view.link.geodesicEvidence.implementation).toContain("@ayrical-rf/web");
    expect(view.link.geodesicEvidence.provenance).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ sourceId: "demo-project-v1" })]),
    );
    expect(view.scenarios).toEqual([
      expect.objectContaining({
        id: "baseline",
        siteCount: 2,
        deviceCount: 6,
        linkCount: 1,
        calculationCount: 0,
      }),
    ]);
    expect(view.sites.every((site) => site.coordinateSource === "Manual")).toBe(true);
  });

  it("records PTMP access and backup-egress intent without changing the microwave backhaul", () => {
    const state = currentState(createDemoLedger());
    const ptmp = state.devices.find(({ id }) => id === "dev-lookout-ptmp-ap");
    const standby = state.devices.find(({ id }) => id === "dev-lookout-standby");
    const ptmpEquipment = state.equipment.find(({ id }) => id === ptmp?.equipmentId);
    const standbyEquipment = state.equipment.find(({ id }) => id === standby?.equipmentId);

    expect(ptmp).toMatchObject({
      siteId: "site-lookout",
      name: "South Sector PTMP AP",
      role: "radio",
    });
    expect(ptmp?.notes).toContain("capacity are not modeled");
    expect(ptmpEquipment?.overrides?.fields).toMatchObject({
      networkFunction: "ptmp-access-point",
      sectorLabel: "South sector",
      beamwidthDeg: 90,
      subscriberCapacity: "not-modeled",
    });
    expect(standby).toMatchObject({
      siteId: "site-lookout",
      name: "Demo Backup Egress",
      role: "router",
    });
    expect(standby?.notes).toContain("Automatic failover");
    expect(standbyEquipment?.overrides?.fields).toMatchObject({
      networkFunction: "backup-egress",
      failoverConfiguration: "not-recorded",
      routingPolicy: "not-recorded",
    });
    expect(state.interfaces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ deviceId: ptmp?.id, name: "sector-1", kind: "wireless" }),
        expect.objectContaining({ deviceId: standby?.id, name: "backup-wan", kind: "ethernet" }),
      ]),
    );
    expect(state.ipAddresses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          address: "10.42.1.21",
          interfaceId: "interface:dev-lookout-ptmp-ap",
        }),
        expect.objectContaining({
          address: "10.42.1.253",
          interfaceId: "interface:dev-lookout-standby",
        }),
      ]),
    );
    expect(state.rfLinks).toEqual([
      expect.objectContaining({
        kind: "licensed-microwave",
        endpointA: expect.objectContaining({ deviceId: "dev-lookout-radio" }),
        endpointB: expect.objectContaining({ deviceId: "dev-ridge-radio" }),
      }),
    ]);
  });

  it("keeps unknown site elevation absent while preserving measured sea level", () => {
    const state = currentState(createDemoLedger());
    const unknownSite = state.sites[0];
    const seaLevelSite = state.sites[1];
    if (!unknownSite || !seaLevelSite) throw new Error("Expected demonstration sites");
    delete unknownSite.location.altitudeM;
    delete unknownSite.groundElevationM;
    delete seaLevelSite.location.altitudeM;
    seaLevelSite.groundElevationM = 0;

    const view = createProjectView(createProjectLedger(state));

    expect(view.sites.find(({ id }) => id === unknownSite.id)?.elevationMeters).toBeNull();
    expect(view.sites.find(({ id }) => id === seaLevelSite.id)?.elevationMeters).toBe(0);
  });

  it("omits a display code instead of falling back to a user-created site's internal id", () => {
    const state = currentState(createDemoLedger());
    const site = state.sites[0];
    if (!site) throw new Error("Expected demonstration site");
    site.name = "Test Tower 1";
    site.tags = ["planned"];

    const view = createProjectView(createProjectLedger(state));
    const projected = view.sites.find(({ name }) => name === "Test Tower 1");

    expect(projected?.code).toBeUndefined();
    expect(projected).not.toHaveProperty("code");
  });

  it("keeps DEN-001-style demo codes and accepts customer-neutral prefixes", () => {
    const state = currentState(createDemoLedger());
    const [demoSite, customerSite] = state.sites;
    if (!demoSite || !customerSite) throw new Error("Expected demonstration sites");
    customerSite.tags = ["planned", "AB12-42"];

    const view = createProjectView(createProjectLedger(state));

    expect(view.sites.find(({ id }) => id === demoSite.id)?.code).toBe("DEN-001");
    expect(view.sites.find(({ id }) => id === customerSite.id)?.code).toBe("AB12-42");
  });

  it("uses a user project's own entities as calculation input provenance", () => {
    const state = currentState(createDemoLedger());
    state.project = { ...state.project, id: "project:user-created", name: "User project" };
    const view = createProjectView(createProjectLedger(state));
    const expectedIds = [
      state.rfLinks[0]?.endpointA.siteId,
      state.rfLinks[0]?.endpointB.siteId,
      state.rfLinks[0]?.id,
    ];

    expect(view.link?.geodesicEvidence.provenance.map(({ sourceId }) => sourceId)).toEqual(
      expectedIds,
    );
    expect(
      view.link?.geodesicEvidence.provenance.every(
        ({ version }) => version === "project-ledger-revision:0",
      ),
    ).toBe(true);
  });

  it("never exposes a legacy elevation provider as coordinate or endpoint provenance", () => {
    const state = currentState(createDemoLedger());
    const site = state.sites[0];
    if (!site) throw new Error("Expected a demonstration site");
    site.provenance = {
      method: "derived",
      actorId: "user:local",
      recordedAt: "2026-07-20T12:00:00.000Z",
      source: "https://epqs.nationalmap.gov/v1/json",
      sourceRevision: "responseSha256=legacy-elevation-response",
      notes: "USGS 3DEP estimate. Other site fields were entered manually.",
    };

    const view = createProjectView(createProjectLedger(state));
    const endpointEvidence = view.link?.geodesicEvidence.provenance.find(
      ({ sourceId }) => sourceId === site.id,
    );

    expect(view.sites.find(({ id }) => id === site.id)?.coordinateSource).toBe("Manual");
    expect(endpointEvidence).toMatchObject({ sourceType: "manual" });
    expect(endpointEvidence).not.toHaveProperty("uri");
  });

  it("opens a valid project before its first RF link is created", () => {
    const view = createProjectView(
      createProjectLedger(
        createEmptyProject({
          projectId: "project:empty",
          name: "Empty project",
          createdAt: "2026-07-14T20:00:00.000Z",
          actorId: "user:test",
          scenarioId: "baseline",
        }),
      ),
    );

    expect(view.link).toBeNull();
    expect(view.sites).toEqual([]);
    expect(view.scenarios).toEqual([
      expect.objectContaining({ id: "baseline", siteCount: 0, linkCount: 0 }),
    ]);
  });

  it("opens a valid coincident-endpoint project without fabricating path loss", () => {
    const state = currentState(createDemoLedger());
    const endpointA = state.sites.find(({ id }) => id === state.rfLinks[0]?.endpointA.siteId);
    const endpointB = state.sites.find(({ id }) => id === state.rfLinks[0]?.endpointB.siteId);
    if (!endpointA || !endpointB) throw new Error("Expected demonstration endpoints");
    endpointB.location = { ...endpointA.location };

    const view = createProjectView(createProjectLedger(state));

    expect(view.link).toMatchObject({ distanceMeters: 0, pathLossDb: null });
    expect(view.link?.initialBearingDegrees).toBeNull();
  });

  it("projects a synthetic 2k-link ledger within a coarse interaction budget", () => {
    const state = currentState(createDemoLedger());
    const template = state.rfLinks[0];
    if (!template) throw new Error("Expected demonstration link");
    state.rfLinks = Array.from({ length: 2_000 }, (_, index) => ({
      ...template,
      id: `link:synthetic:${index}`,
      name: `Synthetic link ${index}`,
    }));
    const startedAt = performance.now();

    const view = createProjectView(createProjectLedger(state));

    expect(view.links).toHaveLength(2_000);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });
});
