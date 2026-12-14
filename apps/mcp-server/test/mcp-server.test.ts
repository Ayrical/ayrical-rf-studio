import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  HistoryConflictError,
  IMPLICIT_BASELINE_WRITE_WARNING,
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
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import {
  FileProjectRepository,
  type FileRepositoryOptions,
  InMemoryProjectRepository,
  type ProjectRepository,
  RECLAIM_CLAIM_MS,
} from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";
import { mapToolError } from "../src/tool-errors.js";

const NOW = "2026-07-14T12:00:00.000Z";

function ledger() {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project-1",
      name: "Test Network",
      createdAt: NOW,
      actorId: "owner-1",
    }),
  );
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "agent-7",
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "project-1",
    ...overrides,
  };
}

function siteInput(id = "site-a") {
  return {
    id,
    name: id === "site-a" ? "North Tower" : "South Tower",
    location:
      id === "site-a"
        ? { latitude: 41.8781, longitude: -87.6298 }
        : { latitude: 41.95, longitude: -87.7 },
    structureType: "tower" as const,
    structureHeightM: 30,
    tags: ["test"],
  };
}

async function durableRfService() {
  const state = createEmptyProject({
    projectId: "project-1",
    name: "RF model test",
    createdAt: NOW,
    actorId: "owner-1",
  });
  const provenance = { method: "manual" as const, actorId: "owner-1", recordedAt: NOW };
  state.sites.push(
    {
      id: "site-a",
      scenarioId: "baseline",
      name: "A",
      location: { latitude: 40, longitude: -105 },
      tags: [],
      provenance,
    },
    {
      id: "site-b",
      scenarioId: "baseline",
      name: "B",
      location: { latitude: 40.1, longitude: -104.9 },
      tags: [],
      provenance,
    },
  );
  state.rfLinks.push({
    id: "link-ab",
    scenarioId: "baseline",
    name: "A-B",
    kind: "licensed-microwave",
    endpointA: { siteId: "site-a", antennaHeightM: 30 },
    endpointB: { siteId: "site-b", antennaHeightM: 25 },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
  });
  const repository = new InMemoryProjectRepository(createProjectLedger(state));
  const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
  await service.createRfDesign({
    expected_revision: 0,
    idempotency_key: "create-model-design",
    reason: "Create durable model parent",
    design: {
      id: "design-ab",
      scenarioId: "baseline",
      rfLinkId: "link-ab",
      name: "A-B model inputs",
      status: "ready",
      endpointA: { radio: {}, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: { frequencyMHz: 11_000, distanceKm: 14.2 },
      requestedModels: ["gaseous", "rain", "multipath", "diffraction", "clutter"],
      missingInputs: [],
      references: [],
    },
  });
  return { repository, service };
}

describe("audited MCP service", () => {
  const catalogSource = {
    id: "uploaded-datasheet",
    type: "user-provided" as const,
    title: "User uploaded equipment source",
  };

  function equipmentDraft(id = "equipment-1") {
    return {
      id,
      manufacturer: "User supplied manufacturer",
      model: "User supplied model",
      kind: "antenna" as const,
      sources: [catalogSource],
      specifications: {},
    };
  }

  it("exposes standards-versioned gas and rain models without inventing climate inputs", async () => {
    const { service } = await durableRfService();
    const gas = await service.calculateGaseousAttenuation({
      expected_revision: 1,
      idempotency_key: "gas",
      reason: "Persist gaseous attenuation",
      calculation_id: "calculation-gas",
      design_id: "design-ab",
      frequency_ghz: 11.175,
      temperature_k: 288.15,
      dry_air_pressure_hpa: 1_000,
      water_vapour_density_g_m3: 7.5,
      path_length_km: 25,
    });
    expect(gas.calculation).toMatchObject({
      status: "complete",
      model: { version: expect.stringContaining("P.676-13") },
      outputs: { totalPathAttenuationDb: expect.any(Number) },
    });
    const missingRain = await service.calculateRainAttenuation({
      expected_revision: 2,
      idempotency_key: "missing-rain",
      reason: "Persist missing rain evidence",
      calculation_id: "calculation-rain-blocked",
      design_id: "design-ab",
      frequency_ghz: 11.175,
      path_length_km: 25,
      path_elevation_angle_deg: 0,
      polarization_tilt_angle_deg: 90,
    });
    expect(missingRain.calculation).toMatchObject({
      status: "blocked",
      missingInputs: [
        { path: "inputs.rainRateExceeded001MillimetersPerHour" },
        { path: "inputs.precipitationPhase" },
      ],
    });
    const rain = await service.calculateRainAttenuation({
      expected_revision: 3,
      idempotency_key: "rain",
      reason: "Persist calculated rain attenuation",
      calculation_id: "calculation-rain",
      design_id: "design-ab",
      frequency_ghz: 11.175,
      path_length_km: 25,
      path_elevation_angle_deg: 0,
      polarization_tilt_angle_deg: 90,
      rain_rate_exceeded_001_mm_h: 42,
      precipitation_phase: "liquid-rain-only",
    });
    expect(rain.calculation).toMatchObject({
      status: "complete",
      outputs: { attenuationExceededDb: expect.any(Number) },
    });
    const failedGas = await service.calculateGaseousAttenuation({
      expected_revision: 4,
      idempotency_key: "invalid-gas-state",
      reason: "Persist model validation failure",
      calculation_id: "calculation-gas-failed",
      design_id: "design-ab",
      frequency_ghz: 11.175,
      temperature_k: 288.15,
      dry_air_pressure_hpa: 1_000,
      water_vapour_partial_pressure_hpa: 10,
      water_vapour_density_g_m3: 7.5,
    });
    expect(failedGas.calculation).toMatchObject({
      status: "failed",
      inputs: {
        waterVapourPartialPressureHectopascals: 10,
        waterVapourDensityGramsPerCubicMeter: 7.5,
      },
      failure: { code: "RF_INPUT_VALIDATION_FAILED" },
    });
    expect(failedGas.calculation.outputs).toBeUndefined();
  });

  it("exposes multipath, diffraction, and clutter evaluations without inventing applicability facts", async () => {
    const { service } = await durableRfService();
    const multipathBase = {
      design_id: "design-ab",
      frequency_ghz: 11,
      path_length_km: 40,
      fade_depth_db: 30,
      transmitter_antenna_altitude_m_amsl: 300,
      receiver_antenna_altitude_m_amsl: 500,
      mean_terrain_elevation_m_amsl: 200,
    };
    expect(
      await service.calculateMultipathOutage({
        ...multipathBase,
        expected_revision: 1,
        idempotency_key: "multipath-blocked",
        reason: "Persist missing multipath evidence",
        calculation_id: "calculation-multipath-blocked",
      }),
    ).toMatchObject({
      calculation: {
        status: "blocked",
        missingInputs: [
          { path: "inputs.geoclimaticFactorWorstMonthPercent" },
          { path: "inputs.refractivityIncreaseDnd75NUnits" },
          { path: "inputs.pathClearanceCondition" },
          { path: "inputs.meanTerrainExcludesTrees" },
        ],
      },
    });
    expect(
      await service.calculateMultipathOutage({
        ...multipathBase,
        expected_revision: 2,
        idempotency_key: "multipath-complete",
        reason: "Persist multipath output",
        calculation_id: "calculation-multipath",
        mean_terrain_excludes_trees: true,
        geoclimatic_factor_worst_month_percent: 0.0001,
        refractivity_increase_dnd75_n_units: 20,
        path_clearance_condition: "grazing-or-better-at-k-1.33",
        input_provenance: [
          {
            source_id: "fixture",
            source_type: "measurement",
            name: "MCP RF reference fixture",
          },
        ],
      }),
    ).toMatchObject({
      calculation: {
        status: "complete",
        model: { version: expect.stringContaining("P.530-19") },
        outputs: { fadeExceedanceWorstMonthPercent: expect.any(Number) },
      },
    });
    expect(
      await service.calculateAverageTerrainDiffraction({
        expected_revision: 3,
        idempotency_key: "diffraction-blocked",
        reason: "Persist missing diffraction evidence",
        calculation_id: "calculation-diffraction",
        design_id: "design-ab",
        frequency_ghz: 11,
        distance_from_transmitter_km: 10,
        distance_to_receiver_km: 20,
        path_clearance_above_obstruction_m: -5,
      }),
    ).toMatchObject({
      calculation: {
        status: "blocked",
        missingInputs: [{ path: "inputs.terrainModel" }, { path: "inputs.clutterTreatment" }],
      },
    });
    expect(
      await service.calculateTerrestrialClutter({
        expected_revision: 4,
        idempotency_key: "clutter-blocked",
        reason: "Persist missing clutter evidence",
        calculation_id: "calculation-clutter-blocked",
        design_id: "design-ab",
        frequency_ghz: 6,
        path_length_km: 5,
        percentage_locations: 50,
        cluttered_terminal_count: 2,
      }),
    ).toMatchObject({
      calculation: {
        status: "blocked",
        missingInputs: [
          { path: "inputs.environment" },
          { path: "inputs.terminalHeightCondition" },
          { path: "inputs.underlyingModelClutterAccounting" },
        ],
      },
    });
    const unsupportedClutter = await service.calculateTerrestrialClutter({
      expected_revision: 5,
      idempotency_key: "clutter-unsupported",
      reason: "Persist unsupported clutter evidence",
      calculation_id: "calculation-clutter-unsupported",
      design_id: "design-ab",
      frequency_ghz: 6,
      path_length_km: 5,
      percentage_locations: 50,
      cluttered_terminal_count: 2,
      environment: "urban-or-suburban",
      terminal_height_condition: "well-below-clutter",
      underlying_model_clutter_accounting: "already-accounted",
    });
    expect(unsupportedClutter.calculation.status).toBe("blocked");
    expect(unsupportedClutter.calculation.warnings).toContainEqual(
      expect.stringContaining("P2108_TERRESTRIAL_CLUTTER_DOUBLE_COUNTING"),
    );
  });

  it("verifies uploaded terrain packages before exposing Fresnel analysis to agents", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(ledger()),
      scope: scope(),
      now: () => NOW,
    });
    const plan = planTerrainPath({
      start: { longitude: -87.6298, latitude: 41.8781 },
      end: { longitude: -87.7, latitude: 41.95 },
      targetSpacingMeters: 500,
    });
    const profile = await acquireTerrainProfile(
      { id: "profile:mcp", linkId: "link:mcp", plan },
      {
        id: "fixture",
        async fetchPoint(request) {
          return {
            elevationMeters: 180 + request.index,
            source: {
              providerId: "fixture",
              datasetName: "Uploaded terrain fixture",
              serviceVersion: "fixture-1",
              endpoint: "urn:test:terrain",
              retrievedAt: NOW,
              rasterId: 1,
              acquisitionDate: "2026-07-14",
              resolutionMeters: 30,
              responseSha256: sha256Text(`sample:${request.index}`),
            },
          };
        },
      },
      { now: () => NOW },
    );
    const content = serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
    const result = await service.analyzeTerrainPackage({
      content,
      frequency_ghz: 11.175,
      transmitter_antenna_height_m_agl: 30,
      receiver_antenna_height_m_agl: 30,
      maximum_recommended_sample_spacing_m: 600,
    });
    expect(result).toMatchObject({
      profile: {
        id: "profile:mcp",
        link_id: "link:mcp",
        payload_sha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
      },
      analysis: { value: { points: expect.any(Array) } },
    });
    await expect(
      service.analyzeTerrainPackage({
        content: content.replace("180", "999"),
        frequency_ghz: 11.175,
        transmitter_antenna_height_m_agl: 30,
        receiver_antenna_height_m_agl: 30,
        maximum_recommended_sample_spacing_m: 600,
      }),
    ).rejects.toThrow(/checksum/u);
  });

  it("reuses an uploaded terrain package by handle without re-sending the bytes", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(ledger()),
      scope: scope(),
      now: () => NOW,
    });
    const plan = planTerrainPath({
      start: { longitude: -87.6298, latitude: 41.8781 },
      end: { longitude: -87.7, latitude: 41.95 },
      targetSpacingMeters: 500,
    });
    const profile = await acquireTerrainProfile(
      { id: "profile:handle", linkId: "link:handle", plan },
      {
        id: "fixture",
        async fetchPoint(request) {
          return {
            elevationMeters: 180 + request.index,
            source: {
              providerId: "fixture",
              datasetName: "Uploaded terrain fixture",
              serviceVersion: "fixture-1",
              endpoint: "urn:test:terrain",
              retrievedAt: NOW,
              rasterId: 1,
              acquisitionDate: "2026-07-14",
              resolutionMeters: 30,
              responseSha256: sha256Text(`sample:${request.index}`),
            },
          };
        },
      },
      { now: () => NOW },
    );
    const content = serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
    const analyzeArgs = {
      frequency_ghz: 11.175,
      transmitter_antenna_height_m_agl: 30,
      receiver_antenna_height_m_agl: 30,
      maximum_recommended_sample_spacing_m: 600,
    } as const;

    // First call ships the bytes and learns the content-addressed handle.
    const first = await service.analyzeTerrainPackage({ content, ...analyzeArgs });
    const handle = first.package_handle as string;
    expect(handle).toMatch(/^[0-9a-f]{64}$/u);
    expect(handle).toBe((first.profile as { payload_sha256: string }).payload_sha256);

    // A repeat call may send only the digest; the analysis must be byte-identical to re-parsing the
    // bytes. If the handle path re-fetched or drifted, the analysis would differ and this fails.
    const byRef = await service.analyzeTerrainPackage({ package_ref: handle, ...analyzeArgs });
    expect(byRef.analysis).toStrictEqual(first.analysis);
    expect(byRef.package_handle).toBe(handle);

    // The same session handle also serves the sweep tool.
    const swept = await service.sweepTerrainHeights({
      package_ref: handle,
      frequency_ghz: 11.175,
      transmitter_height_options_m_agl: [20, 40],
      receiver_height_options_m_agl: [20, 40],
      maximum_recommended_sample_spacing_m: 600,
    });
    expect(swept.package_handle).toBe(handle);

    // A handle the server never verified this session is not a licence to fetch: it is rejected with
    // a typed not_found that tells the agent to re-send bytes from acquisition or another source.
    await expect(
      service.analyzeTerrainPackage({ package_ref: "0".repeat(64), ...analyzeArgs }),
    ).rejects.toThrow(/held in this session/u);

    // Exactly one of content or package_ref is required — both, or neither, is a validation error.
    await expect(
      service.analyzeTerrainPackage({ content, package_ref: handle, ...analyzeArgs }),
    ).rejects.toThrow(/exactly one/u);
    await expect(service.analyzeTerrainPackage({ ...analyzeArgs })).rejects.toThrow(/exactly one/u);
  });

  it("lists identity-only manufacturer placeholders", async () => {
    const service = new PlannerMcpService({
      repository: new InMemoryProjectRepository(ledger()),
      scope: scope(),
      now: () => NOW,
    });
    const result = await service.listManufacturerPlaceholders();
    expect((result.manufacturers as Array<{ name: string }>).map(({ name }) => name)).toEqual([
      "Example Radio",
    ]);
    expect(JSON.stringify(result)).not.toContain("performanceTable");
  });

  it("requires source provenance and enforces ordered catalog transitions", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await expect(
      service.createEquipmentDraft({
        expected_revision: 0,
        idempotency_key: "missing-source",
        reason: "Must fail",
        equipment: { ...equipmentDraft(), sources: [] },
      }),
    ).rejects.toThrow("PROVENANCE_REQUIRED");
    expect(currentSnapshot(await repository.load()).revision).toBe(0);

    await service.createEquipmentDraft({
      expected_revision: 0,
      idempotency_key: "create-equipment",
      reason: "Create sourced draft",
      equipment: equipmentDraft(),
    });
    await expect(
      service.transitionEquipmentRecord({
        expected_revision: 1,
        idempotency_key: "skip-review",
        reason: "Invalid skip",
        equipment_id: "equipment-1",
        to_status: "published",
      }),
    ).rejects.toThrow("Invalid catalog lifecycle transition");
    const validated = await service.transitionEquipmentRecord({
      expected_revision: 1,
      idempotency_key: "validate-equipment",
      reason: "Source verified",
      equipment_id: "equipment-1",
      to_status: "validated",
    });
    expect(validated.reversal.tool).toBe("revert_transaction");
    await service.transitionEquipmentRecord({
      expected_revision: 2,
      idempotency_key: "review-equipment",
      reason: "Engineering review complete",
      equipment_id: "equipment-1",
      to_status: "reviewed",
    });
    await service.transitionEquipmentRecord({
      expected_revision: 3,
      idempotency_key: "publish-equipment",
      reason: "Approved for internal use",
      equipment_id: "equipment-1",
      to_status: "published",
    });
    expect(currentState(await repository.load()).equipment[0]?.catalogSnapshot?.lifecycle).toBe(
      "published",
    );
  });

  it("rejects a procurement product that disagrees with the equipment pin", async () => {
    // Otherwise a binding named for one radio could order parts for a different radio.
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    try {
      await service.createEquipmentDraft({
        expected_revision: 0,
        idempotency_key: "mismatched-procurement-product",
        reason: "Reject a configuration for another product",
        equipment: {
          ...equipmentDraft("bound-radio"),
          configuration: { productId: "different-radio" },
        },
      });
      throw new Error("Expected mismatched procurement product to be rejected");
    } catch (error) {
      expect(mapToolError(error)).toMatchObject({
        code: "validation_failed",
        field_issues: [
          {
            path: "equipment.configuration.productId",
            message: "must match the product catalog pin recordId",
          },
        ],
      });
    }
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("derives equipment and override provenance from the actor type across writes", async () => {
    for (const actorType of ["human", "agent"] as const) {
      const actorId = `${actorType}-actor`;
      const method = actorType === "human" ? "manual" : "agent";
      const repository = new InMemoryProjectRepository(ledger());
      const service = new PlannerMcpService({
        repository,
        scope: scope({ actorId }),
        now: () => NOW,
        actorType,
        provenanceMethod: method,
      });

      await service.createEquipmentDraft({
        expected_revision: 0,
        idempotency_key: `create-equipment-${actorType}`,
        reason: "Create a sourced equipment draft",
        equipment: equipmentDraft(),
      });

      const created = currentState(await repository.load()).equipment[0];
      expect(created?.overrides?.reason).toBe(
        "Project-specific equipment configuration supplied by the recorded actor.",
      );
      expect(created?.overrides?.reason).not.toMatch(/\b(?:MCP|CLI)\b/u);
      expect(created?.provenance).toMatchObject({
        method,
        actorId,
        recordedAt: NOW,
      });
      expect(created?.overrides?.provenance).toMatchObject({
        method,
        actorId,
        recordedAt: NOW,
      });

      await service.updateEquipmentDraft({
        expected_revision: 1,
        idempotency_key: `update-equipment-${actorType}`,
        reason: "Update project-specific specifications",
        equipment_id: "equipment-1",
        patch: { specifications: { gainDbi: 18 } },
      });
      const updated = currentState(await repository.load()).equipment[0];
      expect(updated?.provenance.method).toBe(method);
      expect(updated?.overrides?.provenance.method).toBe(method);
    }
  });

  it("previews and atomically applies and reverts only clean antenna patterns", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.createEquipmentDraft({
      expected_revision: 0,
      idempotency_key: "create-antenna",
      reason: "Create antenna draft",
      equipment: equipmentDraft(),
    });
    const common = {
      equipment_id: "equipment-1",
      format: "csv" as const,
      angle_unit: "degrees" as const,
      value_unit: "dB" as const,
      value_convention: "attenuation" as const,
    };
    const preview = await service.previewAntennaPattern({
      ...common,
      content: "angle,azimuth_db\n0,0\n90,12\n",
    });
    expect(preview).toMatchObject({ accepted: true, mutation: false, revision: 1 });
    expect(preview.source_sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
    await expect(
      service.importAntennaPattern({
        ...common,
        content: "angle,azimuth_db\n0,0\n360,1\n",
        expected_revision: 1,
        idempotency_key: "bad-pattern",
        reason: "Malformed duplicate",
      }),
    ).rejects.toThrow("DUPLICATE_PATTERN_ANGLE");
    expect(currentSnapshot(await repository.load()).revision).toBe(1);

    const applied = await service.importAntennaPattern({
      ...common,
      content: "angle,azimuth_db,elevation_db\n0,0,0\n90,12,20\n",
      expected_revision: 1,
      idempotency_key: "clean-pattern",
      reason: "Import uploaded pattern",
    });
    expect(applied.pattern_preview).toMatchObject({ accepted: true, diagnostics: [] });
    expect(
      currentState(await repository.load()).equipment[0]?.overrides?.fields.antennaPattern,
    ).toHaveLength(2);
    await service.revertTransaction({
      expected_revision: 2,
      idempotency_key: "revert-pattern",
      reason: "Undo pattern",
      transaction_id: applied.transaction.id,
    });
    expect(
      currentState(await repository.load()).equipment[0]?.overrides?.fields.antennaPattern,
    ).toBeUndefined();
  });

  it("applies equipment idempotency and optimistic conflicts", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const request = {
      expected_revision: 0,
      idempotency_key: "equipment-once",
      reason: "Create once",
      equipment: equipmentDraft(),
    };
    await service.createEquipmentDraft(request);
    expect((await service.createEquipmentDraft(request)).idempotent_replay).toBe(true);
    await expect(
      service.createEquipmentDraft({ ...request, equipment: equipmentDraft("equipment-2") }),
    ).rejects.toThrow("idempotency_key was already used");
    await expect(
      service.createEquipmentDraft({
        ...request,
        idempotency_key: "stale-equipment",
        equipment: equipmentDraft("equipment-2"),
      }),
    ).rejects.toThrow("Expected revision 0, but current revision is 1");
  });

  it("invalidates dependent RF evidence when an agent edits catalog equipment", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.createEquipmentDraft({
      expected_revision: 0,
      idempotency_key: "create-used-equipment",
      reason: "Create sourced antenna",
      equipment: equipmentDraft(),
    });
    await service.createSite({
      expected_revision: 1,
      idempotency_key: "create-site-a",
      reason: "Create endpoint A",
      site: siteInput("site-a"),
    });
    await service.createSite({
      expected_revision: 2,
      idempotency_key: "create-site-b",
      reason: "Create endpoint B",
      site: siteInput("site-b"),
    });
    await service.createRfLink({
      expected_revision: 3,
      idempotency_key: "create-equipped-link",
      reason: "Create equipped RF link",
      rf_link: {
        id: "link:equipped",
        scenarioId: "baseline",
        name: "Equipped link",
        kind: "ptp",
        endpointA: { siteId: "site-a", antennaHeightM: 30 },
        endpointB: { siteId: "site-b", antennaHeightM: 30 },
        frequencyMHz: 11_000,
        channelWidthMHz: 40,
        state: "proposed",
      },
    });
    await service.createRfDesign({
      expected_revision: 4,
      idempotency_key: "create-equipped-design",
      reason: "Capture equipped design",
      design: {
        id: "design:equipped",
        scenarioId: "baseline",
        rfLinkId: "link:equipped",
        name: "Equipped design",
        status: "ready",
        endpointA: { radio: {}, antenna: { equipmentId: "equipment-1" } },
        endpointB: { radio: {}, antenna: {} },
        path: { frequencyMHz: 11_000, distanceKm: 10 },
        requestedModels: ["free-space-path-loss"],
        missingInputs: [],
        references: [],
      },
    });
    await service.calculateAndPersistStoredLinkFspl({
      expected_revision: 5,
      idempotency_key: "calculate-equipped-design",
      reason: "Record equipped FSPL evidence",
      calculation_id: "calculation:equipped",
      design_id: "design:equipped",
    });

    const updated = await service.updateEquipmentDraft({
      expected_revision: 6,
      idempotency_key: "revise-used-equipment",
      reason: "Revise equipment identity",
      equipment_id: "equipment-1",
      patch: { model: "User supplied model revision 2" },
    });

    expect(updated.transaction.events).toHaveLength(3);
    expect(currentState(await repository.load())).toMatchObject({
      rfDesigns: [
        {
          id: "design:equipped",
          revision: 2,
          status: "incomplete",
          missingInputs: [{ path: "rfLink.engineeringInputs" }],
        },
      ],
      rfCalculations: [{ id: "calculation:equipped", status: "stale" }],
    });
  });

  it("attributes a write, makes retries idempotent, and reverses it", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const request = {
      expected_revision: 0,
      idempotency_key: "create-north-tower",
      reason: "Add the surveyed tower",
      site: siteInput(),
    };

    const created = await service.createSite(request);
    expect(created.idempotent_replay).toBe(false);
    expect(created.transaction.actorId).toBe("agent-7");
    expect(created.transaction.actorType).toBe("agent");
    expect(created.transaction.reason).toBe("Add the surveyed tower");
    expect(created.committed_revision).toBe(1);
    expect(created.affected_entity_versions).toEqual([
      { entity_type: "site", entity_id: "site-a", version: 1 },
    ]);
    expect(created.warnings).toEqual([IMPLICIT_BASELINE_WRITE_WARNING]);
    expect(currentState(await repository.load()).sites[0]?.provenance.actorId).toBe("agent-7");

    const replay = await service.createSite(request);
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.transaction.id).toBe(created.transaction.id);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);

    const reverted = await service.revertTransaction({
      expected_revision: 1,
      idempotency_key: "undo-create-north-tower",
      reason: "Survey was assigned to the wrong customer",
      transaction_id: created.transaction.id,
    });
    expect(reverted.transaction.revertsTransactionId).toBe(created.transaction.id);
    expect(reverted.transaction.actorId).toBe("agent-7");
    expect(currentState(await repository.load()).sites).toEqual([]);
    expect(currentSnapshot(await repository.load()).revision).toBe(2);
  });

  it("rechecks affected feature groups before reverting a transaction", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const creator = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const created = await creator.createSite({
      expected_revision: 0,
      idempotency_key: "feature-boundary-site",
      reason: "Create topology for the authorization probe",
      site: siteInput(),
    });
    const historyOnly = new PlannerMcpService({
      repository,
      scope: scope({ features: new Set(["history"]) }),
      now: () => NOW,
    });

    await expect(
      historyOnly.revertTransaction({
        expected_revision: 1,
        idempotency_key: "feature-boundary-revert",
        reason: "Must not mutate topology through history authority",
        transaction_id: created.transaction.id,
      }),
    ).rejects.toThrow("Feature group 'topology' is disabled");
    expect(currentState(await repository.load()).sites).toHaveLength(1);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
  });

  it("rejects optimistic concurrency conflicts and idempotency-key reuse", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.createSite({
      expected_revision: 0,
      idempotency_key: "key-1",
      reason: "Create A",
      site: siteInput("site-a"),
    });

    await expect(
      service.createSite({
        expected_revision: 0,
        idempotency_key: "key-2",
        reason: "Stale write",
        site: siteInput("site-b"),
      }),
    ).rejects.toThrow("Expected revision 0, but current revision is 1");

    await expect(
      service.createSite({
        expected_revision: 1,
        idempotency_key: "key-1",
        reason: "Reuse key with another body",
        site: siteInput("site-b"),
      }),
    ).rejects.toThrow("idempotency_key was already used");
  });

  it("collapses concurrent identical writes onto one idempotent transaction", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const first = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const second = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const request = {
      expected_revision: 0,
      idempotency_key: "same-concurrent-request",
      reason: "Create exactly once",
      site: siteInput(),
    };
    const results = await Promise.all([first.createSite(request), second.createSite(request)]);
    expect(new Set(results.map((result) => result.transaction.id)).size).toBe(1);
    expect(results.filter((result) => result.idempotent_replay)).toHaveLength(1);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
  });

  it("audits, retries, and reverses site updates and deletions", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.createSite({
      expected_revision: 0,
      idempotency_key: "create-site",
      reason: "Create site",
      site: siteInput(),
    });
    const updateRequest = {
      expected_revision: 1,
      idempotency_key: "rename-site",
      reason: "Use the field-approved name",
      site_id: "site-a",
      patch: { name: "North Tower Approved", structureHeightM: null },
    };
    const updated = await service.updateSite(updateRequest);
    expect((await service.updateSite(updateRequest)).idempotent_replay).toBe(true);
    expect(currentState(await repository.load()).sites[0]?.name).toBe("North Tower Approved");
    expect(currentState(await repository.load()).sites[0]?.structureHeightM).toBeUndefined();
    await service.revertTransaction({
      expected_revision: 2,
      idempotency_key: "revert-rename",
      reason: "Restore prior name",
      transaction_id: updated.transaction.id,
    });
    expect(currentState(await repository.load()).sites[0]?.name).toBe("North Tower");

    const deleted = await service.deleteSite({
      expected_revision: 3,
      idempotency_key: "delete-site",
      reason: "Remove the out-of-scope location",
      site_id: "site-a",
    });
    expect(currentState(await repository.load()).sites).toEqual([]);
    await service.revertTransaction({
      expected_revision: 4,
      idempotency_key: "revert-delete",
      reason: "Restore deletion",
      transaction_id: deleted.transaction.id,
    });
    expect(currentState(await repository.load()).sites[0]?.id).toBe("site-a");
  });

  it("inspects, previews, atomically applies, retries, and reverses a CSV site import", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const source = {
      encoding: "utf8" as const,
      file_name: "sites.csv",
      content: "id,name,latitude,longitude,address\na,North Tower,41.8781,-87.6298,1 Main St\n",
    };
    const mapping = {
      kind: "site" as const,
      externalKey: "id",
      name: "name",
      latitude: "latitude",
      longitude: "longitude",
      address: "address",
    };
    await expect(service.inspectImport({ format: "csv", source })).resolves.toMatchObject({
      format: "csv",
      accepted: true,
      detected_schema: { fields: ["id", "name", "latitude", "longitude", "address"] },
    });
    await expect(service.previewImport({ format: "csv", source, mapping })).resolves.toMatchObject({
      base_revision: 0,
      applicable: true,
      statistics: { acceptedRecords: 1, rejectedRecords: 0 },
    });
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
    const request = {
      format: "csv" as const,
      source,
      mapping,
      expected_revision: 0,
      idempotency_key: "apply-sites",
      reason: "Import approved customer export",
    };
    const applied = await service.applyImport(request);
    expect(applied.transaction.events).toHaveLength(1);
    expect(applied.applied_import).toMatchObject({ format: "csv", record_count: 1 });
    expect(applied.reversal).toMatchObject({
      tool: "revert_transaction",
      effects: [{ entity_type: "site", reversal_action: "delete_created" }],
    });
    expect(currentState(await repository.load()).sites[0]?.provenance).toMatchObject({
      method: "import",
      actorId: "agent-7",
      source: expect.stringMatching(/^sha256:/u),
    });
    expect((await service.applyImport(request)).idempotent_replay).toBe(true);
    await expect(
      service.applyImport({ ...request, idempotency_key: "stale-import" }),
    ).rejects.toThrow("Expected revision 0, but current revision is 1");
    await service.revertTransaction({
      expected_revision: 1,
      idempotency_key: "undo-import",
      reason: "Roll back the external import",
      transaction_id: applied.transaction.id,
    });
    expect(currentState(await repository.load()).sites).toEqual([]);
  });

  it("re-stamps imported site provenance when an agent later updates it", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.applyImport({
      format: "csv",
      source: {
        encoding: "utf8",
        file_name: "survey.csv",
        content: "id,name,latitude,longitude\nsurvey-1,Surveyed tower,41.8,-87.6\n",
      },
      mapping: {
        kind: "site",
        externalKey: "id",
        name: "name",
        latitude: "latitude",
        longitude: "longitude",
      },
      expected_revision: 0,
      idempotency_key: "import-origin-site",
      reason: "Import surveyed origin data",
    });
    const imported = currentState(await repository.load()).sites[0];
    if (!imported) throw new Error("Imported site fixture is missing");
    const updated = await service.updateSite({
      expected_revision: 1,
      idempotency_key: "update-imported-site",
      reason: "Apply the approved display name",
      site_id: imported.id,
      patch: { name: "Approved tower name" },
    });

    expect(currentState(await repository.load()).sites[0]?.provenance).toEqual({
      method: "agent",
      actorId: "agent-7",
      recordedAt: NOW,
      source: imported.provenance.source,
      sourceRevision: imported.provenance.sourceRevision,
      confidence: imported.provenance.confidence,
      notes: imported.provenance.notes,
    });
    expect(updated.transaction.actorId).toBe("agent-7");
    expect(updated.transaction.actorType).toBe("agent");
  });

  it("requires explicit relationships for device/IP exports and applies them atomically", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const duplicateSource = {
      encoding: "utf8" as const,
      content: "id,name,lat,lon\na,One,40,-90\na,Two,41,-91\n",
    };
    const siteMapping = {
      kind: "site" as const,
      externalKey: "id",
      name: "name",
      latitude: "lat",
      longitude: "lon",
    };
    const duplicatePreview = await service.previewImport({
      format: "csv",
      source: duplicateSource,
      mapping: siteMapping,
    });
    expect(duplicatePreview).toMatchObject({
      statistics: { duplicateRecords: 1 },
    });
    await expect(
      service.applyImport({
        format: "csv",
        source: duplicateSource,
        mapping: siteMapping,
        expected_revision: 0,
        idempotency_key: "duplicates",
        reason: "Must reject duplicate IDs",
      }),
    ).rejects.toThrow("error diagnostics");

    await service.createSite({
      expected_revision: 0,
      idempotency_key: "seed-import-parent",
      reason: "Create explicit device import parent",
      site: siteInput(),
    });
    const deviceSource = {
      encoding: "utf8" as const,
      content: "id,name,site,vendor,model\nd1,Router,s1,Export Vendor,Export Model\n",
    };
    const deviceMapping = {
      kind: "device" as const,
      externalKey: "id",
      name: "name",
      siteExternalKey: "site",
      vendor: "vendor",
      model: "model",
    };
    const devicePreview = await service.previewImport({
      format: "csv",
      source: deviceSource,
      mapping: deviceMapping,
    });
    expect(devicePreview).toMatchObject({ applicable: false });
    expect(devicePreview.capability_warning).toContain("explicit device application role");
    const normalizedDevice = (
      devicePreview.normalized_records as Array<{ externalKey: string; siteExternalKey: string }>
    )[0];
    if (!normalizedDevice) throw new Error("expected normalized device preview");
    const deviceApplication = {
      kind: "device" as const,
      role: "router" as const,
      parentIds: { [normalizedDevice.siteExternalKey]: "site-a" },
    };
    await expect(
      service.previewImport({
        format: "csv",
        source: deviceSource,
        mapping: deviceMapping,
        application: deviceApplication,
      }),
    ).resolves.toMatchObject({ applicable: true, application_issues: [] });
    const appliedDevice = await service.applyImport({
      format: "csv",
      source: deviceSource,
      mapping: deviceMapping,
      application: deviceApplication,
      expected_revision: 1,
      idempotency_key: "apply-devices",
      reason: "Apply mapped device export",
    });
    expect(appliedDevice.reversal.effects).toEqual([
      expect.objectContaining({ entity_type: "device", reversal_action: "delete_created" }),
    ]);

    const ipSource = {
      encoding: "utf8" as const,
      content: "id,address,device,interface\nip1,10.1.2.3/24,d1,eth0\n",
    };
    const ipMapping = {
      kind: "ip" as const,
      externalKey: "id",
      address: "address",
      deviceExternalKey: "device",
      interfaceName: "interface",
    };
    await expect(
      service.previewImport({ format: "csv", source: ipSource, mapping: ipMapping }),
    ).resolves.toMatchObject({ applicable: false });
    const ipApplication = {
      kind: "ip" as const,
      role: "management" as const,
      createMissingInterfaceAs: "ethernet" as const,
    };
    const appliedIp = await service.applyImport({
      format: "csv",
      source: ipSource,
      mapping: ipMapping,
      application: ipApplication,
      expected_revision: 2,
      idempotency_key: "apply-ip-records",
      reason: "Apply mapped IPAM export",
    });
    expect(appliedIp.reversal.effects.map(({ entity_type }) => entity_type)).toEqual([
      "interface",
      "ipPrefix",
      "ipAddress",
    ]);
    expect(currentState(await repository.load())).toMatchObject({
      devices: [expect.objectContaining({ role: "router", siteId: "site-a" })],
      interfaces: [expect.objectContaining({ name: "eth0", kind: "ethernet" })],
      ipPrefixes: [expect.objectContaining({ cidr: "10.1.2.0/24" })],
      ipAddresses: [expect.objectContaining({ address: "10.1.2.3", role: "management" })],
    });

    const malformed = await service.inspectImport({
      format: "geojson",
      source: { encoding: "base64", content: "/w==" },
    });
    expect(malformed).toMatchObject({ accepted: false });
    expect(currentSnapshot(await repository.load()).revision).toBe(3);
  });

  it("migrates KML point sites through the shared parser without inventing RF links", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const source = {
      encoding: "utf8" as const,
      file_name: "radio-mobile.kml",
      content: `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
        <Placemark><name>Alpha</name><Point><coordinates>-105,40,1800</coordinates></Point></Placemark>
        <Placemark><name>Bravo</name><Point><coordinates>-104,41</coordinates></Point></Placemark>
        <Placemark><name>Path</name><LineString><coordinates>-105,40 -104,41</coordinates></LineString></Placemark>
      </Document></kml>`,
    };
    await expect(service.inspectImport({ format: "kml", source })).resolves.toMatchObject({
      accepted: true,
      detected_schema: { point_count: 2, line_count: 1 },
    });
    const mapping = { kind: "site" as const, name: "KML Placemark/name" };
    await expect(service.previewImport({ format: "kml", source, mapping })).resolves.toMatchObject({
      accepted: true,
      applicable: true,
      statistics: { acceptedRecords: 2 },
      diagnostics: [expect.objectContaining({ code: "KML_LINKS_REQUIRE_RF_MAPPING" })],
    });
    await expect(
      service.previewImport({
        format: "kml",
        source,
        mapping: { kind: "device", name: "name" },
      }),
    ).rejects.toThrow("site and link records only");

    const result = await service.applyImport({
      format: "kml",
      source,
      mapping,
      expected_revision: 0,
      idempotency_key: "migrate-kml",
      reason: "Migrate visible KML point sites",
    });
    expect(result.applied_import).toMatchObject({ format: "kml", record_count: 2 });
    const appliedState = currentState(await repository.load());
    expect(appliedState.sites.map(({ name }) => name).sort()).toEqual(["Alpha", "Bravo"]);
    expect(appliedState.sites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "Alpha",
          tags: ["planned"],
          provenance: expect.objectContaining({
            sourceRevision: expect.stringContaining("kml-2.2-migration@1.4.0"),
          }),
        }),
        expect.objectContaining({ name: "Bravo", tags: ["planned"] }),
      ]),
    );
    expect(appliedState.rfLinks).toEqual([]);
  });

  it("inspects, previews, and applies native LPP sites while retaining links as evidence", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const bytes = await readFile(
      new URL(
        "../../../packages/import-core/test/fixtures/lpp/subscriber-places.lpp",
        import.meta.url,
      ),
    );
    const source = {
      encoding: "base64" as const,
      file_name: "synthetic.lpp",
      content: bytes.toString("base64"),
    };
    await expect(service.inspectImport({ format: "lpp", source })).resolves.toMatchObject({
      accepted: true,
      detected_schema: { place_count: 2, link_count: 7, end_count: 14 },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "SOURCE_CONTENT_NOT_IMPORTED",
          field: "subscriber_places",
        }),
      ]),
    });
    const mapping = { kind: "site" as const, name: "places.attrs.name" };
    await expect(service.previewImport({ format: "lpp", source, mapping })).resolves.toMatchObject({
      accepted: true,
      applicable: true,
      statistics: { acceptedRecords: 2 },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "SOURCE_CONTENT_NOT_IMPORTED",
          field: "subscriber_places",
        }),
        expect.objectContaining({ code: "LPP_LINKS_REQUIRE_RF_MAPPING" }),
      ]),
    });
    const applied = await service.applyImport({
      format: "lpp",
      source,
      mapping,
      expected_revision: 0,
      idempotency_key: "migrate-lpp",
      reason: "Migrate synthetic LINKPlanner sites",
    });
    expect(applied.applied_import).toMatchObject({ format: "lpp", record_count: 2 });
    expect(currentState(await repository.load())).toMatchObject({
      sites: expect.arrayContaining([
        expect.objectContaining({ name: "APX-CLEAR-1KM-A" }),
        expect.objectContaining({ name: "APX-CLEAR-1KM-B" }),
      ]),
      rfLinks: [],
    });
  });

  it("applies opt-in LPP subscriber places as ordinary sites with stable unique_id identity", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const bytes = await readFile(
      new URL(
        "../../../packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp",
        import.meta.url,
      ),
    );
    const source = {
      encoding: "base64" as const,
      file_name: "subscriber-sites.lpp",
      content: bytes.toString("base64"),
    };
    const mapping = { kind: "site" as const, name: "subscriber_places.attrs.name" };
    await expect(service.inspectImport({ format: "lpp", source })).resolves.toMatchObject({
      accepted: true,
      detected_schema: { place_count: 2, subscriber_place_count: 2 },
    });
    await expect(service.previewImport({ format: "lpp", source, mapping })).resolves.toMatchObject({
      accepted: true,
      applicable: true,
      mapping,
      statistics: { acceptedRecords: 2 },
      normalized_records: [
        expect.objectContaining({
          sourceExternalKey: "34700000000000000000000000000001",
          name: "SUBSCRIBER-ALPHA",
        }),
        expect.objectContaining({
          sourceExternalKey: "34700000000000000000000000000002",
          name: "SUBSCRIBER-BRAVO",
        }),
      ],
    });
    const applied = await service.applyImport({
      format: "lpp",
      source,
      mapping,
      expected_revision: 0,
      idempotency_key: "migrate-lpp-subscriber-sites",
      reason: "Migrate LINKPlanner subscriber places as sites",
    });
    expect(applied.applied_import).toMatchObject({ format: "lpp", record_count: 2 });
    expect(currentState(await repository.load()).sites).toEqual([
      expect.objectContaining({
        id: "lpp:place:34700000000000000000000000000001",
        name: "SUBSCRIBER-ALPHA",
        location: { latitude: 40.123, longitude: -105.456 },
        notes: expect.stringContaining('"maximumHeight":"12.5"'),
        provenance: expect.objectContaining({
          method: "import",
          source: expect.stringMatching(/^sha256:/u),
          sourceRevision: expect.stringContaining("lpp-site-migration@1.1.0"),
        }),
      }),
      expect.objectContaining({
        id: "lpp:place:34700000000000000000000000000002",
        name: "SUBSCRIBER-BRAVO",
        location: { latitude: 40.124, longitude: -105.457 },
      }),
    ]);
    await expect(
      service.applyImport({
        format: "lpp",
        source,
        mapping,
        expected_revision: 1,
        idempotency_key: "migrate-lpp-subscriber-sites-again",
        reason: "Verify LINKPlanner unique_id collision behavior",
      }),
    ).rejects.toThrow("Create-only import collides");
  });

  it("previews link resolution before applying LPP links, then blocks RF results on the unresolved inputs", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const bytes = await readFile(
      new URL(
        "../../../packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp",
        import.meta.url,
      ),
    );
    const source = {
      encoding: "base64" as const,
      file_name: "synthetic.lpp",
      content: bytes.toString("base64"),
    };
    await service.applyImport({
      format: "lpp",
      source,
      mapping: { kind: "site", name: "places.attrs.name" },
      expected_revision: 0,
      idempotency_key: "migrate-lpp-sites",
      reason: "Migrate synthetic LINKPlanner sites",
    });
    const mapping = { kind: "link" as const, name: "links.attrs.name" };
    const application = { kind: "link" as const, linkKind: "ptp" as const };
    // The caller sees what will and will not resolve before committing anything.
    const preview = (await service.previewImport({
      format: "lpp",
      source,
      mapping,
      application,
    })) as {
      applicable: boolean;
      link_resolution: Array<{
        resolvedInputs: string[];
        unresolvedInputs: Array<{ path: string; sourceValue?: string }>;
        issues: string[];
      }>;
    };
    expect(preview.applicable).toBe(true);
    expect(preview.link_resolution).toHaveLength(7);
    const first = preview.link_resolution[0];
    expect(first?.issues).toEqual([]);
    expect(first?.resolvedInputs).toContain("endpointA.antennaHeightM");
    expect(first?.unresolvedInputs.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["frequencyMHz", "channelWidthMHz", "endpointA.antennaEquipmentId"]),
    );

    const applied = await service.applyImport({
      format: "lpp",
      source,
      mapping,
      application,
      expected_revision: 1,
      idempotency_key: "migrate-lpp-links",
      reason: "Migrate synthetic LINKPlanner links",
    });
    expect(applied.applied_import).toMatchObject({ format: "lpp", record_count: 7 });
    const state = currentState(await repository.load());
    expect(state.rfLinks).toHaveLength(7);
    const link = state.rfLinks[0];
    expect(link?.frequencyMHz).toBeUndefined();
    expect(link?.endpointA.antennaHeightM).toBe(15);
    expect(link?.unresolvedInputs?.map(({ path }) => path)).toContain("frequencyMHz");

    // Asking for an RF result over that link must surface the gap rather than assume a value.
    const stored = (await service.calculateStoredRfLink({ rf_link_id: link?.id ?? "" })) as {
      free_space_path_loss: unknown;
      missing_inputs: string[];
      limitation: string;
    };
    expect(stored.free_space_path_loss).toBeNull();
    expect(stored.missing_inputs).toContain("rf_link.frequencyMHz");
    expect(stored.limitation).toMatch(/No path loss was calculated/u);
  });

  it("rechecks read-only, feature, project, and scenario authorization in handlers", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const readOnly = new PlannerMcpService({
      repository,
      scope: scope({ readOnly: true }),
      now: () => NOW,
    });
    await expect(
      readOnly.createSite({
        expected_revision: 0,
        idempotency_key: "blocked-write",
        reason: "Must not apply",
        site: siteInput(),
      }),
    ).rejects.toThrow("read-only");

    const noTopology = new PlannerMcpService({
      repository,
      scope: scope({ features: new Set(["projects"]) }),
    });
    await expect(noTopology.listSites({})).rejects.toThrow("Feature group 'topology' is disabled");

    const wrongProject = new PlannerMcpService({
      repository,
      scope: scope({ projectRef: "another-project" }),
    });
    await expect(wrongProject.getProject()).rejects.toThrow("scoped to project 'another-project'");

    const scenarioOnly = new PlannerMcpService({
      repository,
      scope: scope({ scenarioRef: "design-b" }),
    });
    await expect(scenarioOnly.listSites({ scenario_ref: "baseline" })).rejects.toThrow(
      "scoped to scenario 'design-b'",
    );
  });

  it("calculates an auditable free-space link from scoped project sites", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.createSite({
      expected_revision: 0,
      idempotency_key: "a",
      reason: "Create endpoint A",
      site: siteInput("site-a"),
    });
    await service.createSite({
      expected_revision: 1,
      idempotency_key: "b",
      reason: "Create endpoint B",
      site: siteInput("site-b"),
    });

    const result = await service.calculateLink({
      from_site_id: "site-a",
      to_site_id: "site-b",
      frequency_mhz: 11_000,
      transmit_power_dbm: 20,
      transmitter_antenna_gain_dbi: 34,
      receiver_antenna_gain_dbi: 34,
      receiver_sensitivity_dbm: -75,
    });
    expect(result.revision).toBe(2);
    expect(result.geodesic).toMatchObject({ calculation: { id: "spherical-haversine" } });
    expect(result.free_space_path_loss).toMatchObject({
      calculation: { id: "free-space-path-loss" },
    });
    expect(result.link_budget).toMatchObject({ calculation: { id: "scalar-link-budget" } });
  });
});

