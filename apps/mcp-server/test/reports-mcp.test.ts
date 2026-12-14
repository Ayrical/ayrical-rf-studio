import { type ProductRecord, transitionCatalogRecord } from "@ayrical-rf/catalog-core";
import { previewLppMigration } from "@ayrical-rf/import-core";
import {
  createEmptyProject,
  createProjectLedger,
  type ProjectEquipmentBinding,
  type ProjectState,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  rfDependencyFingerprint,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import type {
  AcceptanceTestReport,
  BomReport,
  CapacityReport,
  LicensingWorksheetReport,
} from "@ayrical-rf/report-core";
import { type PtpAssessmentReport, ptpAssessmentToMarkdown } from "@ayrical-rf/report-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionScope } from "../src/policy.js";
import { reportState as scopedReportState } from "../src/report-support.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { MAX_CAPACITY_MBPS, PlannerMcpService } from "../src/service.js";

const NOW = "2026-07-14T12:00:00.000Z";
const provenance = { method: "manual" as const, actorId: "owner-1", recordedAt: NOW };

function equipment(
  id: string,
  manufacturerId: string,
  model: string,
  productType: "antenna" | "radio",
  lifecycle: "draft" | "published",
): ProjectEquipmentBinding {
  const draft: ProductRecord = {
    schemaVersion: "1.0.0",
    recordType: "product",
    id,
    lifecycle: "draft",
    revision: 1,
    provenance: [{ id: `source:${id}`, type: "user-provided", title: "Test input" }],
    manufacturerId,
    model,
    productType,
  };
  const validated =
    lifecycle === "draft"
      ? undefined
      : transitionCatalogRecord(draft, "validated", {
          actorId: "catalog-validator",
          occurredAt: NOW,
          reason: "Validate the report fixture catalog source",
        });
  const reviewed =
    validated === undefined
      ? undefined
      : transitionCatalogRecord(validated, "reviewed", {
          actorId: "catalog-reviewer",
          occurredAt: NOW,
          reason: "Review the report fixture catalog source",
        });
  const catalogSnapshot =
    reviewed === undefined
      ? draft
      : transitionCatalogRecord(reviewed, "published", {
          actorId: "catalog-publisher",
          occurredAt: NOW,
          reason: "Publish the report fixture catalog source",
        });
  return {
    id,
    catalogPin: {
      schemaVersion: catalogSnapshot.schemaVersion,
      recordType: catalogSnapshot.recordType,
      recordId: id,
      revision: catalogSnapshot.revision,
    },
    catalogSnapshot,
    displayName: `${manufacturerId} ${model}`,
    provenance,
  };
}

function reportState(): ProjectState {
  const state = createEmptyProject({
    projectId: "project-1",
    name: "Customer Backbone",
    createdAt: NOW,
    actorId: "owner-1",
  });
  state.scenarios.push({
    id: "design-b",
    name: "Alternative",
    state: "draft",
    provenance,
  });
  state.sites.push(
    {
      id: "north",
      scenarioId: "baseline",
      name: "North",
      location: { latitude: 41.9, longitude: -87.6 },
      groundElevationM: 180,
      tags: [],
      provenance,
    },
    {
      id: "south",
      scenarioId: "baseline",
      name: "South",
      location: { latitude: 41.8, longitude: -87.7 },
      groundElevationM: 170,
      tags: [],
      provenance,
    },
    {
      id: "west",
      scenarioId: "design-b",
      name: "West",
      location: { latitude: 41.85, longitude: -87.8 },
      tags: [],
      provenance,
    },
    {
      id: "east",
      scenarioId: "design-b",
      name: "East",
      location: { latitude: 41.86, longitude: -87.5 },
      tags: [],
      provenance,
    },
  );
  state.equipment.push(
    equipment("radio-1", "=Formula Corp", "Licensed Radio", "radio", "published"),
    equipment("antenna-1", "Antenna Corp", "Dish 3ft", "antenna", "draft"),
    equipment("radio-design", "Design Vendor", "Concept Radio", "radio", "draft"),
  );
  state.devices.push(
    {
      id: "radio-north",
      scenarioId: "baseline",
      siteId: "north",
      name: "North radio",
      role: "radio",
      equipmentId: "radio-1",
      provenance,
    },
    {
      id: "radio-south",
      scenarioId: "baseline",
      siteId: "south",
      name: "South radio",
      role: "radio",
      equipmentId: "radio-1",
      provenance,
    },
    {
      id: "radio-west",
      scenarioId: "design-b",
      siteId: "west",
      name: "West radio",
      role: "radio",
      equipmentId: "radio-design",
      provenance,
    },
  );
  state.rfLinks.push(
    {
      id: "licensed-1",
      scenarioId: "baseline",
      name: "North to South",
      kind: "licensed-microwave",
      endpointA: {
        siteId: "north",
        deviceId: "radio-north",
        antennaEquipmentId: "antenna-1",
        antennaHeightM: 30,
      },
      endpointB: {
        siteId: "south",
        deviceId: "radio-south",
        antennaEquipmentId: "antenna-1",
        antennaHeightM: 28,
      },
      frequencyMHz: 11_000,
      channelWidthMHz: 40,
      txPowerDbm: 20,
      polarization: "vertical",
      state: "approved",
      provenance,
    },
    {
      id: "design-link",
      scenarioId: "design-b",
      name: "West to East",
      kind: "ptp",
      endpointA: { siteId: "west", deviceId: "radio-west", antennaHeightM: 20 },
      endpointB: { siteId: "east", antennaHeightM: 20 },
      frequencyMHz: 5_800,
      channelWidthMHz: 40,
      state: "proposed",
      provenance,
    },
  );
  return state;
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "agent-reporter",
    readOnly: true,
    features: new Set(["reports"]),
    projectRef: "project-1",
    ...overrides,
  };
}

