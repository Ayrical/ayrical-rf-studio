import type { BomLookup, BomRuleRecord, OrderableItemRecord } from "@ayrical-rf/catalog-core";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type ProjectCommand,
  type ProjectEquipmentBinding,
  type ProjectState,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  rfDependencyFingerprint,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  bomProcurementToCsv,
  bomReportToCsv,
  capacityReportToCsv,
  generateAcceptanceTestPackage,
  generateBomReport,
  generateCapacityReport,
  generateLicensingWorksheet,
  generatePtpAssessment,
  licensingWorksheetToCsv,
} from "../src/index.js";

const NOW = "2026-07-14T20:00:00.000Z";
const provenance = { method: "manual" as const, actorId: "user:test", recordedAt: NOW };

function equipment(
  id: string,
  manufacturerId: string,
  model: string,
  productType: "antenna" | "radio",
  lifecycle: "draft" | "published",
): ProjectEquipmentBinding {
  const catalogSnapshot = {
    schemaVersion: "1.0.0" as const,
    recordType: "product" as const,
    id,
    lifecycle,
    revision: lifecycle === "draft" ? 1 : 4,
    provenance: [{ id: `source:${id}`, type: "user-provided" as const, title: "Test input" }],
    ...(lifecycle === "draft"
      ? {}
      : {
          lifecycleHistory: [
            {
              from: "draft" as const,
              to: "validated" as const,
              actorId: "user:test",
              occurredAt: "2026-07-14T17:00:00.000Z",
              reason: "Validated fixture input",
            },
            {
              from: "validated" as const,
              to: "reviewed" as const,
              actorId: "user:test",
              occurredAt: "2026-07-14T18:00:00.000Z",
              reason: "Reviewed fixture input",
            },
            {
              from: "reviewed" as const,
              to: "published" as const,
              actorId: "user:test",
              occurredAt: "2026-07-14T19:00:00.000Z",
              reason: "Published fixture input",
            },
          ],
        }),
    manufacturerId,
    model,
    productType,
  };
  return {
    id,
    catalogPin: {
      schemaVersion: "1.0.0",
      recordType: "product",
      recordId: id,
      revision: catalogSnapshot.revision,
    },
    catalogSnapshot,
    displayName: `${manufacturerId} ${model}`,
    provenance,
  };
}

function state(): ProjectState {
  const initial = createEmptyProject({
    projectId: "project:test",
    name: "=Unsafe Project Name",
    actorId: "user:test",
    createdAt: NOW,
    scenarioId: "scenario:baseline",
  });
  const commands: ProjectCommand[] = [
    {
      type: "put-entity",
      entityType: "equipment",
      entity: equipment("equipment:radio", "Example Radio", "Test Radio", "radio", "draft"),
    },
    {
      type: "put-entity",
      entityType: "equipment",
      entity: equipment("equipment:antenna", "Internal", "4 ft antenna", "antenna", "published"),
    },
    ...[
      ["site:a", "Alpha", 39, -105, 1600],
      ["site:b", "Bravo", 40, -104, 1700],
    ].map(
      ([id, name, latitude, longitude, groundElevationM]): ProjectCommand => ({
        type: "put-entity",
        entityType: "site",
        entity: {
          id: String(id),
          scenarioId: "scenario:baseline",
          name: String(name),
          location: { latitude: Number(latitude), longitude: Number(longitude) },
          groundElevationM: Number(groundElevationM),
          tags: [],
          provenance,
        },
      }),
    ),
    ...[
      ["device:a", "site:a"],
      ["device:b", "site:b"],
    ].map(
      ([id, siteId]): ProjectCommand => ({
        type: "put-entity",
        entityType: "device",
        entity: {
          id: String(id),
          scenarioId: "scenario:baseline",
          siteId: String(siteId),
          name: String(id),
          role: "radio",
          equipmentId: "equipment:radio",
          provenance,
        },
      }),
    ),
    {
      type: "put-entity",
      entityType: "rfLink",
      entity: {
        id: "link:a-b",
        scenarioId: "scenario:baseline",
        name: "Alpha to Bravo",
        kind: "licensed-microwave",
        endpointA: {
          siteId: "site:a",
          deviceId: "device:a",
          antennaEquipmentId: "equipment:antenna",
          antennaHeightM: 25,
        },
        endpointB: {
          siteId: "site:b",
          deviceId: "device:b",
          antennaEquipmentId: "equipment:antenna",
          antennaHeightM: 30,
        },
        frequencyMHz: 11_175,
        channelWidthMHz: 40,
        txPowerDbm: 18,
        polarization: "vertical",
        state: "proposed",
        provenance,
      },
    },
  ];
  const ledger = commitTransaction(createProjectLedger(initial), commands, {
    transactionId: "transaction:seed",
    actorId: "user:test",
    actorType: "human",
    occurredAt: NOW,
    expectedRevision: 0,
  });
  return currentState(ledger);
}

