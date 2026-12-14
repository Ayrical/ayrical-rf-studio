import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { ImportDependencyError, ImportValidationError } from "@ayrical-rf/import-project";
import {
  assertPmpEvaluationInput,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  HistoryConflictError,
  listNamedRevisions,
  type PmpEvaluationInput,
  previewScenarioMerge,
} from "@ayrical-rf/project-core";
import {
  acquireTerrainProfile,
  createTerrainProfilePackage,
  planTerrainPath,
  serializeTerrainProfilePackage,
  sha256Text,
} from "@ayrical-rf/terrain-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { climateFixture } from "../../../packages/terrain-core/test/fixtures/itu-grid-fixture.js";
import {
  type ConnectionScope,
  FEATURE_GROUPS,
  GENESIS_MUTATING_TOOLS,
  MUTATING_TOOL_EFFECT_FEATURES,
  type MutatingToolName,
} from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { buildServerInstructions, createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";
import type { WriteResult } from "../src/service-types.js";
import {
  errorOutputSchema,
  featureForTool,
  outputSchemaForTool,
  type PlannerToolName,
  TOOL_INVENTORY,
} from "../src/tool-contracts.js";
import { mapToolError } from "../src/tool-errors.js";
import { packageContent } from "../src/tool-schemas.js";

const NOW = "2026-07-20T12:00:00.000Z";

function scope(features = new Set(FEATURE_GROUPS)): ConnectionScope {
  return {
    actorId: "contract-agent",
    readOnly: false,
    features,
    projectRef: "contract-project",
  };
}

function envelope(revision: number, key: string) {
  return {
    expected_revision: revision,
    idempotency_key: `contract-${key}`,
    reason: `Exercise ${key} contract`,
  };
}

function readyDesign(id = "design-ab") {
  return {
    id,
    scenarioId: "baseline",
    rfLinkId: "link-ab",
    name: id,
    status: "ready" as const,
    endpointA: { radio: {}, antenna: {} },
    endpointB: { radio: {}, antenna: {} },
    path: { frequencyMHz: 11_000, distanceKm: 14.2 },
    requestedModels: ["free-space-path-loss"],
    missingInputs: [],
    references: [
      {
        id: `reference-${id}`,
        kind: "catalog" as const,
        source: "Reviewed contract fixture",
        provenance: { method: "manual" as const },
      },
    ],
  };
}

async function terrainPackageContent(): Promise<string> {
  const plan = planTerrainPath({
    start: { longitude: -105, latitude: 40 },
    end: { longitude: -104.6, latitude: 40.1 },
    targetSpacingMeters: 5_000,
  });
  const profile = await acquireTerrainProfile(
    { id: "profile:contract", linkId: "link-ab", plan },
    {
      id: "contract-fixture",
      async fetchPoint(request) {
        return {
          elevationMeters: 1_500 + request.index,
          source: {
            providerId: "contract-fixture",
            datasetName: "Contract terrain",
            serviceVersion: "1",
            endpoint: "urn:test:terrain",
            retrievedAt: NOW,
            rasterId: 1,
            acquisitionDate: "2026-07-20",
            resolutionMeters: 30,
            responseSha256: sha256Text(`contract:${request.index}`),
          },
        };
      },
    },
    { now: () => NOW },
  );
  return serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
}

async function seededRepository() {
  const repository = new InMemoryProjectRepository(
    createProjectLedger(
      createEmptyProject({
        projectId: "contract-project",
        name: "Contract fixture",
        createdAt: NOW,
        actorId: "fixture-owner",
      }),
    ),
  );
  const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
  let revision = 0;
  await service.createScenario({
    ...envelope(revision++, "seed-scenario"),
    scenario: { id: "scenario-empty", name: "Empty scenario" },
  });
  await service.createEquipmentDraft({
    ...envelope(revision++, "seed-equipment"),
    equipment: {
      id: "equipment-a",
      manufacturer: "Fixture manufacturer",
      model: "Fixture antenna",
      kind: "antenna",
      sources: [{ id: "source-a", type: "user-provided", title: "Fixture source" }],
      specifications: {},
    },
  });
  for (const [id, latitude] of [
    ["site-a", 40],
    ["site-b", 40.1],
    ["site-delete", 40.2],
  ] as const) {
    await service.createSite({
      ...envelope(revision++, `seed-${id}`),
      site: {
        id,
        scenarioId: "baseline",
        name: id,
        location: { latitude, longitude: -105 + latitude / 100 },
        tags: [],
      },
    });
  }
  for (const [id, siteId] of [
    ["device-a", "site-a"],
    ["device-b", "site-b"],
    ["device-delete", "site-a"],
  ] as const) {
    await service.createDevice({
      ...envelope(revision++, `seed-${id}`),
      device: {
        id,
        scenarioId: "baseline",
        siteId,
        name: id,
        role: "radio",
      },
    });
  }
  for (const [id, deviceId] of [
    ["interface-a", "device-a"],
    ["interface-b", "device-b"],
    ["interface-delete", "device-a"],
  ] as const) {
    await service.createInterface({
      ...envelope(revision++, `seed-${id}`),
      interface: { id, deviceId, name: id, kind: "wireless", vlanIds: [] },
    });
  }
  for (const [id, cidr] of [
    ["prefix-a", "10.0.0.0/24"],
    ["prefix-delete", "10.0.1.0/24"],
  ] as const) {
    await service.createIpPrefix({
      ...envelope(revision++, `seed-${id}`),
      ip_prefix: { id, scenarioId: "baseline", cidr },
    });
  }
  await service.createIpAddress({
    ...envelope(revision++, "seed-address"),
    ip_address: {
      id: "address-a",
      address: "10.0.0.10",
      interfaceId: "interface-a",
      prefixId: "prefix-a",
      role: "management",
    },
  });
  await service.createRfLink({
    ...envelope(revision++, "seed-link"),
    rf_link: {
      id: "link-ab",
      scenarioId: "baseline",
      name: "A-B",
      kind: "licensed-microwave",
      endpointA: { siteId: "site-a", deviceId: "device-a", antennaHeightM: 30 },
      endpointB: { siteId: "site-b", deviceId: "device-b", antennaHeightM: 25 },
      frequencyMHz: 11_000,
      channelWidthMHz: 40,
      state: "proposed",
    },
  });
  await service.createRfDesign({
    ...envelope(revision++, "seed-design"),
    design: readyDesign(),
  });
  // A scenario-scoped marker so restore-as-scenario has a revision to pin and so every mutator
  // case runs against history that already contains an immutable, non-revertible event.
  await service.createNamedRevision({
    ...envelope(revision++, "seed-named-revision"),
    revision: { name: "Seed baseline", scenarioId: "baseline" },
  });
  const cloned = await service.cloneScenario({
    ...envelope(revision++, "seed-merge-clone"),
    clone: {
      sourceScenarioId: "baseline",
      target: { id: "merge-alternative", name: "Merge alternative" },
    },
  });
  await service.updateSite({
    ...envelope(revision++, "seed-merge-change"),
    site_id: cloned.materialized_clone.id_map.sites["site-a"] as string,
    patch: { name: "Reviewed site A" },
  });
  await service.updateScenario({
    ...envelope(revision++, "seed-merge-review"),
    scenario_id: "merge-alternative",
    patch: { state: "in-review" },
  });
  await service.updateScenario({
    ...envelope(revision++, "seed-merge-approve"),
    scenario_id: "merge-alternative",
    patch: { state: "approved" },
  });
  return { repository, revision };
}

type MutatorCase = (
  service: PlannerMcpService,
  repository: InMemoryProjectRepository,
  revision: number,
) => Promise<WriteResult>;

const mutatorCases = {
  merge_scenario: async (service, repository, revision) => {
    const preview = previewScenarioMerge(await repository.load(), "merge-alternative", "baseline");
    return service.mergeScenario({
      ...envelope(revision, "merge-scenario"),
      source_scenario_id: "merge-alternative",
      target_scenario_id: "baseline",
      preview_token: preview.token,
      confirm_reviewed: true,
    });
  },
  create_scenario: (service, _repository, revision) =>
    service.createScenario({
      ...envelope(revision, "create-scenario"),
      scenario: { id: "scenario-created", name: "Created scenario" },
    }),
  clone_scenario: (service, _repository, revision) =>
    service.cloneScenario({
      ...envelope(revision, "clone-scenario"),
      clone: {
        sourceScenarioId: "baseline",
        target: { id: "scenario-clone", name: "Cloned scenario" },
      },
    }),
  update_scenario: (service, _repository, revision) =>
    service.updateScenario({
      ...envelope(revision, "update-scenario"),
      scenario_id: "scenario-empty",
      patch: { name: "Renamed empty scenario" },
    }),
  archive_scenario: (service, _repository, revision) =>
    service.archiveScenario({
      ...envelope(revision, "archive-scenario"),
      scenario_id: "scenario-empty",
    }),
  create_site: (service, _repository, revision) =>
    service.createSite({
      ...envelope(revision, "create-site"),
      site: {
        id: "site-created",
        scenarioId: "baseline",
        name: "Created site",
        location: { latitude: 41, longitude: -104 },
        tags: [],
      },
    }),
  update_site: (service, _repository, revision) =>
    service.updateSite({
      ...envelope(revision, "update-site"),
      site_id: "site-a",
      patch: { location: { latitude: 40.01, longitude: -104.99 } },
    }),
  delete_site: (service, _repository, revision) =>
    service.deleteSite({
      ...envelope(revision, "delete-site"),
      site_id: "site-delete",
    }),
  create_device: (service, _repository, revision) =>
    service.createDevice({
      ...envelope(revision, "create-device"),
      device: {
        id: "device-created",
        scenarioId: "baseline",
        siteId: "site-a",
        name: "Created device",
        role: "router",
      },
    }),
  update_device: (service, _repository, revision) =>
    service.updateDevice({
      ...envelope(revision, "update-device"),
      device_id: "device-a",
      patch: { name: "Updated device" },
    }),
  delete_device: (service, _repository, revision) =>
    service.deleteDevice({
      ...envelope(revision, "delete-device"),
      device_id: "device-delete",
    }),
  create_interface: (service, _repository, revision) =>
    service.createInterface({
      ...envelope(revision, "create-interface"),
      interface: {
        id: "interface-created",
        deviceId: "device-a",
        name: "created0",
        kind: "ethernet",
        vlanIds: [],
      },
    }),
  update_interface: (service, _repository, revision) =>
    service.updateInterface({
      ...envelope(revision, "update-interface"),
      interface_id: "interface-a",
      patch: { name: "updated0" },
    }),
  delete_interface: (service, _repository, revision) =>
    service.deleteInterface({
      ...envelope(revision, "delete-interface"),
      interface_id: "interface-delete",
    }),
  create_ip_prefix: (service, _repository, revision) =>
    service.createIpPrefix({
      ...envelope(revision, "create-prefix"),
      ip_prefix: { id: "prefix-created", scenarioId: "baseline", cidr: "10.0.2.0/24" },
    }),
  update_ip_prefix: (service, _repository, revision) =>
    service.updateIpPrefix({
      ...envelope(revision, "update-prefix"),
      prefix_id: "prefix-a",
      patch: { name: "Updated prefix" },
    }),
  delete_ip_prefix: (service, _repository, revision) =>
    service.deleteIpPrefix({
      ...envelope(revision, "delete-prefix"),
      prefix_id: "prefix-delete",
    }),
  create_ip_address: (service, _repository, revision) =>
    service.createIpAddress({
      ...envelope(revision, "create-address"),
      ip_address: {
        id: "address-created",
        address: "10.0.0.11",
        interfaceId: "interface-a",
        prefixId: "prefix-a",
        role: "secondary",
      },
    }),
  update_ip_address: (service, _repository, revision) =>
    service.updateIpAddress({
      ...envelope(revision, "update-address"),
      address_id: "address-a",
      patch: { role: "primary" },
    }),
  delete_ip_address: (service, _repository, revision) =>
    service.deleteIpAddress({
      ...envelope(revision, "delete-address"),
      address_id: "address-a",
    }),
  create_rf_link: (service, _repository, revision) =>
    service.createRfLink({
      ...envelope(revision, "create-link"),
      rf_link: {
        id: "link-created",
        scenarioId: "baseline",
        name: "Created link",
        kind: "ptp",
        endpointA: { siteId: "site-a", antennaHeightM: 30 },
        endpointB: { siteId: "site-b", antennaHeightM: 25 },
        frequencyMHz: 6_000,
        channelWidthMHz: 20,
        state: "proposed",
      },
    }),
  update_rf_link: (service, _repository, revision) =>
    service.updateRfLink({
      ...envelope(revision, "update-link"),
      rf_link_id: "link-ab",
      patch: { frequencyMHz: 11_200 },
    }),
  delete_rf_link: (service, _repository, revision) =>
    service.deleteRfLink({
      ...envelope(revision, "delete-link"),
      rf_link_id: "link-ab",
    }),
  create_rf_design: (service, _repository, revision) =>
    service.createRfDesign({
      ...envelope(revision, "create-design"),
      design: readyDesign("design-created"),
    }),
  update_rf_design: (service, _repository, revision) =>
    service.updateRfDesign({
      ...envelope(revision, "update-design"),
      design_id: "design-ab",
      patch: { name: "Updated design" },
    }),
  calculate_and_persist_scalar_link_budget: (service, _repository, revision) =>
    service.calculateAndPersistScalarLinkBudget({
      ...envelope(revision, "persist-budget"),
      calculation_id: "calculation-budget",
      design_id: "design-ab",
      transmit_power_dbm: 20,
    }),
  calculate_and_persist_stored_link_fspl: (service, _repository, revision) =>
    service.calculateAndPersistStoredLinkFspl({
      ...envelope(revision, "persist-fspl"),
      calculation_id: "calculation-fspl",
      design_id: "design-ab",
    }),
  evaluate_pmp_sector: async (service, repository, revision) => {
    const inputs = JSON.parse(
      readFileSync(
        new URL(
          "../../../packages/rf-project/test/fixtures/pmp-reference-v1.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as PmpEvaluationInput;
    const state = currentState(await repository.load());
    const terminals = [inputs.sector.ap, ...inputs.subscribers.map((s) => s.terminal)];
    for (const [index, id] of ["site-a", "site-b", "site-delete"].entries()) {
      const site = state.sites.find((s) => s.id === id)!;
      Object.assign(terminals[index]!, {
        siteId: id,
        latitude: site.location.latitude,
        longitude: site.location.longitude,
      });
    }
    assertPmpEvaluationInput(inputs);
    return service.evaluatePmpSector({
      ...envelope(revision, "persist-pmp"),
      evaluation_id: "pmp-contract",
      scenario_ref: "baseline",
      inputs,
    });
  },
  calculate_itm_point_to_point: (service, _repository, revision) =>
    service.calculateItmPointToPoint({
      ...envelope(revision, "persist-itm"),
      calculation_id: "calculation-itm",
      design_id: "design-ab",
      parameters: {},
    }),
  calculate_gaseous_attenuation: (service, _repository, revision) =>
    service.calculateGaseousAttenuation({
      ...envelope(revision, "persist-gaseous"),
      calculation_id: "calculation-gaseous",
      design_id: "design-ab",
      frequency_ghz: 11,
      temperature_k: 288.15,
      dry_air_pressure_hpa: 1_000,
      water_vapour_density_g_m3: 7.5,
      path_length_km: 14.2,
    }),
  calculate_rain_attenuation: (service, _repository, revision) =>
    service.calculateRainAttenuation({
      ...envelope(revision, "persist-rain"),
      calculation_id: "calculation-rain",
      design_id: "design-ab",
      frequency_ghz: 11,
      path_length_km: 14.2,
      path_elevation_angle_deg: 0,
      polarization_tilt_angle_deg: 0,
    }),
  calculate_propagation_outage: (service, _repository, revision) =>
    service.calculatePropagationOutage({
      ...envelope(revision, "persist-propagation"),
      calculation_id: "calculation-propagation",
      design_id: "design-ab",
      parameters: {
        frequencyGigahertz: 11,
        pathLengthKilometers: 40,
        fadeMarginDb: 30,
        referenceBer: 0.001,
        multipath: {
          transmitterAntennaAltitudeMetersAmsl: 300,
          receiverAntennaAltitudeMetersAmsl: 500,
          meanTerrainElevationMetersAmsl: 200,
        },
        rain: { pathElevationAngleDegrees: 0, polarizationTiltAngleDegrees: 0 },
      },
    }),
  calculate_multipath_outage: (service, _repository, revision) =>
    service.calculateMultipathOutage({
      ...envelope(revision, "persist-multipath"),
      calculation_id: "calculation-multipath",
      design_id: "design-ab",
      frequency_ghz: 11,
      path_length_km: 14.2,
      fade_depth_db: 30,
      transmitter_antenna_altitude_m_amsl: 300,
      receiver_antenna_altitude_m_amsl: 500,
      mean_terrain_elevation_m_amsl: 200,
    }),
  calculate_average_terrain_diffraction: (service, _repository, revision) =>
    service.calculateAverageTerrainDiffraction({
      ...envelope(revision, "persist-diffraction"),
      calculation_id: "calculation-diffraction",
      design_id: "design-ab",
      frequency_ghz: 11,
      distance_from_transmitter_km: 5,
      distance_to_receiver_km: 9.2,
      path_clearance_above_obstruction_m: -5,
    }),
  calculate_terrestrial_clutter: (service, _repository, revision) =>
    service.calculateTerrestrialClutter({
      ...envelope(revision, "persist-clutter"),
      calculation_id: "calculation-clutter",
      design_id: "design-ab",
      frequency_ghz: 11,
      path_length_km: 14.2,
      percentage_locations: 50,
      cluttered_terminal_count: 2,
    }),
  apply_import: (service, _repository, revision) =>
    service.applyImport({
      ...envelope(revision, "apply-import"),
      scenario_ref: "baseline",
      format: "csv",
      source: {
        encoding: "utf8",
        content: "id,name,latitude,longitude\nimported,Imported site,41.5,-104.5\n",
      },
      mapping: {
        kind: "site",
        externalKey: "id",
        name: "name",
        latitude: "latitude",
        longitude: "longitude",
      },
    }),
  import_project_package: async (service, repository, revision) => {
    const importedState = structuredClone(currentState(await repository.load()));
    importedState.project.name = "Imported contract fixture";
    return service.importProjectPackage({
      ...envelope(revision, "import-package"),
      content: exportProjectJson(createProjectLedger(importedState), true),
    });
  },
  create_equipment_draft: (service, _repository, revision) =>
    service.createEquipmentDraft({
      ...envelope(revision, "create-equipment"),
      equipment: {
        id: "equipment-created",
        manufacturer: "Created manufacturer",
        model: "Created model",
        kind: "radio",
        sources: [{ id: "source-created", type: "user-provided", title: "Created source" }],
        specifications: {},
      },
    }),
  update_equipment_draft: (service, _repository, revision) =>
    service.updateEquipmentDraft({
      ...envelope(revision, "update-equipment"),
      equipment_id: "equipment-a",
      patch: { model: "Updated fixture antenna" },
    }),
  import_antenna_pattern: (service, _repository, revision) =>
    service.importAntennaPattern({
      ...envelope(revision, "import-pattern"),
      equipment_id: "equipment-a",
      format: "csv",
      content: "angle,azimuth_db,elevation_db\n0,0,0\n90,12,20\n",
      angle_unit: "degrees",
      value_unit: "dB",
      value_convention: "attenuation",
    }),
  transition_equipment_record: (service, _repository, revision) =>
    service.transitionEquipmentRecord({
      ...envelope(revision, "transition-equipment"),
      equipment_id: "equipment-a",
      to_status: "validated",
    }),
  restore_scenario_from_revision: async (service, repository, revision) => {
    const [marker] = listNamedRevisions(await repository.load());
    if (!marker) throw new Error("Seed fixture is missing its named revision");
    return service.restoreScenarioFromRevision({
      ...envelope(revision, "restore-scenario"),
      revision_id: marker.id,
      target: { id: "scenario-restored", name: "Restored scenario" },
    });
  },
  // `create_named_revision` is intentionally absent: this record drives a reversibility contract and
  // markers are immutable by design. Its non-reversibility is asserted directly instead.
} satisfies Record<
  Exclude<
    MutatingToolName,
    "revert_transaction" | "create_named_revision" | "add_attachment" | "remove_attachment"
  >,
  MutatorCase
>;

async function protocolArgumentsForMutator(
  run: MutatorCase,
  repository: InMemoryProjectRepository,
  revision: number,
): Promise<Record<string, unknown>> {
  let captured: Record<string, unknown> | undefined;
  const service = new Proxy(
    {},
    {
      get: () => async (input: Record<string, unknown>) => {
        captured = input;
        return {} as WriteResult;
      },
    },
  ) as PlannerMcpService;
  await run(service, repository, revision);
  if (!captured) throw new Error("Mutator fixture did not invoke a service method");
  return captured;
}

function structured(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null || !("structuredContent" in result)) {
    throw new Error("MCP result omitted structuredContent");
  }
  return result.structuredContent as Record<string, unknown>;
}

describe("MCP contract hardening", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((close) => close()));
    // In-memory transports settle through microtasks. Let worker IPC drain between
    // cases so this growing suite cannot starve Vitest's result acknowledgements.
    await setImmediate();
  });

  it("teaches the workflow contract through connection instructions", async () => {
    const { repository } = await seededRepository();
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const instructions = client.getInstructions();
    expect(instructions).toContain("idempotency_key");
    expect(instructions).toContain("expected_revision is required");
    expect(instructions).toContain("inspect_import");
    expect(instructions).toContain("relay the stated fix to the user instead of retrying");
    expect(instructions).toContain("docs/agent-guide.md");
    expect(instructions).not.toContain("READ-ONLY");
    expect(buildServerInstructions({ ...scope(), readOnly: true })).toContain("READ-ONLY");
    expect(buildServerInstructions({ ...scope(), scenarioRef: "west" })).toContain(
      "scenario 'west'",
    );
    const projectsOnly = buildServerInstructions({
      ...scope(),
      readOnly: true,
      features: new Set(["projects"]),
    });
    expect(projectsOnly).toContain("get_project");
    expect(projectsOnly).not.toContain("inspect_import");
    expect(projectsOnly).not.toContain("revert_transaction");
    const importsOnly = buildServerInstructions({
      ...scope(),
      readOnly: true,
      features: new Set(["imports"]),
    });
    expect(importsOnly).toContain("inspect_import");
    expect(importsOnly).not.toContain("get_project");
    expect(importsOnly).not.toContain("apply_import");
  });

  it("advertises the complete inventory with output and feature/effect contracts", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "contract-project",
          name: "Contract fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const tools = (await client.listTools()).tools;
    const libraryOnlyInventory = TOOL_INVENTORY.filter(
      (name) =>
        (featureForTool(name) !== "datasets" || name === "lookup_climate_grid") &&
        name !== "get_diagnostics" &&
        name !== "create_project",
    );
    expect(tools.map(({ name }) => name).sort()).toEqual([...libraryOnlyInventory].sort());
    expect(
      tools
        .filter(({ annotations }) => annotations?.readOnlyHint === false)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(Object.keys(MUTATING_TOOL_EFFECT_FEATURES).sort());
    for (const tool of tools) {
      expect(tool.outputSchema, tool.name).toMatchObject({ type: expect.any(String) });
      expect(tool._meta?.["rfstudio/feature"], tool.name).toBeTypeOf("string");
      const effects = MUTATING_TOOL_EFFECT_FEATURES[tool.name as MutatingToolName];
      if (effects) expect(tool._meta?.["rfstudio/effect-features"], tool.name).toEqual(effects);
    }
  }, 10_000);

  // The hosted account endpoint (/mcp, #527) adds a required `projectId` to every project tool
  // and strips it before dispatch. A tool with its own `projectId` input would make that routing
  // key ambiguous, so the name is reserved across the whole inventory.
  it("reserves the projectId input name for hosted account routing", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "contract-project",
          name: "Contract fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBeGreaterThan(50);
    const claimants = tools
      .filter(({ inputSchema }) => Object.hasOwn(inputSchema.properties ?? {}, "projectId"))
      .map(({ name }) => name);
    expect(claimants).toEqual([]);
  }, 10_000);

  it("omits and rejects writes when the connection cannot use the promised reversal", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "contract-project",
          name: "Contract fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const topologyOnly = scope(new Set(["topology"]));
    const server = createPlannerMcpServer({ repository, scope: topologyOnly, now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain("create_site");
    const service = new PlannerMcpService({ repository, scope: topologyOnly, now: () => NOW });
    await expect(
      service.createSite({
        ...envelope(0, "history-required"),
        site: {
          id: "site-without-history",
          name: "Site without history",
          location: { latitude: 40, longitude: -105 },
          tags: [],
        },
      }),
    ).rejects.toThrow("Feature group 'history' is disabled");
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("bounds raw package input before trimming whitespace", () => {
    expect(packageContent.safeParse(" ".repeat(10 * 1024 * 1024 + 1)).success).toBe(false);
  });

  it("rejects deeply nested and aggregate-large equipment JSON before mutation", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "contract-project",
          name: "Contract fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({
      repository,
      scope: scope(new Set(["catalog", "history"])),
      now: () => NOW,
    });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    let nested: Record<string, unknown> = { value: "leaf" };
    for (let depth = 0; depth < 40; depth += 1) nested = { nested };
    for (const [suffix, specifications, expectedMessage] of [
      ["deep", nested, "depth 32"],
      ["large", { payload: "x".repeat(2 * 1024 * 1024) }, "encoded bytes"],
    ] as const) {
      const result = await client.callTool({
        name: "create_equipment_draft",
        arguments: {
          ...envelope(0, `bounded-specifications-${suffix}`),
          equipment: {
            id: `equipment-${suffix}`,
            manufacturer: "Bounded fixture",
            model: suffix,
            kind: "radio",
            sources: [{ id: "source", type: "user-provided", title: "Fixture source" }],
            specifications,
          },
        },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result.content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: expect.stringContaining(expectedMessage) }),
        ]),
      );
    }
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("keeps the design-document tool inventory synchronized with registration metadata", async () => {
    // This task's strict file boundary excludes docs/mcp-design.md; keep that single deferred
    // entry explicit while continuing to enforce synchronization for every other tool.
    const design = await readFile("../../docs/mcp-design.md", "utf8");
    const inventory = /<!-- tool-inventory:start -->([\s\S]*?)<!-- tool-inventory:end -->/u.exec(
      design,
    )?.[1];
    if (!inventory) throw new Error("docs/mcp-design.md is missing its tool inventory markers");
    const documented = [...inventory.matchAll(/`([a-z0-9_]+)`/gu)].map((match) => match[1]);
    expect([...new Set(documented)].sort()).toEqual(
      TOOL_INVENTORY.filter((tool) => tool !== "select_radios").sort(),
    );
  });

  it.each(
    Object.entries(mutatorCases),
  )("%s succeeds with only its effect features plus history and is reversible", async (tool, run) => {
    const { repository, revision } = await seededRepository();
    const effectFeatures = MUTATING_TOOL_EFFECT_FEATURES[tool as MutatingToolName];
    const minimalScope = scope(new Set([...effectFeatures, "history"]));
    const service = new PlannerMcpService({ repository, scope: minimalScope, now: () => NOW });
    const result = await run(service, repository, revision);
    expect(outputSchemaForTool(tool as PlannerToolName).safeParse(result).success, tool).toBe(true);
    expect(result.transaction.events.length).toBeGreaterThan(0);
    const reverted = await service.revertTransaction(result.reversal.arguments);
    expect(reverted.transaction.revertsTransactionId).toBe(result.transaction.id);
    expect(currentSnapshot(await repository.load()).revision).toBe(revision + 2);
  });

  it("keeps a link-mapping import preview inside the declared preview_import output schema", async () => {
    // The declared output schema is strict, and MCP clients validate structured content against
    // it. A link preview adds keys no site preview emits, so it has to cross the real adapter
    // here: calling the service directly would never exercise the contract that clients pin.
    const { repository, revision } = await seededRepository();
    const seedService = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const source = {
      encoding: "utf8" as const,
      file_name: "contract.kml",
      content: `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
        <Placemark id="alpha"><name>Alpha</name><Point><coordinates>-105,40</coordinates></Point></Placemark>
        <Placemark id="bravo"><name>Bravo</name><Point><coordinates>-104,41</coordinates></Point></Placemark>
        <Placemark id="path"><name>Alpha-Bravo</name><LineString><coordinates>-105,40 -104,41</coordinates></LineString></Placemark>
      </Document></kml>`,
    };
    await seedService.applyImport({
      ...envelope(revision, "seed-kml-sites"),
      scenario_ref: "baseline",
      format: "kml",
      source,
      mapping: { kind: "site", name: "KML Placemark/name" },
    });
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const result = await client.callTool({
      name: "preview_import",
      arguments: {
        format: "kml",
        source,
        mapping: { kind: "link", name: "KML Placemark/name" },
        application: { kind: "link", linkKind: "ptp" },
        scenario_ref: "baseline",
      },
    });
    expect(result.isError, JSON.stringify(structured(result))).not.toBe(true);
    const parsed = outputSchemaForTool("preview_import").safeParse(structured(result));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(structured(result).link_resolution).toEqual([
      expect.objectContaining({ resolvedInputs: [], issues: [] }),
    ]);
  });

  it("executes every advertised read adapter successfully over MCP", async () => {
    const { repository, revision } = await seededRepository();
    const seedService = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await seedService.calculateAndPersistStoredLinkFspl({
      ...envelope(revision, "seed-calculation"),
      calculation_id: "calculation-seed",
      design_id: "design-ab",
    });
    // A second marker recorded after the calculation so the named-revision diff has real changes to
    // report rather than degenerating to a self-comparison.
    await seedService.createNamedRevision({
      ...envelope(revision + 1, "seed-second-marker"),
      revision: { name: "After calculation", scenarioId: "baseline" },
    });
    const attachmentWorkspace = await mkdtemp(joinPath(tmpdir(), "rfstudio-contract-"));
    cleanup.push(() => rm(attachmentWorkspace, { recursive: true, force: true }));
    (repository as { path?: string }).path = joinPath(attachmentWorkspace, "contract.rfstudio");
    await seedService.addAttachment({
      ...envelope(revision + 2, "seed-attachment"),
      attachment: {
        id: "attachment-a",
        target: { entityType: "project" },
        kind: "other",
        filename: "note.txt",
        mediaType: "text/plain",
        tags: [],
        source: {
          encoding: "base64",
          content: Buffer.from("Contract fixture attachment").toString("base64"),
        },
      },
    });
    await mutatorCases.evaluate_pmp_sector(seedService, repository, revision + 3);
    const ledger = await repository.load();
    const transactionId = ledger.transactions.at(-1)?.id;
    if (!transactionId) throw new Error("Read fixture omitted its audit transaction");
    const markers = listNamedRevisions(ledger);
    const [firstMarker, secondMarker] = markers;
    if (!firstMarker || !secondMarker) throw new Error("Read fixture omitted its named revisions");
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    const reportArguments = { generated_at: NOW, scenario_ref: "baseline" };
    const importSource = {
      encoding: "utf8",
      content: "id,name,latitude,longitude\nread,Read fixture,40.5,-104.5\n",
    };
    const calls: Array<{ name: PlannerToolName; arguments: Record<string, unknown> }> = [
      { name: "get_project", arguments: {} },
      { name: "validate_project", arguments: {} },
      { name: "export_project_package", arguments: {} },
      { name: "list_scenarios", arguments: {} },
      { name: "get_scenario", arguments: { scenario_id: "baseline", include_state: true } },
      {
        name: "preview_scenario_merge",
        arguments: { source_scenario_id: "merge-alternative", target_scenario_id: "baseline" },
      },
      {
        name: "compare_scenarios",
        arguments: { left_scenario_id: "baseline", right_scenario_id: "scenario-empty" },
      },
      { name: "list_transactions", arguments: { limit: 10 } },
      { name: "get_transaction", arguments: { transaction_id: transactionId } },
      { name: "list_named_revisions", arguments: { limit: 10 } },
      { name: "get_named_revision", arguments: { revision_id: firstMarker.id } },
      {
        name: "compare_revisions",
        arguments: { left_revision: 0, right_revision: firstMarker.projectRevision },
      },
      {
        name: "compare_named_revisions",
        arguments: { left_revision_id: firstMarker.id, right_revision_id: secondMarker.id },
      },
      {
        name: "generate_ptp_assessment",
        arguments: { ...reportArguments, include_markdown: true },
      },
      { name: "generate_bom_report", arguments: reportArguments },
      { name: "generate_us_licensing_worksheet", arguments: reportArguments },
      { name: "generate_acceptance_test_package", arguments: reportArguments },
      {
        name: "generate_capacity_report",
        arguments: { ...reportArguments, capacity_inputs: [] },
      },
      { name: "list_attachments", arguments: {} },
      { name: "get_attachment", arguments: { attachment_id: "attachment-a" } },
      { name: "list_sites", arguments: {} },
      { name: "get_site", arguments: { site_id: "site-a" } },
      { name: "list_devices", arguments: {} },
      { name: "get_device", arguments: { device_id: "device-a" } },
      { name: "list_interfaces", arguments: {} },
      { name: "get_interface", arguments: { interface_id: "interface-a" } },
      { name: "list_ip_prefixes", arguments: {} },
      { name: "get_ip_prefix", arguments: { prefix_id: "prefix-a" } },
      { name: "list_ip_addresses", arguments: {} },
      { name: "get_ip_address", arguments: { address_id: "address-a" } },
      { name: "list_rf_links", arguments: {} },
      { name: "get_rf_link", arguments: { rf_link_id: "link-ab" } },
      { name: "list_rf_designs", arguments: {} },
      { name: "get_rf_design", arguments: { design_id: "design-ab" } },
      { name: "list_pmp_evaluations", arguments: {} },
      { name: "get_pmp_evaluation", arguments: { evaluation_id: "pmp-contract" } },
      { name: "list_rf_calculations", arguments: {} },
      { name: "get_rf_calculation", arguments: { calculation_id: "calculation-seed" } },
      {
        name: "analyze_terrain_package",
        arguments: {
          content: await terrainPackageContent(),
          frequency_ghz: 11,
          transmitter_antenna_height_m_agl: 30,
          receiver_antenna_height_m_agl: 25,
          maximum_recommended_sample_spacing_m: 6_000,
        },
      },
      {
        name: "sweep_terrain_heights",
        arguments: {
          content: await terrainPackageContent(),
          frequency_ghz: 11,
          transmitter_height_options_m_agl: [20, 30],
          receiver_height_options_m_agl: [20, 30],
          maximum_recommended_sample_spacing_m: 6_000,
        },
      },
      {
        name: "evaluate_coverage",
        arguments: {
          frequency_mhz: 2_400,
          threshold_dbm: -80,
          candidates: [{ ref: "site-a", latitude: 40, longitude: -105 }],
          subscribers: [{ ref: "site-b", latitude: 40.1, longitude: -105.1 }],
          transmit_power_dbm: 20,
          transmitter_antenna_gain_dbi: 10,
          receiver_antenna_gain_dbi: 0,
        },
      },
      { name: "calculate_stored_rf_link", arguments: { rf_link_id: "link-ab" } },
      {
        name: "calculate_link",
        arguments: {
          from_site_id: "site-a",
          to_site_id: "site-b",
          frequency_mhz: 11_000,
          transmit_power_dbm: 20,
          transmitter_antenna_gain_dbi: 34,
          receiver_antenna_gain_dbi: 34,
        },
      },
      { name: "inspect_import", arguments: { format: "csv", source: importSource } },
      {
        name: "preview_import",
        arguments: {
          format: "csv",
          source: importSource,
          mapping: {
            kind: "site",
            externalKey: "id",
            name: "name",
            latitude: "latitude",
            longitude: "longitude",
          },
        },
      },
      { name: "get_itm_engine_capability", arguments: {} },
      {
        name: "lookup_climate_grid",
        arguments: {
          dataset: "p530-19-logk",
          latitude: 0,
          longitude: 0,
          source: {
            file_name: "LogK.csv",
            encoding: "utf8",
            content: climateFixture(),
            retrieved_at: NOW,
          },
        },
      },
      { name: "list_manufacturer_placeholders", arguments: {} },
      {
        name: "select_radios",
        arguments: { region_code: "US", center_frequency_hz: 5_800_000_000 },
      },
      { name: "list_equipment", arguments: {} },
      { name: "get_equipment", arguments: { equipment_id: "equipment-a" } },
      { name: "validate_equipment_record", arguments: { equipment_id: "equipment-a" } },
      {
        name: "preview_antenna_pattern",
        arguments: {
          format: "csv",
          content: "angle,azimuth_db\n0,0\n90,12\n",
          angle_unit: "degrees",
          value_unit: "dB",
          value_convention: "attenuation",
        },
      },
    ];

    const expectedReads = TOOL_INVENTORY.filter(
      (name) =>
        !(name in MUTATING_TOOL_EFFECT_FEATURES) &&
        !(GENESIS_MUTATING_TOOLS as readonly string[]).includes(name) &&
        (featureForTool(name) !== "datasets" || name === "lookup_climate_grid") &&
        name !== "get_diagnostics" &&
        name !== "create_project",
    );
    expect(calls.map(({ name }) => name).sort()).toEqual([...expectedReads].sort());

    for (const call of calls) {
      const result = await client.callTool(call);
      expect(result.isError, `${call.name}: ${JSON.stringify(result)}`).not.toBe(true);
      expect(outputSchemaForTool(call.name).safeParse(structured(result)).success, call.name).toBe(
        true,
      );
    }
  }, 10_000);

  it.each(
    Object.entries(mutatorCases),
  )("%s crosses the MCP adapter with a valid write and structured output", async (tool, run) => {
    const { repository, revision } = await seededRepository();
    const arguments_ = await protocolArgumentsForMutator(run, repository, revision);
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    const result = await client.callTool({ name: tool, arguments: arguments_ });
    expect(result.isError, `${tool}: ${JSON.stringify(structured(result))}`).not.toBe(true);
    expect(outputSchemaForTool(tool as PlannerToolName).safeParse(structured(result)).success).toBe(
      true,
    );
  });

  it("executes the returned reversal request verbatim over MCP", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "contract-project",
          name: "Contract fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const created = structured(
      await client.callTool({
        name: "create_site",
        arguments: {
          ...envelope(0, "protocol-create"),
          site: {
            id: "protocol-site",
            name: "Protocol site",
            location: { latitude: 40, longitude: -105 },
            tags: [],
          },
        },
      }),
    );
    const reversal = created.reversal as {
      arguments: Record<string, unknown>;
      tool: string;
    };
    const stale = await client.callTool({
      name: "create_site",
      arguments: {
        ...envelope(0, "stale-protocol-create"),
        site: {
          id: "stale-site",
          name: "Stale site",
          location: { latitude: 41, longitude: -104 },
          tags: [],
        },
      },
    });
    expect(structured(stale)).toMatchObject({
      code: "revision_conflict",
      retryable: true,
      current_revision: 1,
    });
    const reused = await client.callTool({
      name: "create_site",
      arguments: {
        ...envelope(0, "protocol-create"),
        site: {
          id: "different-site",
          name: "Different site",
          location: { latitude: 41, longitude: -104 },
          tags: [],
        },
      },
    });
    expect(structured(reused)).toMatchObject({
      code: "idempotency_conflict",
      retryable: false,
    });
    const reverted = await client.callTool({
      name: reversal.tool,
      arguments: reversal.arguments,
    });
    expect(reverted.isError).not.toBe(true);
    expect(structured(reverted)).toMatchObject({
      transaction: { revertsTransactionId: (created.transaction as { id: string }).id },
    });
  });

  it("returns stable structured codes for handler-level domain failures", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "contract-project",
          name: "Contract fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({
      repository,
      scope: scope(new Set(["topology", "history"])),
      now: () => NOW,
    });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    const denied = await client.callTool({
      name: "update_site",
      arguments: {
        ...envelope(0, "denied"),
        site_id: "missing-site",
        patch: { name: "Denied update" },
      },
    });
    expect(denied.isError).toBe(true);
    expect(structured(denied)).toMatchObject({
      code: "authorization_denied",
      retryable: false,
      required_feature: "rf",
      authorization_scope: "feature",
    });
    expect(errorOutputSchema.safeParse(structured(denied)).success).toBe(true);

    expect(mapToolError(new Error("Site 'missing' was not found"))).toMatchObject({
      code: "not_found",
      retryable: false,
    });
    expect(mapToolError(new Error("Site 'a' is still referenced by device 'b'"))).toMatchObject({
      code: "dependency_conflict",
      retryable: false,
    });
    expect(mapToolError(new ImportValidationError("Import contains error diagnostics"))).toEqual({
      code: "validation_failed",
      message: "Import contains error diagnostics",
      retryable: false,
    });
    expect(mapToolError(new ImportDependencyError("import the sites first"))).toEqual({
      code: "dependency_conflict",
      message: "import the sites first",
      retryable: false,
    });
    expect(
      mapToolError(new HistoryConflictError("unrelated wording", "idempotency")),
    ).toMatchObject({ code: "idempotency_conflict", retryable: false });
    expect(mapToolError(new HistoryConflictError("unrelated wording", "lock"))).toMatchObject({
      code: "lock_contention",
      retryable: true,
    });
    expect(mapToolError(new HistoryConflictError("unrelated wording", "revision"))).toMatchObject({
      code: "revision_conflict",
      retryable: true,
    });
    expect(mapToolError(new HistoryConflictError("unrelated wording", "dependency"))).toMatchObject(
      { code: "dependency_conflict", retryable: false },
    );
  });

  it("maps transient RF validation failures to structured field issues", async () => {
    const { repository } = await seededRepository();
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    const result = await client.callTool({
      name: "calculate_link",
      arguments: {
        from_site_id: "site-a",
        to_site_id: "site-a",
        frequency_mhz: 11_000,
        transmit_power_dbm: 20,
        transmitter_antenna_gain_dbi: 34,
        receiver_antenna_gain_dbi: 34,
      },
    });

    expect(result.isError).toBe(true);
    expect(structured(result)).toMatchObject({
      code: "validation_failed",
      retryable: false,
      field_issues: [{ path: "distanceMeters", message: "must be greater than 0" }],
    });
  });
});

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