describe("report MCP service", () => {
  it("surfaces fail-closed stale RF evidence over MCP", async () => {
    const state = reportState();
    const dependencyFingerprint = rfDependencyFingerprint(state, "licensed-1");
    if (!dependencyFingerprint) throw new Error("Fixture RF dependency fingerprint is missing");
    state.rfDesigns.push({
      id: "design:report",
      recordVersion: RF_DESIGN_RECORD_VERSION,
      revision: 1,
      scenarioId: "baseline",
      rfLinkId: "licensed-1",
      dependencyFingerprint,
      name: "Report evidence",
      status: "ready",
      endpointA: { radio: {}, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: {},
      requestedModels: ["model:report"],
      missingInputs: [],
      references: [],
      provenance,
    });
    const inputs = { linkId: "licensed-1" };
    state.rfCalculations.push({
      id: "calculation:report",
      recordVersion: RF_CALCULATION_RECORD_VERSION,
      scenarioId: "baseline",
      rfLinkId: "licensed-1",
      designId: "design:report",
      designRevision: 1,
      dependencyFingerprint,
      model: { id: "model:report", version: "1", implementation: "test" },
      status: "complete",
      inputs,
      inputChecksum: sha256Checksum(inputs),
      outputs: { result: 1 },
      missingInputs: [],
      warnings: [],
      references: [],
      calculatedAt: NOW,
      provenance: { ...provenance, method: "derived" },
    });
    const ledger = createProjectLedger(state);
    const calculation = ledger.snapshots[0]?.state.rfCalculations[0];
    if (!calculation) throw new Error("Fixture RF calculation is missing");
    calculation.designRevision = 2;
    const repository = {
      description: "drifted RF evidence fixture",
      load: async () => ledger,
      save: async () => {
        throw new Error("Read-only fixture");
      },
    };
    const server = createPlannerMcpServer({ repository, scope: scope() });
    const client = new Client({ name: "stale-report-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const response = await client.callTool({
      name: "generate_acceptance_test_package",
      arguments: { generated_at: NOW },
    });
    await client.close();
    await server.close();
    const report = (response.structuredContent as unknown as { report: AcceptanceTestReport })
      .report;
    const evidence = report.links.find(({ linkName }) => linkName === "North to South")
      ?.rfEvidence[0];
    expect(evidence?.status).toBe("stale");
    expect(evidence?.status).not.toBe("complete");
  });

  it("projects exact scenario RF evidence and retains lineage without inheriting base entities", () => {
    const state = reportState();
    const alternative = state.scenarios.find(({ id }) => id === "design-b");
    if (!alternative) throw new Error("Fixture alternative scenario is missing");
    alternative.baseScenarioId = "baseline";
    const dependencyFingerprint = rfDependencyFingerprint(state, "design-link");
    if (!dependencyFingerprint) throw new Error("Fixture RF dependency fingerprint is missing");
    state.rfDesigns.push({
      id: "private-design",
      recordVersion: 2,
      scenarioId: "design-b",
      rfLinkId: "design-link",
      dependencyFingerprint,
      revision: 1,
      name: "Private alternative design",
      status: "ready",
      endpointA: { radio: { equipmentId: "radio-design" }, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: { frequencyMHz: 5_800, distanceKm: 10 },
      requestedModels: ["free-space-path-loss"],
      missingInputs: [],
      references: [],
      provenance,
    });
    const baseline = scopedReportState(
      createProjectLedger(state),
      scope({ scenarioRef: "baseline" }),
      { generated_at: NOW },
    ).state;
    expect(baseline.rfDesigns).toEqual([]);
    expect(baseline.rfLinks.map(({ id }) => id)).toEqual(["licensed-1"]);
    expect(baseline.scenarios.map(({ id }) => id)).toEqual(["baseline"]);

    const design = scopedReportState(
      createProjectLedger(state),
      scope({ scenarioRef: "design-b" }),
      { generated_at: NOW },
    ).state;
    expect(design.rfDesigns.map(({ id }) => id)).toEqual(["private-design"]);
    expect(design.rfLinks.map(({ id }) => id)).toEqual(["design-link"]);
    expect(design.scenarios.map(({ id }) => id)).toEqual(["baseline", "design-b"]);
    expect(design.equipment.map(({ id }) => id)).toEqual(["radio-design"]);
  });

  it("generates deterministic scoped BOM, licensing, and blank acceptance reports", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(reportState())),
      scope: scope({ scenarioRef: "baseline" }),
    });
    const request = { generated_at: NOW, include_csv: true };
    const first = (await service.generateBomReport(request)) as unknown as {
      report: BomReport;
      csv: { content: string; sha256: string };
      scenario_ref: string;
    };
    const second = await service.generateBomReport(request);
    expect(second).toEqual(first);
    expect(first.scenario_ref).toBe("baseline");
    expect(first.report.lines.map(({ equipmentId }) => equipmentId)).toEqual([
      "equipment-2",
      "equipment-1",
    ]);
    expect(
      first.report.lines.find(({ equipmentId }) => equipmentId === "equipment-1")?.quantity,
    ).toBe(2);
    expect(first.csv.content).toContain("'=Formula Corp");
    expect(first.csv.sha256).toMatch(/^[0-9a-f]{64}$/u);

    const licensing = (await service.generateUsLicensingWorksheet(request)) as unknown as {
      report: LicensingWorksheetReport;
    };
    expect(licensing.report.links.map(({ linkId }) => linkId)).toEqual(["link-1"]);
    expect(licensing.report.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "regulatory-review-required" })]),
    );

    const acceptance = (await service.generateAcceptanceTestPackage({
      generated_at: NOW,
    })) as unknown as { report: AcceptanceTestReport };
    expect(acceptance.report.links).toHaveLength(1);
    expect(acceptance.report.links[0]?.tests.every(({ result }) => result === "not-tested")).toBe(
      true,
    );
  });

  it("marks structured BOM records that CSV cannot represent", async () => {
    const state = reportState();
    state.devices.push({
      id: "unassigned-device",
      scenarioId: "baseline",
      siteId: "north",
      name: "Unassigned",
      role: "radio",
      provenance,
    });
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(state)),
      scope: scope({ scenarioRef: "baseline" }),
    });
    const result = (await service.generateBomReport({
      generated_at: NOW,
      include_csv: true,
    })) as unknown as {
      report: BomReport;
      csv: { content: string; sha256: string; byte_length: number };
    };
    expect(result.report.unassignedDevices).toHaveLength(1);
    expect(result.csv.content).not.toContain("# omitted_unassigned_devices");
    expect(
      result.csv.content
        .trim()
        .split("\r\n")
        .every((row) => row.split(",").length === 8),
    ).toBe(true);
    expect(result.csv.byte_length).toBe(Buffer.byteLength(result.csv.content, "utf8"));
    expect(result.csv.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("resolves equipment configured through tools to synthetic demonstration parts", async () => {
    // This regression must use the public write path: direct fixture mutation was the loophole
    // that let procurement tests pass while every production BOM remained empty.
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "project-1",
          name: "Customer Backbone",
          createdAt: NOW,
          actorId: "owner-1",
        }),
      ),
    );
    const server = createPlannerMcpServer({
      repository,
      scope: scope({
        readOnly: false,
        features: new Set(["catalog", "topology", "reports", "history"]),
      }),
    });
    const client = new Client({ name: "procurement-tool-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const write = (revision: number, key: string) => ({
      expected_revision: revision,
      idempotency_key: key,
      reason: "Build a procurement-resolvable radio deployment through MCP",
    });
    const createdEquipment = await client.callTool({
      name: "create_equipment_draft",
      arguments: {
        ...write(0, "create-demo-radio"),
        equipment: {
          id: "product:demo-5",
          manufacturer: "Example Radio",
          model: "Demo 5",
          kind: "radio",
          sources: [{ id: "synthetic", type: "user-provided", title: "Synthetic catalog" }],
          configuration: {
            productId: "product:demo-5",
            topology: "1+0",
            antennaSelection: "integrated",
          },
        },
      },
    });
    expect(createdEquipment.isError, JSON.stringify(createdEquipment.content)).not.toBe(true);
    for (const [index, suffix] of ["north", "south"].entries()) {
      const createdSite = await client.callTool({
        name: "create_site",
        arguments: {
          ...write(1 + 2 * index, `create-${suffix}-site`),
          site: {
            id: suffix,
            scenarioId: "baseline",
            name: suffix,
            location: { latitude: 41.9 - index / 10, longitude: -87.6 - index / 10 },
          },
        },
      });
      expect(createdSite.isError, JSON.stringify(createdSite.content)).not.toBe(true);
      const createdDevice = await client.callTool({
        name: "create_device",
        arguments: {
          ...write(2 + 2 * index, `create-${suffix}-radio`),
          device: {
            id: `radio-${suffix}`,
            scenarioId: "baseline",
            siteId: suffix,
            name: `${suffix} radio`,
            role: "radio",
            equipmentId: "product:demo-5",
          },
        },
      });
      expect(createdDevice.isError, JSON.stringify(createdDevice.content)).not.toBe(true);
    }
    const response = await client.callTool({
      name: "generate_bom_report",
      arguments: {
        generated_at: NOW,
        scenario_ref: "baseline",
        include_csv: true,
      },
    });
    expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
    await client.close();
    await server.close();
    const result = response.structuredContent as unknown as {
      report: BomReport;
      csv: { content: string };
    };

    expect(result.report.procurementLines).not.toEqual([]);
    expect(result.report.procurementLines.map(({ partNumber }) => partNumber)).toEqual(
      expect.arrayContaining(["EX-5-I", "EX-POWER"]),
    );
    expect(result.report.procurementUnresolved).toContainEqual(
      expect.objectContaining({ code: "BOM_ITEM_UNPUBLISHED" }),
    );
    expect(result.report.warnings).toContainEqual(
      expect.objectContaining({ code: "unpublished-equipment" }),
    );
    expect(result.csv.content).toMatch(
      /^manufacturer,model,kind,catalog_revision,catalog_status,quantity,site_ids,device_ids\r\n/u,
    );
    expect(result.csv.content).not.toContain("part_number");
    const procurementExport = (await new PlannerMcpService({
      repository,
      scope: scope({ scenarioRef: "baseline" }),
    }).generateBomReport({
      generated_at: NOW,
      include_procurement_csv: true,
    })) as unknown as {
      procurement_csv: {
        media_type: string;
        filename: string;
        sha256: string;
        byte_length: number;
        content: string;
      };
    };
    expect(procurementExport.procurement_csv).toMatchObject({
      media_type: "text/csv; charset=utf-8",
      filename: "Customer-Backbone-procurement-bill-of-materials.csv",
      byte_length: Buffer.byteLength(procurementExport.procurement_csv.content, "utf8"),
      sha256: createHash("sha256").update(procurementExport.procurement_csv.content).digest("hex"),
    });
    expect(procurementExport.procurement_csv.content).toContain("part_number,description,category");
    const customerProcurement = `${JSON.stringify(result.report.procurementLines)}\n${procurementExport.procurement_csv.content}`;
    for (const privateId of ["north", "south", "radio-north", "radio-south", "licensed-1"]) {
      expect(customerProcurement).not.toContain(privateId);
    }
  });

  it("refuses to guess procurement parts when equipment configuration is absent", async () => {
    // Inventory identity alone is insufficient for ordering, so an unconfigured project must
    // degrade to an explicit warning instead of selecting a plausible-looking SKU.
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(reportState())),
      scope: scope({ scenarioRef: "baseline" }),
    });
    const result = (await service.generateBomReport({ generated_at: NOW })) as unknown as {
      report: BomReport;
    };

    expect(result.report.procurementLines).toEqual([]);
    expect(result.report.warnings).toContainEqual(
      expect.objectContaining({ code: "missing-bom-configuration" }),
    );
  });

  it("defaults to customer report security and exposes internal ids only when requested", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(reportState())),
      scope: scope({ scenarioRef: "baseline" }),
    });
    const defaultReport = await service.generateCapacityReport({
      generated_at: NOW,
      capacity_inputs: [],
    });
    const customerReport = await service.generateCapacityReport({
      generated_at: NOW,
      security_profile: "customer",
      capacity_inputs: [],
    });
    expect(customerReport).toEqual(defaultReport);
    const internal = (await service.generateCapacityReport({
      generated_at: NOW,
      security_profile: "internal",
      capacity_inputs: [],
    })) as unknown as { report: CapacityReport };
    expect(internal.report.unmodeledLinkIds).toEqual(["licensed-1"]);
    expect((defaultReport as { report: CapacityReport }).report.unmodeledLinkIds).toEqual([
      "link-1",
    ]);
  });

  it("returns a compact manifest only after reopening and deterministically re-exporting", async () => {
    const state = reportState();
    const siteTemplate = state.sites[0];
    if (!siteTemplate) throw new Error("Report fixture omitted its site template");
    const largeState = {
      ...state,
      sites: [
        ...state.sites,
        ...Array.from({ length: 7 }, (_, index) => ({
          ...siteTemplate,
          id: `synthetic-large-export-${index}`,
          name: `Synthetic Large Export ${index}`,
          notes: "x".repeat(49_000),
        })),
      ],
    };
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(largeState)),
      scope: scope({ features: new Set(["projects"]) }),
    });
    const inline = await service.exportProjectPackage({ response_mode: "inline" });
    const manifest = await service.exportProjectPackage({ response_mode: "validated-manifest" });

    expect(inline).toMatchObject({ content_included: true });
    expect(manifest).toMatchObject({
      content_included: false,
      media_type: inline.media_type,
      filename: inline.filename,
      sha256: inline.sha256,
      byte_length: inline.byte_length,
      round_trip_validation: {
        status: "verified",
        parser: "project-core/importProjectJson",
        json_parse: true,
        content_identity: true,
        portable_integrity: true,
        deterministic_round_trip: true,
        reopened_revision: 0,
      },
    });
    expect(manifest).not.toHaveProperty("content");
    expect(String(inline.content).length).toBeGreaterThan(300_000);
    expect(JSON.stringify(manifest).length).toBeLessThan(String(inline.content).length);
  });

  it("exports canonical-base64 native LPP with native re-import validation", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(reportState())),
      scope: scope({ features: new Set(["projects"]) }),
    });
    const result = await service.exportProjectPackage({ format: "lpp" });
    expect(result).toMatchObject({
      media_type: "application/vnd.linkplanner.project",
      content_encoding: "base64",
      content_included: true,
      history_included: false,
      round_trip_validation: {
        status: "verified",
        parser: "import-core/previewLppMigration",
        json_parse: false,
        deterministic_round_trip: true,
      },
    });
    const bytes = Buffer.from(String(result.content), "base64");
    expect(bytes.subarray(0, 3).toString()).toBe("BZh");
    await expect(previewLppMigration({ bytes })).resolves.toMatchObject({ accepted: true });
  });

  it("uses only explicit bounded capacity inputs and reports missing links as unmodeled", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(createProjectLedger(reportState())),
      scope: scope({ scenarioRef: "baseline" }),
    });
    const result = (await service.generateCapacityReport({
      generated_at: NOW,
      include_csv: true,
      capacity_inputs: [
        {
          linkId: "licensed-1",
          engineeredCapacityMbps: 1_000,
          requiredCapacityMbps: 700,
          observedPeakMbps: 850,
          source: "NMS export 2026-07-13.csv row 44",
          confidence: 0.95,
        },
      ],
    })) as unknown as { report: CapacityReport; csv: { content: string } };
    expect(result.report.links[0]).toMatchObject({
      linkId: "link-1",
      utilizationPercent: 85,
      headroomMbps: 150,
      status: "warning",
      source: "redacted",
    });
    expect(result.report.unmodeledLinkIds).toEqual([]);
    expect(result.csv.content).not.toContain("NMS export 2026-07-13.csv row 44");

    const unmodeled = (await service.generateCapacityReport({
      generated_at: NOW,
      capacity_inputs: [],
    })) as unknown as { report: CapacityReport };
    expect(unmodeled.report.links).toEqual([]);
    expect(unmodeled.report.unmodeledLinkIds).toEqual(["link-1"]);

    await expect(
      service.generateCapacityReport({
        generated_at: NOW,
        capacity_inputs: [
          {
            linkId: "link-1",
            engineeredCapacityMbps: MAX_CAPACITY_MBPS + 1,
            requiredCapacityMbps: 1,
            source: "explicit source",
          },
        ],
      }),
    ).rejects.toThrow("no more than");
    await expect(
      service.generateCapacityReport({
        generated_at: NOW,
        capacity_inputs: [
          {
            linkId: "licensed-1",
            engineeredCapacityMbps: 100,
            requiredCapacityMbps: 1,
            source: "   ",
          },
        ],
      }),
    ).rejects.toThrow("source must not be empty");
    await expect(
      service.generateCapacityReport({
        generated_at: NOW,
        capacity_inputs: [
          {
            linkId: "design-link",
            engineeredCapacityMbps: 100,
            requiredCapacityMbps: 1,
            source: "explicit source",
          },
        ],
      }),
    ).rejects.toThrow("unknown RF link");
  });

  it("rechecks report feature, project, and scenario scope inside handlers", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(reportState()));
    await expect(
      new PlannerMcpService({
        repository,
        scope: scope({ features: new Set(["projects"]) }),
      }).generateBomReport({ generated_at: NOW }),
    ).rejects.toThrow("Feature group 'reports' is disabled");
    await expect(
      new PlannerMcpService({
        repository,
        scope: scope({ projectRef: "wrong-project" }),
      }).generateBomReport({ generated_at: NOW }),
    ).rejects.toThrow("scoped to project 'wrong-project'");
    await expect(
      new PlannerMcpService({
        repository,
        scope: scope({ scenarioRef: "baseline" }),
      }).generateBomReport({ generated_at: NOW, scenario_ref: "design-b" }),
    ).rejects.toThrow("scoped to scenario 'baseline'");
  });
});