const catalogBase = {
  schemaVersion: "1.0.0" as const,
  lifecycle: "published" as const,
  revision: 1,
  provenance: [{ id: "source:test", type: "user-provided" as const, title: "Test fixture" }],
};

function orderableItem(
  id: string,
  partNumber: string,
  category: OrderableItemRecord["category"] = "radio",
): OrderableItemRecord {
  return {
    ...catalogBase,
    recordType: "orderable-item",
    id,
    manufacturerId: "manufacturer:test",
    partNumber,
    description: `${partNumber} description`,
    category,
    productId: "equipment:radio",
  };
}

function bomRule(id: string, items: BomRuleRecord["items"]): BomRuleRecord {
  return {
    ...catalogBase,
    recordType: "bom-rule",
    id,
    productId: "equipment:radio",
    name: id,
    when: [],
    items,
  };
}

function bomLookup(rules: BomRuleRecord[], items: OrderableItemRecord[]): BomLookup {
  const byId = new Map(items.map((item) => [item.id, item]));
  return {
    bomRulesForProduct: () => rules,
    orderableItem: (id) => byId.get(id),
  };
}

function configuredState(): ProjectState {
  const fixture = state();
  const radio = fixture.equipment.find(({ id }) => id === "equipment:radio");
  if (!radio) throw new Error("Radio fixture unavailable");
  radio.configuration = { productId: "equipment:radio", topology: "1+0" };
  return fixture;
}

function lookupForBasis(quantityBasis: "per-end" | "per-link" | "fixed"): BomLookup {
  const item = orderableItem(`item:${quantityBasis}`, `PART-${quantityBasis}`);
  return bomLookup(
    [
      bomRule(`rule:${quantityBasis}`, [
        {
          orderableItemId: item.id,
          quantity: 1,
          quantityBasis,
          necessity: "required",
          reason: `${quantityBasis} is required`,
        },
      ]),
    ],
    [item],
  );
}

function stateWithRfEvidence(status: "complete" | "stale" = "complete"): ProjectState {
  const fixture = state();
  const dependencyFingerprint = rfDependencyFingerprint(fixture, "link:a-b");
  if (!dependencyFingerprint) throw new Error("Fixture fingerprint unavailable");
  fixture.rfDesigns.push({
    id: "design:private-raw",
    recordVersion: RF_DESIGN_RECORD_VERSION,
    revision: 1,
    scenarioId: "scenario:baseline",
    rfLinkId: "link:a-b",
    dependencyFingerprint,
    name: "Evidence design",
    status: "ready",
    endpointA: { radio: {}, antenna: {} },
    endpointB: { radio: {}, antenna: {} },
    path: {},
    requestedModels: ["model:test"],
    missingInputs: [],
    references: [],
    provenance,
  });
  const inputs = { linkId: "link:a-b" };
  fixture.rfCalculations.push({
    id: "calculation:private-raw",
    recordVersion: RF_CALCULATION_RECORD_VERSION,
    scenarioId: "scenario:baseline",
    rfLinkId: "link:a-b",
    designId: "design:private-raw",
    designRevision: status === "stale" ? 2 : 1,
    dependencyFingerprint,
    model: { id: "model:test", version: "1.2.3", implementation: "test-engine@1" },
    status: "complete",
    inputs,
    inputChecksum: sha256Checksum(inputs),
    outputs: { result: 1 },
    missingInputs: [],
    warnings: ["internal warning calculation:private-raw"],
    references: [],
    calculatedAt: NOW,
    provenance: { ...provenance, method: "derived" },
  });
  return fixture;
}