describe("MCP protocol contract", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((close) => close()));
  });

  async function clientFor(repository: ProjectRepository, connectionScope: ConnectionScope) {
    const server = createPlannerMcpServer({ repository, scope: connectionScope, now: () => NOW });
    const client = new Client({ name: "contract-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it("omits disabled feature groups and every mutating tool in read-only mode", async () => {
    const client = await clientFor(
      new InMemoryProjectRepository(ledger()),
      scope({ readOnly: true, features: new Set(["projects", "topology"]) }),
    );
    const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
    expect(tools).toEqual([
      "compare_scenarios",
      "export_project_package",
      "get_device",
      "get_interface",
      "get_ip_address",
      "get_ip_prefix",
      "get_project",
      "get_scenario",
      "get_site",
      "list_devices",
      "list_interfaces",
      "list_ip_addresses",
      "list_ip_prefixes",
      "list_scenarios",
      "list_sites",
      "preview_scenario_merge",
      "validate_project",
    ]);
  });

  it("omits catalog entirely when disabled and omits catalog writes in read-only mode", async () => {
    // Feature-scoped connections must not discover shipped-catalog data they were not granted.
    const disabled = await clientFor(
      new InMemoryProjectRepository(ledger()),
      scope({ features: new Set(["projects"]) }),
    );
    expect((await disabled.listTools()).tools.some(({ name }) => name.includes("equipment"))).toBe(
      false,
    );
    expect((await disabled.listTools()).tools.map(({ name }) => name)).not.toContain(
      "select_radios",
    );
    const readOnly = await clientFor(
      new InMemoryProjectRepository(ledger()),
      scope({ readOnly: true, features: new Set(["catalog"]) }),
    );
    expect((await readOnly.listTools()).tools.map(({ name }) => name).sort()).toEqual([
      "get_equipment",
      "list_equipment",
      "list_manufacturer_placeholders",
      "preview_antenna_pattern",
      "select_radios",
      "validate_equipment_record",
    ]);
  });

  it("returns compact shipped-catalog radio selections without full performance tables", async () => {
    // The selector exists to reduce agent tokens, so one best row must replace vendor tables.
    const client = await clientFor(
      new InMemoryProjectRepository(ledger()),
      scope({ readOnly: true, features: new Set(["catalog"]) }),
    );
    const response = await client.callTool({
      name: "select_radios",
      arguments: {
        region_code: "US",
        center_frequency_hz: 5_800_000_000,
        channel_width_hz: 20_000_000,
      },
    });
    expect(response.isError).not.toBe(true);
    const result = response.structuredContent as {
      candidates: Array<{ bestRow?: unknown }>;
      excluded: Array<{ reasons: string[] }>;
    };
    expect(result.candidates).toMatchObject([
      { model: "Demo 5", warnings: expect.arrayContaining([expect.stringContaining("Synthetic")]) },
    ]);
    expect(result.candidates.every((candidate) => !("performanceTable" in candidate))).toBe(true);
    expect(JSON.stringify(result)).not.toContain("performanceTable");
    expect(result.excluded.every(({ reasons }) => reasons.length > 0)).toBe(true);
  });

  it("publishes strict JSON schemas and rejects invalid tool input before the handler", async () => {
    const { repository } = await durableRfService();
    const client = await clientFor(repository, scope());
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "inspect_import",
        "preview_import",
        "apply_import",
        "calculate_multipath_outage",
        "calculate_average_terrain_diffraction",
        "calculate_terrestrial_clutter",
      ]),
    );
    const multipath = listed.tools.find((tool) => tool.name === "calculate_multipath_outage");
    expect(multipath?.inputSchema).toMatchObject({
      type: "object",
      required: [
        "expected_revision",
        "idempotency_key",
        "reason",
        "calculation_id",
        "design_id",
        "frequency_ghz",
        "path_length_km",
        "fade_depth_db",
        "transmitter_antenna_altitude_m_amsl",
        "receiver_antenna_altitude_m_amsl",
        "mean_terrain_elevation_m_amsl",
      ],
    });
    expect(multipath?.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
    const missingMultipath = await client.callTool({
      name: "calculate_multipath_outage",
      arguments: {
        expected_revision: 1,
        idempotency_key: "protocol-multipath",
        reason: "Persist protocol multipath evidence",
        calculation_id: "calculation-protocol-multipath",
        design_id: "design-ab",
        frequency_ghz: 11,
        path_length_km: 40,
        fade_depth_db: 30,
        transmitter_antenna_altitude_m_amsl: 300,
        receiver_antenna_altitude_m_amsl: 500,
        mean_terrain_elevation_m_amsl: 200,
      },
    });
    expect(missingMultipath.isError).not.toBe(true);
    expect(missingMultipath.structuredContent).toMatchObject({
      calculation: {
        status: "blocked",
        missingInputs: [
          { path: "inputs.geoclimaticFactorWorstMonthPercent" },
          { path: "inputs.refractivityIncreaseDnd75NUnits" },
          { path: "inputs.pathClearanceCondition" },
          { path: "inputs.meanTerrainExcludesTrees" },
        ],
      },
    });
    const create = listed.tools.find((tool) => tool.name === "create_site");
    expect(create?.inputSchema).toMatchObject({
      type: "object",
      required: ["expected_revision", "idempotency_key", "reason", "site"],
    });
    for (const name of [
      "get_project",
      "list_scenarios",
      "list_equipment",
      "list_manufacturer_placeholders",
    ]) {
      expect(listed.tools.find((tool) => tool.name === name)?.inputSchema).toMatchObject({
        type: "object",
        properties: {},
        additionalProperties: false,
      });
      const unknown = await client.callTool({ name, arguments: { unexpected: true } });
      expect(unknown.isError).toBe(true);
      expect(JSON.stringify(unknown.content)).toContain("unexpected");
    }

    const result = await client.callTool({
      name: "create_site",
      arguments: {
        expected_revision: 0,
        idempotency_key: "invalid",
        reason: "Missing required site fields",
        site: { id: "bad" },
      },
    });
    expect(result.isError).toBe(true);
    expect(currentSnapshot(await repository.load()).revision).toBe(2);

    const unsupported = await client.callTool({
      name: "list_sites",
      arguments: { scenarioRef: "baseline" },
    });
    expect(unsupported.isError).toBe(true);
    expect(JSON.stringify(unsupported.content)).toContain("scenarioRef");

    const malformedImport = await client.callTool({
      name: "inspect_import",
      arguments: {
        format: "csv",
        source: { encoding: "base64", content: "%%%=", file_name: "hostile.csv" },
      },
    });
    expect(malformedImport.isError).toBe(true);
    expect(currentSnapshot(await repository.load()).revision).toBe(2);

    const invalidClutter = await client.callTool({
      name: "calculate_terrestrial_clutter",
      arguments: {
        expected_revision: 2,
        idempotency_key: "invalid-clutter",
        reason: "Reject invalid clutter input",
        calculation_id: "calculation-invalid-clutter",
        design_id: "design-ab",
        frequency_ghz: 100,
        path_length_km: 5,
        percentage_locations: 100,
        cluttered_terminal_count: 3,
      },
    });
    expect(invalidClutter.isError).toBe(true);
  }, 15_000);
});