describe("report MCP protocol contract", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((close) => close()));
  });

  async function clientFor(connectionScope: ConnectionScope) {
    const server = createPlannerMcpServer({
      repository: new InMemoryProjectRepository(createProjectLedger(reportState())),
      scope: connectionScope,
    });
    const client = new Client({ name: "report-contract-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it("advertises all reports as read-only and omits the disabled feature group", async () => {
    const client = await clientFor(scope());
    const tools = (await client.listTools()).tools;
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "generate_acceptance_test_package",
      "generate_bom_report",
      "generate_capacity_report",
      "generate_ptp_assessment",
      "generate_us_licensing_worksheet",
    ]);
    expect(tools.every(({ annotations }) => annotations?.readOnlyHint === true)).toBe(true);

    const disabled = await clientFor(scope({ features: new Set(["projects"]) }));
    const projectTools = (await disabled.listTools()).tools;
    expect(projectTools.map(({ name }) => name).sort()).toEqual([
      "compare_scenarios",
      "export_project_package",
      "get_project",
      "get_scenario",
      "list_scenarios",
      "preview_scenario_merge",
      "validate_project",
    ]);
    expect(
      projectTools.find(({ name }) => name === "export_project_package")?.inputSchema,
    ).toMatchObject({
      properties: {
        response_mode: { enum: ["inline", "validated-manifest"] },
        format: { enum: ["package", "lpp", "geojson", "kml"] },
      },
    });
  });

  it("publishes bounded capacity schemas and returns structured report JSON", async () => {
    const client = await clientFor(scope({ scenarioRef: "baseline" }));
    const listed = await client.listTools();
    const capacity = listed.tools.find(({ name }) => name === "generate_capacity_report");
    expect(capacity?.inputSchema).toMatchObject({
      type: "object",
      required: ["generated_at", "capacity_inputs"],
      properties: {
        capacity_inputs: { type: "array", maxItems: 10_000 },
      },
    });
    const result = await client.callTool({
      name: "generate_capacity_report",
      arguments: {
        generated_at: NOW,
        capacity_inputs: [
          {
            linkId: "licensed-1",
            engineeredCapacityMbps: 500,
            requiredCapacityMbps: 250,
            source: "Approved engineering worksheet v3",
          },
        ],
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      scenario_ref: "baseline",
      report: {
        reportType: "capacity",
        links: [
          {
            linkId: "link-1",
            engineeredCapacityMbps: 500,
            requiredCapacityMbps: 250,
            source: "redacted",
          },
        ],
      },
    });

    const invented = await client.callTool({
      name: "generate_capacity_report",
      arguments: { generated_at: NOW, capacity_inputs: [{ linkId: "licensed-1" }] },
    });
    expect(invented.isError).toBe(true);
  });
});

import { createHash } from "node:crypto";

describe("PTP assessment handoff", () => {
  it("uses the same structured data for deterministic Markdown without any repository mutation", async () => {
    const repository = new InMemoryProjectRepository(createProjectLedger(reportState()));
    const service = new PlannerMcpService({
      repository,
      scope: scope({ scenarioRef: "baseline" }),
    });
    const before = JSON.stringify(await repository.load());
    const request = { generated_at: NOW, include_markdown: true };
    const result = (await service.generatePtpAssessment(request)) as unknown as {
      report: PtpAssessmentReport;
      markdown: { content: string; media_type: string };
      revision: number;
    };
    expect(result.report.links.map(({ name }) => name)).toEqual(["North to South"]);
    expect(result.markdown.content).toBe(ptpAssessmentToMarkdown(result.report));
    expect(result.markdown.media_type).toBe("text/markdown; charset=utf-8");
    expect(await service.generatePtpAssessment(request)).toEqual(result);
    expect(JSON.stringify(await repository.load())).toBe(before);
    await expect(
      service.generatePtpAssessment({ ...request, link_id: "design-link" }),
    ).rejects.toThrow(/not present/);
  });
});