describe("report core", () => {
  it("fails closed when persisted complete RF evidence is stale", () => {
    const report = generateAcceptanceTestPackage(stateWithRfEvidence("stale"), NOW, {
      securityProfile: "internal",
    });
    expect(report.links[0]?.rfEvidence[0]?.status).toBe("stale");
    expect(report.links[0]?.rfEvidence[0]?.status).not.toBe("complete");
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ code: "unverified-rf-evidence" }),
    );
  });

  it("surfaces current complete RF evidence in acceptance and capacity reports", () => {
    const fixture = stateWithRfEvidence();
    const acceptance = generateAcceptanceTestPackage(fixture, NOW);
    const capacity = generateCapacityReport(
      fixture,
      [{ linkId: "link:a-b", engineeredCapacityMbps: 1, requiredCapacityMbps: 0, source: "x" }],
      NOW,
    );
    for (const row of [acceptance.links[0]?.rfEvidence[0], capacity.links[0]?.rfEvidence[0]]) {
      expect(row).toMatchObject({
        status: "complete",
        model: { id: "model:test", version: "1.2.3", implementation: "test-engine@1" },
        calculatedAt: NOW,
      });
    }
  });

  it("generates reports with empty RF evidence and no verification warning", () => {
    const fixture = state();
    const acceptance = generateAcceptanceTestPackage(fixture, NOW);
    const capacity = generateCapacityReport(
      fixture,
      [{ linkId: "link:a-b", engineeredCapacityMbps: 1, requiredCapacityMbps: 0, source: "x" }],
      NOW,
    );
    expect(acceptance.links.every(({ rfEvidence }) => rfEvidence.length === 0)).toBe(true);
    expect(capacity.links.every(({ rfEvidence }) => rfEvidence.length === 0)).toBe(true);
    expect([...acceptance.warnings, ...capacity.warnings]).not.toContainEqual(
      expect.objectContaining({ code: "unverified-rf-evidence" }),
    );
  });

  it("pseudonymizes customer RF evidence and retains internal diagnostics only internally", () => {
    const fixture = stateWithRfEvidence("stale");
    const customer = generateAcceptanceTestPackage(fixture, NOW);
    expect(customer.links[0]?.rfEvidence[0]).toMatchObject({
      calculationId: "calculation-1",
      designId: "design-1",
    });
    const customerJson = JSON.stringify(customer);
    for (const secret of [
      "calculation:private-raw",
      "design:private-raw",
      '"stalenessReason"',
      "internal warning calculation:private-raw",
      '"actorId"',
    ])
      expect(customerJson).not.toContain(secret);

    const internal = generateAcceptanceTestPackage(fixture, NOW, {
      securityProfile: "internal",
    });
    expect(internal.links[0]?.rfEvidence[0]).toMatchObject({
      calculationId: "calculation:private-raw",
      designId: "design:private-raw",
      stalenessReason: expect.stringContaining("calculation:private-raw"),
    });
  });

  it("groups radio devices and endpoint antennas into a deterministic BOM", () => {
    const report = generateBomReport(state(), NOW);
    expect(report.securityProfile).toBe("customer");
    expect(report.lines).toEqual([
      expect.objectContaining({
        equipmentId: "equipment-2",
        quantity: 2,
        siteIds: ["site-1", "site-2"],
      }),
      expect.objectContaining({ equipmentId: "equipment-1", quantity: 2, deviceIds: [] }),
    ]);
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ code: "unpublished-equipment" }),
    );
    expect(bomReportToCsv(report)).toContain("Example Radio,Test Radio,radio,1,draft,2");
  });

  it("keeps the inventory contract additive when no catalog lookup is supplied", () => {
    // Existing callers must keep receiving the same inventory while new procurement arrays stay stable.
    const report = generateBomReport(state(), NOW);
    expect(report.lines).toHaveLength(2);
    expect(report.procurementLines).toEqual([]);
    expect(report.procurementUnresolved).toEqual([]);
  });

  it("orders a per-end item for both devices on a two-ended link", () => {
    // A per-end radio must not be ordered only once for a two-ended link.
    const report = generateBomReport(configuredState(), NOW, {
      catalogLookup: lookupForBasis("per-end"),
      securityProfile: "internal",
    });
    expect(report.procurementLines[0]).toMatchObject({
      partNumber: "PART-per-end",
      quantity: 2,
      deviceIds: ["device:a", "device:b"],
      linkIds: ["link:a-b"],
    });
  });

  it("orders a per-link item once for a two-device link", () => {
    // A link licence ordered per end would silently double the purchase.
    const report = generateBomReport(configuredState(), NOW, {
      catalogLookup: lookupForBasis("per-link"),
      securityProfile: "internal",
    });
    expect(report.procurementLines[0]).toMatchObject({
      partNumber: "PART-per-link",
      quantity: 1,
      linkIds: ["link:a-b"],
    });
  });

  it("orders a fixed item once even when many devices match", () => {
    // A project-level accessory duplicated by every radio inflates a procurement order.
    const report = generateBomReport(configuredState(), NOW, {
      catalogLookup: lookupForBasis("fixed"),
      securityProfile: "internal",
    });
    expect(report.procurementLines[0]).toMatchObject({
      quantity: 1,
      deviceIds: ["device:a", "device:b"],
      linkIds: ["link:a-b"],
    });
  });

  it("aggregates quantities without discarding device and link traceability", () => {
    // Procurement totals must remain auditable back to every installation and RF link.
    const fixture = configuredState();
    const originalLink = fixture.rfLinks[0];
    if (!originalLink) throw new Error("RF link fixture unavailable");
    fixture.rfLinks.push({
      ...originalLink,
      id: "link:b-a",
      name: "Bravo to Alpha",
      endpointA: { ...originalLink.endpointB },
      endpointB: { ...originalLink.endpointA },
    });
    const report = generateBomReport(fixture, NOW, {
      catalogLookup: lookupForBasis("per-link"),
      securityProfile: "internal",
    });
    expect(report.procurementLines[0]).toMatchObject({
      quantity: 2,
      deviceIds: ["device:a", "device:b"],
      linkIds: ["link:a-b", "link:b-a"],
    });
  });

  it("surfaces missing orderable items with their project context", () => {
    // A missing catalog part must stop procurement review instead of silently vanishing.
    const missingRule = bomRule("rule:missing", [
      {
        orderableItemId: "item:missing",
        quantity: 1,
        quantityBasis: "per-end",
        necessity: "required",
        reason: "Missing item is required",
      },
    ]);
    const report = generateBomReport(configuredState(), NOW, {
      catalogLookup: bomLookup([missingRule], []),
      securityProfile: "internal",
    });
    expect(report.procurementLines).toEqual([]);
    expect(report.procurementUnresolved).toContainEqual(
      expect.objectContaining({
        code: "BOM_ITEM_MISSING",
        deviceIds: ["device:a", "device:b"],
        linkIds: ["link:a-b"],
      }),
    );
  });

  it("warns when snapshotted equipment lacks a BOM configuration", () => {
    // A visible equipment model without configuration must not look procurement-complete.
    const report = generateBomReport(state(), NOW, {
      catalogLookup: lookupForBasis("per-end"),
    });
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ code: "missing-bom-configuration" }),
    );
  });

  it("uses export-local identifiers in customer procurement JSON and CSV", () => {
    // Customer exports must never disclose real project entity identifiers through new fields.
    const report = generateBomReport(configuredState(), NOW, {
      catalogLookup: lookupForBasis("per-end"),
    });
    const corpus = `${JSON.stringify(report.procurementLines)}\n${bomProcurementToCsv(report)}`;
    for (const secret of ["site:a", "site:b", "device:a", "device:b", "link:a-b"])
      expect(corpus).not.toContain(secret);
    expect(report.procurementLines[0]).toMatchObject({
      deviceIds: ["device-1", "device-2"],
      linkIds: ["link-1"],
    });
  });

  it("produces byte-identical procurement reports for shuffled project input", () => {
    // Stable ordering prevents meaningless procurement document diffs and checksum churn.
    const fixture = configuredState();
    const shuffled = structuredClone(fixture);
    shuffled.devices.reverse();
    shuffled.rfLinks.reverse();
    shuffled.equipment.reverse();
    const options = { catalogLookup: lookupForBasis("per-end") };
    expect(JSON.stringify(generateBomReport(shuffled, NOW, options))).toBe(
      JSON.stringify(generateBomReport(fixture, NOW, options)),
    );
  });

  it("creates a licensing worksheet without pretending it is a filing", () => {
    const report = generateLicensingWorksheet(state(), NOW);
    expect(report.links).toHaveLength(1);
    expect(report.links[0]).not.toHaveProperty("txPowerDbm");
    expect(report.links[0]?.endpointA).not.toHaveProperty("latitude");
    expect(report.links[0]?.missingInputs).toEqual(
      expect.arrayContaining([
        "eirpDbm",
        "emissionDesignator",
        "fccRegistrationAndCoordinationData",
      ]),
    );
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ code: "regulatory-review-required" }),
    );
    expect(licensingWorksheetToCsv(report)).toContain("Alpha to Bravo");
  });

  it("builds blank, link-specific acceptance sheets", () => {
    const report = generateAcceptanceTestPackage(state(), NOW);
    expect(report.links[0]?.tests).toContainEqual(
      expect.objectContaining({ id: "frequency", expected: "11175 MHz", result: "not-tested" }),
    );
    expect(report.warnings[0]?.code).toBe("pre-installation-link");
  });

  it("calculates capacity headroom from explicit sourced inputs", () => {
    const report = generateCapacityReport(
      state(),
      [
        {
          linkId: "link:a-b",
          engineeredCapacityMbps: 500,
          requiredCapacityMbps: 430,
          observedPeakMbps: 410,
          source: "customer export",
          confidence: 0.8,
        },
      ],
      NOW,
    );
    expect(report.links[0]).toEqual(
      expect.objectContaining({ utilizationPercent: 86, headroomMbps: 70, status: "warning" }),
    );
    expect(capacityReportToCsv(report)).toContain("warning,redacted,0.8");
  });

  it("rejects unknown, duplicate, and invalid capacity inputs", () => {
    expect(() =>
      generateCapacityReport(
        state(),
        [{ linkId: "missing", engineeredCapacityMbps: 1, requiredCapacityMbps: 0, source: "test" }],
        NOW,
      ),
    ).toThrow(/unknown RF link/);
    expect(() =>
      generateCapacityReport(
        state(),
        [
          { linkId: "link:a-b", engineeredCapacityMbps: 1, requiredCapacityMbps: 0, source: "a" },
          { linkId: "link:a-b", engineeredCapacityMbps: 1, requiredCapacityMbps: 0, source: "b" },
        ],
        NOW,
      ),
    ).toThrow(/Duplicate/);
    expect(() =>
      generateCapacityReport(
        state(),
        [
          {
            linkId: "link:a-b",
            engineeredCapacityMbps: 0,
            requiredCapacityMbps: 0,
            source: "test",
          },
        ],
        NOW,
      ),
    ).toThrow(/positive/);
    expect(() =>
      generateCapacityReport(
        state(),
        [
          {
            linkId: "link:a-b",
            engineeredCapacityMbps: 1,
            requiredCapacityMbps: 0,
            source: "test",
            confidence: Number.NaN,
          },
        ],
        NOW,
      ),
    ).toThrow(/confidence/);
  });

  it("neutralizes spreadsheet formulas in CSV exports", () => {
    const report = generateLicensingWorksheet(state(), NOW);
    const firstLink = report.links[0];
    if (!firstLink) throw new Error("Expected licensing worksheet link");
    firstLink.linkName = '=WEBSERVICE("https://example.invalid")';
    expect(licensingWorksheetToCsv(report)).toContain(
      '"\'=WEBSERVICE(""https://example.invalid"")"',
    );
  });

  it("leaks no internal identifiers or classified engineering fields in customer reports", () => {
    const fixture = state();
    const capacityInputs = [
      {
        linkId: "link:a-b",
        engineeredCapacityMbps: 500,
        requiredCapacityMbps: 300,
        source: "capacity-source-secret",
      },
    ];
    const reports = [
      generateBomReport(fixture, NOW),
      generateLicensingWorksheet(fixture, NOW),
      generateAcceptanceTestPackage(fixture, NOW),
      generateCapacityReport(fixture, capacityInputs, NOW),
    ];
    const customerCorpus = [
      ...reports.map((report) => JSON.stringify(report)),
      bomReportToCsv(reports[0] as ReturnType<typeof generateBomReport>),
      licensingWorksheetToCsv(reports[1] as ReturnType<typeof generateLicensingWorksheet>),
      capacityReportToCsv(reports[3] as ReturnType<typeof generateCapacityReport>),
    ].join("\n");
    for (const secret of [
      "project:test",
      "scenario:baseline",
      "site:a",
      "site:b",
      "device:a",
      "device:b",
      "equipment:radio",
      "equipment:antenna",
      "link:a-b",
      "user:test",
      "capacity-source-secret",
    ]) {
      expect(customerCorpus).not.toContain(secret);
    }
    expect(customerCorpus).not.toContain("txPowerDbm");
    expect(customerCorpus).not.toContain('"latitude"');
    expect(customerCorpus).not.toContain('"longitude"');
  });

  it("exposes internal metadata only after explicit opt-in", () => {
    const fixture = state();
    const licensing = generateLicensingWorksheet(fixture, NOW, {
      securityProfile: "internal",
    });
    const bom = generateBomReport(fixture, NOW, { securityProfile: "internal" });
    const capacity = generateCapacityReport(
      fixture,
      [
        {
          linkId: "link:a-b",
          engineeredCapacityMbps: 500,
          requiredCapacityMbps: 300,
          source: "capacity-source-secret",
        },
      ],
      NOW,
      { securityProfile: "internal" },
    );
    expect(licensing).toMatchObject({
      securityProfile: "internal",
      context: { projectId: "project:test" },
      links: [
        {
          linkId: "link:a-b",
          txPowerDbm: 18,
          endpointA: { siteId: "site:a", latitude: 39, longitude: -105 },
        },
      ],
    });
    expect(bom.lines[0]?.equipmentId).toMatch(/^equipment:/u);
    expect(capacity.links[0]?.source).toBe("capacity-source-secret");
  });
});