describe("file repository", () => {
  it("retries transient project-read ENOENT only on Windows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-win32-load-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      let windowsAttempts = 0;
      const windowsRepository = new FileProjectRepository(path, {
        platform: "win32",
        retryDelayMs: 1,
        readProjectMetadata: async (projectPath) => {
          windowsAttempts += 1;
          if (windowsAttempts < 3) {
            throw Object.assign(new Error("transient project absence"), { code: "ENOENT" });
          }
          return lstat(projectPath);
        },
      });
      await expect(windowsRepository.load()).resolves.toEqual(ledger());
      expect(windowsAttempts).toBe(3);

      let linuxAttempts = 0;
      const linuxRepository = new FileProjectRepository(path, {
        platform: "linux",
        retryDelayMs: 1,
        readProjectMetadata: async (projectPath) => {
          linuxAttempts += 1;
          if (linuxAttempts === 1) {
            throw Object.assign(new Error("project absent"), { code: "ENOENT" });
          }
          return lstat(projectPath);
        },
      });
      await expect(linuxRepository.load()).rejects.toMatchObject({ code: "ENOENT" });
      expect(linuxAttempts).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("cancels a lock-waiting MCP write without committing after the lock is released", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-cancel-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    const server = createPlannerMcpServer({
      repository: new FileProjectRepository(path, { lockTimeoutMs: 1_000, retryDelayMs: 10 }),
      scope: scope(),
      now: () => NOW,
    });
    const client = new Client({ name: "cancellation-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(lockPath, "another writer owns this lock", { mode: 0o600 });
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const cancellation = new AbortController();
      const pending = client.callTool(
        {
          name: "create_site",
          arguments: {
            expected_revision: 0,
            idempotency_key: "cancelled-file-write",
            reason: "Prove cancellation cannot commit later",
            site: siteInput(),
          },
        },
        undefined,
        { signal: cancellation.signal },
      );
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 30));
      cancellation.abort();
      await expect(pending).rejects.toThrow(/AbortError|cancel/iu);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 30));

      await rm(lockPath);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));

      const persisted = await new FileProjectRepository(path).load();
      expect(currentSnapshot(persisted).revision).toBe(0);
      expect(currentState(persisted).sites).toEqual([]);
    } finally {
      await client.close();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("atomically persists only the configured portable project file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      const repository = new FileProjectRepository(path);
      const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
      await service.createSite({
        expected_revision: 0,
        idempotency_key: "file-write",
        reason: "Persist surveyed site",
        site: siteInput(),
      });
      expect(currentSnapshot(await repository.load()).revision).toBe(1);
      expect((await readFile(path, "utf8")).toString()).toContain("North Tower");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("classifies a post-replacement durability failure and resolves it by idempotent retry", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-commit-unknown-"));
    const path = join(directory, "customer.rfstudio.json");
    const repository = new FileProjectRepository(path, {
      async syncDirectory() {
        throw new Error("injected directory sync failure");
      },
    });
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "commit-unknown-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const request = {
        name: "create_site",
        arguments: {
          expected_revision: 0,
          idempotency_key: "commit-outcome-unknown",
          reason: "Classify and resolve a post-replacement durability failure",
          site: siteInput(),
        },
      };

      const uncertain = await client.callTool(request);
      expect(uncertain.isError).toBe(true);
      expect(uncertain.structuredContent).toMatchObject({
        code: "commit_outcome_unknown",
        retryable: true,
      });
      expect(currentSnapshot(await repository.load()).revision).toBe(1);

      const replay = await client.callTool(request);
      expect(replay.isError).not.toBe(true);
      expect(replay.structuredContent).toMatchObject({
        current_revision: 1,
        idempotent_replay: true,
      });
      expect(currentSnapshot(await repository.load()).revision).toBe(1);
    } finally {
      await client.close();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the commit-outcome classification when releasing the lock also fails", async () => {
    // A `finally` that throws replaces the error the operation raised. If lock cleanup is allowed
    // to do that, an already-committed write is reported as a plain lock failure and the caller
    // loses the one code that tells it to resolve the outcome by idempotent retry.
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-release-mask-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      const repository = new FileProjectRepository(path, {
        async syncDirectory() {
          // Runs after the rename, while the lock is still held. Swapping the lock for a symlink
          // makes the O_NOFOLLOW read in the release path fail too.
          await rm(lockPath, { force: true });
          await symlink(path, lockPath);
          throw new Error("injected directory sync failure");
        },
      });
      const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });

      await expect(
        service.createSite({
          expected_revision: 0,
          idempotency_key: "release-failure-must-not-mask",
          reason: "Classify a durability failure whose lock release also fails",
          site: siteInput(),
        }),
      ).rejects.toMatchObject({ code: "commit_outcome_unknown" });
      // The classification has to be true: the replacement really did commit.
      expect(currentSnapshot(await repository.load()).revision).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects malformed UTF-8 even when replacement decoding would leave valid JSON", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-utf8-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      const bytes = Buffer.from(exportProjectJson(ledger(), true), "utf8");
      const marker = Buffer.from("Test Network", "utf8");
      const markerIndex = bytes.indexOf(marker);
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      bytes[markerIndex] = 0xff;
      await writeFile(path, bytes, { mode: 0o600 });

      await expect(new FileProjectRepository(path).load()).rejects.toThrow("valid UTF-8");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a project file that grows past the byte limit after its size was checked", async () => {
    // A project file is stat'ed and then read. Between those two syscalls anything may append to
    // it, so a size check alone cannot bound the allocation: an attacker or a runaway writer
    // could force the server to materialise far more than the limit before import ever refuses.
    // The read must be what enforces the bound.
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-growth-"));
    const path = join(directory, "customer.rfstudio.json");
    const limit = 8_192;
    try {
      const serialized = exportProjectJson(ledger(), true);
      expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(limit);
      await writeFile(path, serialized, { mode: 0o600 });

      let requestedBytes = 0;
      const repository = new FileProjectRepository(path, {
        maxProjectBytes: limit,
        openProject: (async (target: string, flags: number) => {
          const handle = await open(target, flags);
          return {
            stat: async () => {
              const observed = await handle.stat();
              expect(observed.size).toBeLessThan(limit);
              await appendFile(path, "x".repeat(limit * 4));
              return observed;
            },
            read: (buffer: Buffer, offset: number, length: number, position: number | null) => {
              requestedBytes += length;
              return handle.read(buffer, offset, length, position);
            },
            close: () => handle.close(),
          };
        }) as unknown as NonNullable<FileRepositoryOptions["openProject"]>,
      });

      await expect(repository.load()).rejects.toMatchObject({
        code: "validation_failed",
        message: `Project file exceeds the ${limit} byte limit`,
      });
      expect(requestedBytes).toBeLessThanOrEqual(limit + 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses a read bound that could not protect the process", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-bound-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      expect(() => new FileProjectRepository(path, { maxProjectBytes: 0 })).toThrow(
        /maxProjectBytes must be between/,
      );
      expect(() => new FileProjectRepository(path, { maxProjectBytes: 64 * 1024 * 1024 })).toThrow(
        /maxProjectBytes must be between/,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("requires the exact loaded digest for direct file-repository writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-unversioned-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      const base = ledger();
      const original = exportProjectJson(base, true);
      await writeFile(path, original, { mode: 0o600 });
      const repository = new FileProjectRepository(path);
      const next = commitTransaction(
        base,
        [
          {
            type: "put-entity",
            entityType: "site",
            entity: {
              ...siteInput(),
              scenarioId: "baseline",
              provenance: { method: "agent", actorId: "agent-7", recordedAt: NOW },
            },
          },
        ],
        {
          transactionId: "unversioned-write",
          actorId: "agent-7",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 0,
        },
      );

      await expect(repository.save(next, 0)).rejects.toThrow(
        "exact SHA-256 returned by loadForUpdate",
      );
      expect(await readFile(path, "utf8")).toBe(original);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("serializes same-base writers so exactly one revision wins", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-race-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      const base = ledger();
      await writeFile(path, exportProjectJson(base, true), { mode: 0o600 });
      const first = new FileProjectRepository(path);
      const second = new FileProjectRepository(path);
      const firstLoad = await first.loadForUpdate();
      const secondLoad = await second.loadForUpdate();
      const nextA = commitTransaction(
        base,
        [
          {
            type: "put-entity",
            entityType: "site",
            entity: {
              ...siteInput("site-a"),
              scenarioId: "baseline",
              provenance: { method: "agent", actorId: "a", recordedAt: NOW },
            },
          },
        ],
        {
          transactionId: "race-a",
          actorId: "a",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 0,
        },
      );
      const nextB = commitTransaction(
        base,
        [
          {
            type: "put-entity",
            entityType: "site",
            entity: {
              ...siteInput("site-b"),
              scenarioId: "baseline",
              provenance: { method: "agent", actorId: "b", recordedAt: NOW },
            },
          },
        ],
        {
          transactionId: "race-b",
          actorId: "b",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 0,
        },
      );
      const outcomes = await Promise.allSettled([
        first.save(nextA, 0, firstLoad.contentSha256),
        second.save(nextB, 0, secondLoad.contentSha256),
      ]);
      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
      expect(currentSnapshot(await first.load()).revision).toBe(1);
      expect(currentState(await first.load()).sites).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("converges two acquirers racing to reclaim one expired lock", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-reclaim-race-"));
    const path = join(directory, "customer.rfstudio.json");
    const failures: unknown[] = [];
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(
        `${path}.lock`,
        JSON.stringify({ token: "dead", pid: 1, createdAt: NOW, expiresAt: 0 }),
        { mode: 0o600 },
      );
      // The loser must outwait the winner's full commit (project write + lock release),
      // which exceeds 500ms on loaded CI runners (#292 flake class). Convergence, not
      // timeout speed, is what this test pins.
      const options = { staleLockMs: 120_000, lockTimeoutMs: 30_000, retryDelayMs: 1 };
      const first = new PlannerMcpService({
        repository: new FileProjectRepository(path, options),
        scope: scope(),
        now: () => NOW,
      });
      const second = new PlannerMcpService({
        repository: new FileProjectRepository(path, options),
        scope: scope(),
        now: () => NOW,
      });
      const request = {
        expected_revision: 0,
        idempotency_key: "reclaim-race",
        reason: "Converge concurrent reclaimers",
        site: siteInput(),
      };
      // Settle both writers before cleanup even when one rejects, so a live sibling
      // cannot recreate files during rm and hide the original failure (#486).
      const outcomes = await Promise.allSettled([
        first.createSite(request),
        second.createSite(request),
      ]);
      const results = outcomes.map((outcome) => {
        if (outcome.status === "rejected") throw outcome.reason;
        return outcome.value;
      });
      expect(results.filter(({ idempotent_replay }) => idempotent_replay)).toHaveLength(1);
      expect(results.filter(({ idempotent_replay }) => !idempotent_replay)).toHaveLength(1);
      expect(currentSnapshot(await new FileProjectRepository(path).load()).revision).toBe(1);
    } catch (error) {
      failures.push(error);
    }
    try {
      // Windows can briefly retain a just-closed directory entry after both writers finish.
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: process.platform === "win32" ? 5 : 0,
        retryDelay: 100,
      });
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Lock convergence and temporary-directory cleanup failed");
  });

  it.runIf(process.platform !== "win32")(
    "rejects symlink and special-file project targets",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-path-"));
      const target = join(directory, "target.json");
      const linked = join(directory, "linked.json");
      const special = join(directory, "directory.json");
      try {
        await writeFile(target, exportProjectJson(ledger(), true), { mode: 0o600 });
        await symlink(target, linked);
        await mkdir(special);
        await expect(new FileProjectRepository(linked).load()).rejects.toThrow("non-symlink");
        await expect(new FileProjectRepository(special).load()).rejects.toThrow("regular file");
        await symlink(target, `${target}.lock`);
        const service = new PlannerMcpService({
          repository: new FileProjectRepository(target, { lockTimeoutMs: 10, retryDelayMs: 1 }),
          scope: scope(),
          now: () => NOW,
        });
        await expect(
          service.createSite({
            expected_revision: 0,
            idempotency_key: "blocked-by-hostile-lock",
            reason: "Must fail closed",
            site: siteInput(),
          }),
        ).rejects.toThrow("lock path");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("leaves a fresh valid lock untouched and reports its holder", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-stale-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    try {
      const originalProject = exportProjectJson(ledger(), true);
      const lockContents = JSON.stringify({
        token: "another-writer",
        pid: 1,
        createdAt: NOW,
        expiresAt: Date.now() + 60_000,
      });
      await writeFile(path, originalProject, { mode: 0o600 });
      await writeFile(lockPath, lockContents, { mode: 0o600 });
      const repository = new FileProjectRepository(path, {
        staleLockMs: 5,
        lockTimeoutMs: 10,
        retryDelayMs: 1,
      });
      const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
      await expect(
        service.createSite({
          expected_revision: 0,
          idempotency_key: "blocked-by-active-lock",
          reason: "Do not break another writer's lock",
          site: siteInput(),
        }),
      ).rejects.toThrow(`project lock ${lockPath}; held by pid 1 since ${NOW}`);
      expect(await readFile(path, "utf8")).toBe(originalProject);
      expect(await readFile(lockPath, "utf8")).toBe(lockContents);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "expired JSON",
      JSON.stringify({ token: "dead", pid: 1, createdAt: NOW, expiresAt: 0 }),
      false,
    ],
    ["old zero-byte", "", true],
  ] as const)("reclaims an %s lock", async (_, contents, ageLock) => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-reclaim-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(lockPath, contents, { mode: 0o600 });
      if (ageLock) {
        const old = new Date(Date.now() - 60_000);
        await utimes(lockPath, old, old);
      }
      const service = new PlannerMcpService({
        repository: new FileProjectRepository(path, {
          staleLockMs: 5,
          // Success path: reclaim's marker create/verify/release sequence is
          // several fs operations, and under a loaded parallel monorepo check
          // a 50ms wall-clock budget produced spurious timeouts (#80's class).
          // Success returns early, so a generous ceiling adds no runtime.
          lockTimeoutMs: 2_000,
          retryDelayMs: 1,
        }),
        scope: scope(),
        now: () => NOW,
      });
      await expect(
        service.createSite({
          expected_revision: 0,
          idempotency_key: `reclaim-${ageLock}`,
          reason: "Reclaim crashed writer lock",
          site: siteInput(),
        }),
      ).resolves.toMatchObject({ committed_revision: 1 });
      await expect(lstat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not reclaim a fresh zero-byte lock", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-fresh-empty-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(lockPath, "", { mode: 0o600 });
      const service = new PlannerMcpService({
        repository: new FileProjectRepository(path, {
          staleLockMs: 60_000,
          lockTimeoutMs: 5,
          retryDelayMs: 1,
        }),
        scope: scope(),
        now: () => NOW,
      });
      await expect(
        service.createSite({
          expected_revision: 0,
          idempotency_key: "fresh-empty",
          reason: "Respect a fresh crash artifact",
          site: siteInput(),
        }),
      ).rejects.toThrow(lockPath);
      expect(await readFile(lockPath, "utf8")).toBe("");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not remove another reclaimer's fresh active claim marker", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-active-reclaim-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    const reclaimPath = `${lockPath}.reclaim`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(
        lockPath,
        JSON.stringify({ token: "dead", pid: 1, createdAt: NOW, expiresAt: 0 }),
        { mode: 0o600 },
      );
      const marker = JSON.stringify({
        reclaimerToken: "active",
        staleLockToken: "dead",
        claimedAt: new Date().toISOString(),
      });
      await writeFile(reclaimPath, marker, { mode: 0o600 });
      const repository = new FileProjectRepository(path, {
        lockTimeoutMs: 20,
        retryDelayMs: 2,
      });
      const loaded = await repository.loadForUpdate();
      const started = Date.now();
      await expect(repository.save(loaded.ledger, 0, loaded.contentSha256)).rejects.toBeInstanceOf(
        HistoryConflictError,
      );
      expect(Date.now() - started).toBeGreaterThanOrEqual(15);
      expect(await readFile(reclaimPath, "utf8")).toBe(marker);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("aborts reclaim when the expired lock token changes after claiming", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-reclaim-token-"));
    const path = join(directory, "customer.rfstudio.json");
    const lockPath = `${path}.lock`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(
        lockPath,
        JSON.stringify({ token: "expired", pid: 1, createdAt: NOW, expiresAt: 0 }),
        { mode: 0o600 },
      );
      const replacement = JSON.stringify({
        token: "fresh",
        pid: 2,
        createdAt: NOW,
        expiresAt: Date.now() + 60_000,
      });
      const repository = new FileProjectRepository(path, {
        lockTimeoutMs: 20,
        retryDelayMs: 1,
        reclaimClaimed: () => writeFile(lockPath, replacement, { mode: 0o600 }),
      });
      const loaded = await repository.loadForUpdate();
      await expect(repository.save(loaded.ledger, 0, loaded.contentSha256)).rejects.toBeInstanceOf(
        HistoryConflictError,
      );
      expect(await readFile(lockPath, "utf8")).toBe(replacement);
      await expect(lstat(`${lockPath}.reclaim`)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("proceeds when an expired orphan claim marker remains after its lock was removed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-orphan-reclaim-"));
    const path = join(directory, "customer.rfstudio.json");
    const reclaimPath = `${path}.lock.reclaim`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(reclaimPath, JSON.stringify({ reclaimerToken: "crashed" }), {
        mode: 0o600,
      });
      const old = new Date(Date.now() - RECLAIM_CLAIM_MS - 1_000);
      await utimes(reclaimPath, old, old);
      const repository = new FileProjectRepository(path);
      const loaded = await repository.loadForUpdate();
      await expect(repository.save(loaded.ledger, 0, loaded.contentSha256)).rejects.toThrow(
        "Saved ledger revision must be 1",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a same-revision external replacement by exact content digest", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-digest-"));
    const path = join(directory, "customer.rfstudio.json");
    try {
      const base = ledger();
      await writeFile(path, exportProjectJson(base, true), { mode: 0o600 });
      const repository = new FileProjectRepository(path);
      const loaded = await repository.loadForUpdate();
      const next = commitTransaction(
        loaded.ledger,
        [
          {
            type: "put-entity",
            entityType: "site",
            entity: {
              ...siteInput(),
              scenarioId: "baseline",
              provenance: { method: "agent", actorId: "agent-7", recordedAt: NOW },
            },
          },
        ],
        {
          transactionId: "digest-cas-write",
          actorId: "agent-7",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 0,
        },
      );
      const replacement = createProjectLedger(
        createEmptyProject({
          projectId: "project-1",
          name: "Externally replaced at the same revision",
          createdAt: NOW,
          actorId: "owner-1",
        }),
      );
      const replacementContents = exportProjectJson(replacement, true);
      await writeFile(path, replacementContents, { mode: 0o600 });

      await expect(repository.save(next, 0, loaded.contentSha256)).rejects.toThrow(
        "content changed after it was loaded",
      );
      expect(await readFile(path, "utf8")).toBe(replacementContents);
      expect(currentSnapshot(await repository.load()).revision).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