it("PTP handoff reuses sourced procurement and excludes unrelated co-located devices for a selected link", () => {
  const fixture = configuredState();
  const endpointDevice = fixture.devices[0];
  if (!endpointDevice) throw new Error("Missing fixture endpoint device");
  fixture.devices.push({
    ...endpointDevice,
    id: "device:unrelated",
    name: "Unrelated co-located radio",
  });
  const options = {
    sourceRevision: 1,
    calculationCommitOrder: new Map<string, number>(),
    catalogLookup: lookupForBasis("per-end"),
  };
  const full = generatePtpAssessment(fixture, NOW, options);
  expect(full.bom).toEqual(generateBomReport(fixture, NOW, options));
  const report = generatePtpAssessment(fixture, NOW, { ...options, linkId: "link:a-b" });
  expect(report.bom.procurementLines[0]?.quantity).toBe(2);
  expect(report.bom.procurementLines[0]?.partNumber).toBe("PART-per-end");
  expect(report.bom.procurementLines[0]?.linkIds).toEqual([report.links[0]?.linkId]);
  expect(
    report.catalogSources.some(
      (source) => source.pin.recordType === "orderable-item" && source.resolved,
    ),
  ).toBe(true);
  expect(
    report.catalogSources.some((source) => source.pin.recordType === "bom-rule" && source.resolved),
  ).toBe(true);
  expect(report.bom.lines.some((line) => line.deviceIds.includes("device:unrelated"))).toBe(false);
});
