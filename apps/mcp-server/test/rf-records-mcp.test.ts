import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
} from "@ayrical-rf/project-core";
import {
  acquireTerrainProfile,
  createTerrainProfilePackage,
  planTerrainPath,
  serializeTerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import propagationParameters from "../../../packages/rf-core/test/fixtures/propagation-outage.json";
import * as itm from "../src/itm-native.js";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { propagationOutageParametersSchema } from "../src/propagation-outage-schema.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { PlannerMcpService } from "../src/service.js";

const NOW = "2026-07-14T18:00:00.000Z";
const provenance = { method: "manual" as const, actorId: "owner-1", recordedAt: NOW };

function ledger(coincidentEndpoints = false) {
  const state = createEmptyProject({
    projectId: "project:rf",
    name: "RF records",
    createdAt: NOW,
    actorId: "owner-1",
  });
  state.sites.push(
    {
      id: "site:a",
      scenarioId: "baseline",
      name: "A",
      location: { latitude: 40, longitude: -105 },
      structureType: "tower",
      tags: [],
      provenance,
    },
    {
      id: "site:b",
      scenarioId: "baseline",
      name: "B",
      location: coincidentEndpoints
        ? { latitude: 40, longitude: -105 }
        : { latitude: 40.1, longitude: -104.9 },
      structureType: "tower",
      tags: [],
      provenance,
    },
  );
  state.rfLinks.push({
    id: "link:ab",
    scenarioId: "baseline",
    name: "A-B",
    kind: "licensed-microwave",
    endpointA: { siteId: "site:a", antennaHeightM: 30 },
    endpointB: { siteId: "site:b", antennaHeightM: 25 },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
  });
  return createProjectLedger(state);
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "agent:rf",
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "project:rf",
    ...overrides,
  };
}

function readyDesign(distanceKm = 14.2) {
  return {
    id: "design:ab",
    scenarioId: "baseline",
    rfLinkId: "link:ab",
    name: "A-B baseline",
    status: "ready" as const,
    endpointA: { radio: {}, antenna: {} },
    endpointB: { radio: {}, antenna: {} },
    path: { frequencyMHz: 11_000, distanceKm },
    requestedModels: ["free-space-path-loss", "scalar-link-budget"],
    missingInputs: [],
    references: [
      {
        id: "reference:datasheet",
        kind: "catalog" as const,
        source: "Reviewed radio datasheet",
        sourceRevision: "rev-2",
        provenance: { method: "vendor" as const, source: "Manufacturer document" },
      },
    ],
  };
}

function service(repository = new InMemoryProjectRepository(ledger())) {
  return {
    repository,
    service: new PlannerMcpService({ repository, scope: scope(), now: () => NOW }),
  };
}

describe("durable RF design and calculation MCP service", () => {
  it("creates, lists, and gets a revisioned design with server-attributed provenance", async () => {
    const { repository, service: planner } = service();
    const created = await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Record reviewed RF inputs",
      design: readyDesign(),
    });
    expect(created.committed_revision).toBe(1);
    const state = currentState(await repository.load());
    expect(state.rfDesigns[0]).toMatchObject({
      id: "design:ab",
      revision: 1,
      recordVersion: 2,
      provenance: { method: "agent", actorId: "agent:rf", recordedAt: NOW },
      references: [
        {
          id: "reference:datasheet",
          provenance: { method: "vendor", actorId: "agent:rf", recordedAt: NOW },
        },
      ],
    });
    expect(await planner.listRfDesigns({ rf_link_id: "link:ab" })).toMatchObject({
      count: 1,
      designs: [{ id: "design:ab" }],
      revision: 1,
    });
    expect(await planner.getRfDesign({ design_id: "design:ab" })).toMatchObject({
      design: { id: "design:ab", revision: 1 },
    });
  });

  it("retains the full propagation chain and BER evidence, replays exactly, blocks stale design", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "propagation-design",
      reason: "Reviewed design",
      design: readyDesign(40),
    });
    const request = {
      expected_revision: 1,
      idempotency_key: "propagation",
      reason: "Reviewed propagation inputs",
      calculation_id: "propagation-result",
      design_id: "design:ab",
      parameters: propagationOutageParametersSchema.parse(propagationParameters),
      input_provenance: [
        {
          source_id: "engineering-test",
          source_type: "manual" as const,
          name: "Synthetic reviewed inputs",
          version: "1",
          notes: "Climate and measured modem parameters at BER 0.001; static budget reviewed",
        },
      ],
    };
    const result = await planner.calculatePropagationOutage(request);
    expect(result.calculation).toMatchObject({
      status: "complete",
      model: { id: "itu-r-p530-19-single-hop-propagation-outage" },
      outputs: {
        scope: "single-hop-propagation-ber-outage",
        referenceBer: 0.001,
        serviceAvailability: null,
        components: { timeConversion: { value: { parameters: { q1: 2.85, beta: 0.13 } } } },
      },
    });
    expect(result.calculation.inputs.provenance).toEqual([
      {
        sourceId: "engineering-test",
        sourceType: "manual",
        name: "Synthetic reviewed inputs",
        version: "1",
        notes: request.input_provenance[0]?.notes,
      },
    ]);
    expect(await planner.calculatePropagationOutage(request)).toMatchObject({
      idempotent_replay: true,
    });
    await expect(
      planner.calculatePropagationOutage({
        ...request,
        parameters: { ...request.parameters, referenceBer: 0.000001 },
      }),
    ).rejects.toThrow(/idempotency/i);
    const reopened = service(new InMemoryProjectRepository(await repository.load())).service;
    expect(await reopened.getRfCalculation({ calculation_id: "propagation-result" })).toMatchObject(
      { calculation: { outputs: { serviceAvailability: null } } },
    );
    await planner.updateRfLink({
      expected_revision: 2,
      idempotency_key: "propagation-link-edit",
      reason: "Change frequency",
      rf_link_id: "link:ab",
      patch: { frequencyMHz: 18000 },
    });
    const stale = await planner.calculatePropagationOutage({
      ...request,
      expected_revision: 3,
      idempotency_key: "propagation-stale",
      calculation_id: "propagation-stale",
    });
    expect(stale.calculation).toMatchObject({
      status: "blocked",
      missingInputs: [{ path: "design.dependencyFingerprint" }],
    });
  });

  it.each([
    { frequencyGigahertz: 18 },
    { pathLengthKilometers: 30 },
    { rain: { ...propagationParameters.rain, polarizationTiltAngleDegrees: 0 } },
  ])("blocks a propagation request that contradicts declared design inputs %j", async (change) => {
    const { service: planner } = service();
    const design = readyDesign(40);
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "design",
      reason: "Reviewed design",
      design: { ...design, path: { ...design.path, polarization: "vertical" } },
    });
    const result = await planner.calculatePropagationOutage({
      expected_revision: 1,
      idempotency_key: "conflict",
      reason: "Check conflicting parameters",
      calculation_id: "conflict",
      design_id: "design:ab",
      parameters: propagationOutageParametersSchema.parse({ ...propagationParameters, ...change }),
      input_provenance: [
        { source_id: "fixture", source_type: "manual", name: "Reviewed synthetic inputs" },
      ],
    });
    expect(result.calculation.status).toBe("blocked");
    expect(result.calculation.outputs).toBeUndefined();
    expect(result.calculation.warnings.join(" ")).toContain("No propagation model invocation");
  });

  it("durably records absent propagation prerequisites without a numeric result", async () => {
    const { service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "missing-design",
      reason: "Draft design",
      design: readyDesign(40),
    });
    const parameters = propagationOutageParametersSchema.parse(propagationParameters);
    delete parameters.selectiveSignature;
    const result = await planner.calculatePropagationOutage({
      expected_revision: 1,
      idempotency_key: "missing-chain",
      reason: "Record missing modem data",
      calculation_id: "missing-chain",
      design_id: "design:ab",
      parameters,
    });
    expect(result.calculation.status).toBe("blocked");
    expect(result.calculation.outputs).toBeUndefined();
    expect(result.calculation.missingInputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "inputs.selectiveSignature" }),
        expect.objectContaining({ path: "inputs.provenance" }),
      ]),
    );
  });

  it("retains climate evidence on rain calculations and rejects changed evidence as an idempotent replay", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "design",
      reason: "Reviewed link",
      design: readyDesign(),
    });
    const evidence = {
      source_id: "rain-grid",
      source_type: "import" as const,
      name: "User supplied climate grid",
      version: "P.837-8",
      checksum: `sha256:${"a".repeat(64)}`,
      notes: JSON.stringify({ latitude: 40, longitude: -105, interpolation: "bilinear" }),
    };
    const request = {
      expected_revision: 1,
      idempotency_key: "rain",
      reason: "Calculate with source evidence",
      calculation_id: "rain-result",
      design_id: "design:ab",
      frequency_ghz: 11,
      path_length_km: 14.2,
      path_elevation_angle_deg: 0,
      polarization_tilt_angle_deg: 90,
      rain_rate_exceeded_001_mm_h: 42,
      precipitation_phase: "liquid-rain-only" as const,
      input_provenance: [evidence],
    };
    await planner.calculateRainAttenuation(request);
    expect(currentState(await repository.load()).rfCalculations[0]).toMatchObject({
      status: "complete",
      inputs: {
        provenance: [{ sourceId: "rain-grid", checksum: evidence.checksum, notes: evidence.notes }],
      },
    });
    expect(await planner.calculateRainAttenuation(request)).toMatchObject({
      idempotent_replay: true,
    });
    await expect(
      planner.calculateRainAttenuation({
        ...request,
        input_provenance: [{ ...evidence, checksum: `sha256:${"b".repeat(64)}` }],
      }),
    ).rejects.toThrow(/idempotency/i);
  });

  it("persists a blocked scalar budget without inventing omitted values", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    const request = {
      expected_revision: 1,
      idempotency_key: "blocked-budget",
      reason: "Record why the scalar budget cannot run",
      calculation_id: "calculation:blocked",
      design_id: "design:ab",
      transmit_power_dbm: 20,
    };
    const result = await planner.calculateAndPersistScalarLinkBudget(request);
    expect(result.committed_revision).toBe(2);
    expect(await planner.calculateAndPersistScalarLinkBudget(request)).toMatchObject({
      committed_revision: 2,
      current_revision: 2,
      idempotent_replay: true,
    });
    const calculation = currentState(await repository.load()).rfCalculations[0];
    expect(calculation).toMatchObject({
      id: "calculation:blocked",
      status: "blocked",
      model: {
        id: "scalar-link-budget",
        version: "1.0.0",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      inputs: { transmitPowerDbm: 20 },
      inputChecksum: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
      provenance: { method: "derived", actorId: "agent:rf" },
    });
    expect(calculation?.outputs).toBeUndefined();
    expect(calculation?.calculatedAt).toBeUndefined();
    expect(calculation?.missingInputs.map(({ path }) => path)).toContain(
      "inputs.transmitterCableLossDb",
    );
  });

  it("persists complete scalar and stored-link FSPL results with exact model evidence", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.calculateAndPersistScalarLinkBudget({
      expected_revision: 1,
      idempotency_key: "complete-budget",
      reason: "Calculate explicit scalar budget",
      calculation_id: "calculation:budget",
      design_id: "design:ab",
      transmit_power_dbm: 20,
      transmitter_cable_loss_db: 1,
      transmitter_miscellaneous_loss_db: 0,
      transmitter_antenna_gain_dbi: 38,
      path_loss_db: 136,
      receiver_antenna_gain_dbi: 38,
      receiver_cable_loss_db: 1,
      receiver_miscellaneous_loss_db: 0,
      receiver_sensitivity_dbm: -78,
      input_provenance: [
        {
          source_id: "source:reviewed-inputs",
          source_type: "manual",
          name: "Reviewed engineering inputs",
        },
      ],
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 2,
      idempotency_key: "stored-fspl",
      reason: "Calculate stored-link ideal FSPL",
      calculation_id: "calculation:fspl",
      design_id: "design:ab",
    });
    const calculations = currentState(await repository.load()).rfCalculations;
    expect(calculations.find(({ id }) => id === "calculation:budget")).toMatchObject({
      status: "complete",
      outputs: {
        receivedPowerDbm: -42,
        fadeMarginDb: 36,
        meetsReceiverSensitivity: true,
      },
      missingInputs: [],
      calculatedAt: NOW,
    });
    expect(calculations.find(({ id }) => id === "calculation:fspl")).toMatchObject({
      status: "complete",
      model: { id: "free-space-path-loss", version: "1.0.0" },
      inputs: {
        designId: "design:ab",
        designRevision: 1,
        distanceMeters: 14_200,
        frequencyHz: 11_000_000_000,
      },
      outputs: { pathLossDb: expect.any(Number) },
      calculatedAt: NOW,
    });
    expect(
      await planner.listRfCalculations({ design_id: "design:ab", status: "complete" }),
    ).toMatchObject({ count: 2, revision: 3 });
  });

  it("advances a design revision and marks prior calculated output stale atomically", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 1,
      idempotency_key: "stored-fspl",
      reason: "Calculate stored-link ideal FSPL",
      calculation_id: "calculation:fspl",
      design_id: "design:ab",
    });
    const updated = await planner.updateRfDesign({
      expected_revision: 2,
      idempotency_key: "revise-design",
      reason: "Record revised design name",
      design_id: "design:ab",
      patch: { name: "A-B reviewed revision 2" },
    });
    expect(updated.transaction.events).toHaveLength(2);
    const state = currentState(await repository.load());
    expect(state.rfDesigns[0]).toMatchObject({ revision: 2, name: "A-B reviewed revision 2" });
    expect(state.rfCalculations[0]).toMatchObject({
      status: "stale",
      designRevision: 1,
      calculatedAt: NOW,
      stalenessReason: expect.stringContaining("revision 1 to 2"),
    });
    expect(currentSnapshot(await repository.load()).revision).toBe(3);

    await planner.updateRfDesign({
      expected_revision: 3,
      idempotency_key: "revise-design-again",
      reason: "Record a third design revision",
      design_id: "design:ab",
      patch: { name: "A-B reviewed revision 3" },
    });
    const stillStale = currentState(await repository.load()).rfCalculations[0];
    expect(stillStale).toMatchObject({
      status: "stale",
      designRevision: 1,
      stalenessReason: expect.stringContaining("revision 1 to 2"),
    });
    expect(
      stillStale?.warnings.filter((warning) => warning.includes("advanced from")),
    ).toHaveLength(1);
  });

  it("reconciles agent topology edits and link deletion with durable RF records", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 1,
      idempotency_key: "stored-fspl",
      reason: "Calculate stored-link ideal FSPL",
      calculation_id: "calculation:fspl",
      design_id: "design:ab",
    });
    const beforeEdit = currentState(await repository.load());

    const edited = await planner.updateRfLink({
      expected_revision: 2,
      idempotency_key: "change-frequency",
      reason: "Apply coordinated frequency",
      rf_link_id: "link:ab",
      patch: { frequencyMHz: 11_500 },
    });
    expect(edited.transaction.events).toHaveLength(3);
    expect(currentState(await repository.load())).toMatchObject({
      rfDesigns: [
        {
          id: "design:ab",
          revision: 2,
          status: "incomplete",
          missingInputs: [{ path: "rfLink.engineeringInputs" }],
        },
      ],
      rfCalculations: [{ id: "calculation:fspl", status: "stale" }],
    });

    await planner.revertTransaction({
      expected_revision: 3,
      idempotency_key: "undo-frequency",
      reason: "Restore exact RF state",
      transaction_id: edited.transaction.id,
    });
    expect(currentState(await repository.load())).toEqual(beforeEdit);

    const deleted = await planner.deleteRfLink({
      expected_revision: 4,
      idempotency_key: "delete-link-with-records",
      reason: "Remove link and dependent RF records",
      rf_link_id: "link:ab",
    });
    expect(deleted.transaction.events).toHaveLength(3);
    expect(currentState(await repository.load())).toMatchObject({
      rfLinks: [],
      rfDesigns: [],
      rfCalculations: [],
    });

    await planner.revertTransaction({
      expected_revision: 5,
      idempotency_key: "undo-link-delete",
      reason: "Restore deleted RF records",
      transaction_id: deleted.transaction.id,
    });
    expect(currentState(await repository.load())).toEqual(beforeEdit);
  });

  it("persists model validation failures without fabricating an FSPL output", async () => {
    const repository = new InMemoryProjectRepository(ledger(true));
    const planner = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-coincident-design",
      reason: "Create coincident endpoint fixture",
      design: readyDesign(0),
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 1,
      idempotency_key: "failed-fspl",
      reason: "Record model validation failure",
      calculation_id: "calculation:failed-fspl",
      design_id: "design:ab",
    });
    const calculation = currentState(await repository.load()).rfCalculations[0];
    expect(calculation).toMatchObject({
      status: "failed",
      model: { id: "free-space-path-loss", version: "1.0.0" },
      failure: { code: "RF_INPUT_VALIDATION_FAILED" },
      inputChecksum: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
      calculatedAt: NOW,
    });
    expect(calculation?.outputs).toBeUndefined();
  });

  it("rejects coordinate collisions in apply_import instead of overwriting RF dependencies", async () => {
    const { repository, service: planner } = service();
    const firstSource = {
      encoding: "utf8" as const,
      content: "id,name,latitude,longitude\nsite:a,Imported A,40,-105\n",
    };
    await planner.applyImport({
      expected_revision: 0,
      idempotency_key: "create-imported-endpoint",
      reason: "Create imported RF endpoint",
      format: "csv",
      source: firstSource,
      mapping: {
        kind: "site",
        externalKey: "id",
        name: "name",
        latitude: "latitude",
        longitude: "longitude",
      },
    });
    const importedSite = currentState(await repository.load()).sites.find(
      ({ name }) => name === "Imported A",
    );
    if (!importedSite) throw new Error("Imported RF endpoint fixture is missing");
    await planner.updateRfLink({
      expected_revision: 1,
      idempotency_key: "use-imported-endpoint",
      reason: "Use imported site as RF endpoint",
      rf_link_id: "link:ab",
      patch: { endpointA: { siteId: importedSite.id, antennaHeightM: 30 } },
    });
    await planner.createRfDesign({
      expected_revision: 2,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 3,
      idempotency_key: "stored-fspl",
      reason: "Create fresh stored-link result",
      calculation_id: "calculation:fspl",
      design_id: "design:ab",
    });

    await expect(
      planner.applyImport({
        expected_revision: 4,
        idempotency_key: "coordinate-collision",
        reason: "Attempt coordinate reconciliation",
        format: "csv",
        source: {
          encoding: "utf8",
          content: "id,name,latitude,longitude\nsite:a,Imported A revised,41,-104\n",
        },
        mapping: {
          kind: "site",
          externalKey: "id",
          name: "name",
          latitude: "latitude",
          longitude: "longitude",
        },
      }),
    ).rejects.toThrow("Create-only import collides");

    expect(currentSnapshot(await repository.load()).revision).toBe(4);
    expect(await planner.getRfCalculation({ calculation_id: "calculation:fspl" })).toMatchObject({
      calculation: { status: "complete" },
    });
  });

  it("warns when a link edit deletes a blocked calculation", async () => {
    const { service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-warning-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.updateRfLink({
      expected_revision: 1,
      idempotency_key: "invalidate-warning-design",
      reason: "Change captured engineering inputs",
      rf_link_id: "link:ab",
      patch: { frequencyMHz: 11_500 },
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 2,
      idempotency_key: "record-blocked-warning-calculation",
      reason: "Record the blocked recalculation",
      calculation_id: "calculation:blocked",
      design_id: "design:ab",
    });
    const edited = await planner.updateRfLink({
      expected_revision: 3,
      idempotency_key: "delete-blocked-on-edit",
      reason: "Apply the final coordinated frequency",
      rf_link_id: "link:ab",
      patch: { frequencyMHz: 12_000 },
    });
    expect(edited.warnings).toContain(
      "deleted blocked calculation calculation:blocked; revert_transaction restores it",
    );
  });

  it("imports coordinate and frequency changes with automatic staleness and reversible reads", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 1,
      idempotency_key: "stored-fspl",
      reason: "Create fresh stored-link result",
      calculation_id: "calculation:fspl",
      design_id: "design:ab",
    });
    const beforeImport = await repository.load();
    const beforeState = currentState(beforeImport);
    const site = beforeState.sites.find(({ id }) => id === "site:a");
    const link = beforeState.rfLinks.find(({ id }) => id === "link:ab");
    if (!site || !link) throw new Error("RF import fixture is incomplete");
    const imported = commitTransaction(
      beforeImport,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...site, location: { latitude: 40.25, longitude: -104.75 } },
        },
        {
          type: "put-entity",
          entityType: "rfLink",
          entity: { ...link, frequencyMHz: 11_500 },
        },
      ],
      {
        transactionId: "fixture-import-change",
        actorId: "fixture-importer",
        actorType: "agent",
        occurredAt: NOW,
        expectedRevision: 2,
        reason: "Build a valid changed portable package",
      },
    );
    expect(currentState(imported).rfCalculations[0]?.status).toBe("stale");

    const applied = await planner.importProjectPackage({
      expected_revision: 2,
      idempotency_key: "import-changed-package",
      reason: "Reconcile reviewed coordinate and frequency changes",
      content: exportProjectJson(imported, true),
    });
    expect(await planner.getRfCalculation({ calculation_id: "calculation:fspl" })).toMatchObject({
      calculation: {
        status: "stale",
        stalenessReason: expect.stringContaining("revision 1 to 2"),
      },
    });
    expect(
      await planner.listRfCalculations({ design_id: "design:ab", status: "complete" }),
    ).toMatchObject({ count: 0 });

    await planner.revertTransaction(applied.reversal.arguments);
    expect(currentState(await repository.load())).toEqual(currentState(beforeImport));
    expect(await planner.getRfCalculation({ calculation_id: "calculation:fspl" })).toMatchObject({
      calculation: { status: "complete" },
    });
  });

  it("fails closed on reads when stored complete output has a live fingerprint mismatch", async () => {
    const { repository, service: planner } = service();
    await planner.createRfDesign({
      expected_revision: 0,
      idempotency_key: "create-design",
      reason: "Create calculation parent",
      design: readyDesign(),
    });
    await planner.calculateAndPersistStoredLinkFspl({
      expected_revision: 1,
      idempotency_key: "stored-fspl",
      reason: "Create fresh stored-link result",
      calculation_id: "calculation:fspl",
      design_id: "design:ab",
    });
    const inconsistentLedger = await repository.load();
    const site = currentSnapshot(inconsistentLedger).state.sites.find(({ id }) => id === "site:a");
    if (!site) throw new Error("RF staleness fixture site is missing");
    site.location = { latitude: 41, longitude: -104 };
    const inconsistentRepository = {
      description: "inconsistent RF read fixture",
      load: async () => inconsistentLedger,
      save: async () => undefined,
    };
    const reader = new PlannerMcpService({
      repository: inconsistentRepository,
      scope: scope(),
      now: () => NOW,
    });

    expect(await reader.getRfCalculation({ calculation_id: "calculation:fspl" })).toMatchObject({
      calculation: {
        status: "stale",
        stalenessReason: expect.stringContaining("fingerprint"),
      },
    });
    expect(
      await reader.listRfCalculations({ design_id: "design:ab", status: "complete" }),
    ).toMatchObject({ count: 0 });
    expect(
      await reader.listRfCalculations({ design_id: "design:ab", status: "stale" }),
    ).toMatchObject({ count: 1 });
  });

  it("enforces scenario scope on durable RF records", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const planner = new PlannerMcpService({
      repository,
      scope: scope({ scenarioRef: "scenario:other" }),
      now: () => NOW,
    });
    await expect(
      planner.createRfDesign({
        expected_revision: 0,
        idempotency_key: "wrong-scope",
        reason: "Must fail",
        design: readyDesign(),
      }),
    ).rejects.toThrow("scoped to scenario");
    expect(currentState(await repository.load()).rfDesigns).toEqual([]);
  });
});

describe("audited native ITM calculations", () => {
  afterEach(() => vi.restoreAllMocks());
  const parameters = {
    txHeightMeters: 30,
    rxHeightMeters: 25,
    frequencyMhz: 11000,
    radioClimate: "continentalTemperate" as const,
    refractivityNUnits: 301,
    polarization: "vertical" as const,
    relativePermittivity: 15,
    conductivitySPerMeter: 0.005,
    variability: {
      mode: "accidental" as const,
      excludeLocationVariability: false,
      excludeSituationVariability: false,
      timePercent: 50,
      locationPercent: 50,
      situationPercent: 50,
    },
  };
  async function setup() {
    const result = service();
    await result.service.createRfDesign({
      expected_revision: 0,
      idempotency_key: "design-itm",
      reason: "Record design",
      design: readyDesign(),
    });
    return result;
  }
  async function terrainContent(linkId = "link:ab", missing = false) {
    const profile = await acquireTerrainProfile(
      {
        id: "profile:itm",
        linkId,
        plan: planTerrainPath({
          start: { latitude: 40, longitude: -105 },
          end: { latitude: 40.1, longitude: -104.9 },
          targetSpacingMeters: 1000,
        }),
      },
      {
        id: "synthetic-test",
        async fetchPoint(request) {
          return {
            elevationMeters: missing && request.index === 1 ? null : 100,
            source: {
              providerId: "synthetic-test",
              datasetName: "Synthetic flat test terrain",
              serviceVersion: "test",
              endpoint: "synthetic:test",
              retrievedAt: NOW,
              rasterId: null,
              acquisitionDate: null,
              resolutionMeters: null,
              responseSha256: "a".repeat(64),
            },
          };
        },
      },
      { now: () => NOW },
    );
    return serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
  }
  const envelope = {
    expected_revision: 1,
    idempotency_key: "itm-run",
    reason: "Evaluate this exact terrain and explicit climate",
    design_id: "design:ab",
    calculation_id: "calculation:itm",
  };

  it("retains missing environmental/terrain evidence and retries without making a second transaction", async () => {
    const { service: planner, repository } = await setup();
    const invoke = vi.spyOn(itm, "calculateNativeItm");
    const request = { ...envelope, parameters: {} };
    const first = await planner.calculateItmPointToPoint(request);
    expect(first.calculation.status).toBe("blocked");
    expect(first.calculation.outputs).toBeUndefined();
    expect(first.calculation.missingInputs.map(({ path }) => path)).toContain(
      "inputs.radioClimate",
    );
    expect(first.calculation.missingInputs.map(({ path }) => path)).toContain(
      "inputs.terrainPackage",
    );
    expect(await planner.calculateItmPointToPoint(request)).toMatchObject({
      calculation: first.calculation,
    });
    expect(currentSnapshot(await repository.load()).revision).toBe(2);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    "wrong-link",
    "void",
    "unavailable",
    "design-mismatch",
  ] as const)("blocks %s rather than manufacturing propagation output", async (reason) => {
    const { service: planner } = await setup();
    vi.spyOn(itm, "getItmEngineCapability").mockReturnValue({
      available: reason !== "unavailable",
      runtime: "native-helper",
      platform: "test",
      model: itm.ITM_MODEL,
      reason: "Test installation has no engine",
    });
    const invoke = vi.spyOn(itm, "calculateNativeItm");
    const result = await planner.calculateItmPointToPoint({
      ...envelope,
      content: await terrainContent(
        reason === "wrong-link" ? "other-link" : "link:ab",
        reason === "void",
      ),
      parameters: { ...parameters, frequencyMhz: reason === "design-mismatch" ? 6000 : 11000 },
    });
    expect(result.calculation.status).toBe("blocked");
    expect(result.calculation.outputs).toBeUndefined();
    expect(result.calculation.references[0]?.checksum).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("persists exact native inputs, upstream identity, warning evidence, and terrain checksums across reopening", async () => {
    const { service: planner, repository } = await setup();
    vi.spyOn(itm, "getItmEngineCapability").mockReturnValue({
      available: true,
      runtime: "native-helper",
      platform: "test",
      model: itm.ITM_MODEL,
    });
    const native: ReturnType<typeof itm.calculateNativeItm> = {
      status: "successWithWarnings" as const,
      modelReturnCode: 1,
      warningFlags: 4,
      warnings: [{ code: "frequency", message: "Frequency is near its limits" }],
      modelError: null,
      basicTransmissionLossDb: 123,
      intermediate: {
        horizonAngleRadians: [0, 0] as [number, number],
        horizonDistanceMeters: [1000, 1000] as [number, number],
        effectiveHeightMeters: [30, 25] as [number, number],
        surfaceRefractivityNUnits: 301,
        terrainIrregularityMeters: 0,
        referenceAttenuationDb: 1,
        freeSpaceLossDb: 122,
        pathDistanceKm: 14.2,
        propagationModeCode: 1,
        propagationMode: "lineOfSight" as const,
      },
      provenance: {
        model: "NTIA ITS Irregular Terrain Model, point-to-point TLS" as const,
        sourceRepository: "https://github.com/NTIA/itm" as const,
        sourceCommit: itm.ITM_SOURCE_COMMIT,
        sourceLicense: "Test fixture",
        integration: "vendored C++ source through Ayrical RF Studio fixed-width C ABI" as const,
      },
    };
    const invoke = vi.spyOn(itm, "calculateNativeItm").mockReturnValue(native);
    const content = await terrainContent();
    const result = await planner.calculateItmPointToPoint({ ...envelope, content, parameters });
    expect(result.calculation.status).toBe("complete");
    expect(result.calculation.model).toEqual(itm.ITM_MODEL);
    expect(result.calculation.outputs).toEqual(native);
    expect(result.calculation.inputs).toMatchObject(parameters);
    expect(result.calculation.inputs.terrainPackage).toEqual(JSON.parse(content));
    expect(result.calculation.warnings).toContain("frequency: Frequency is near its limits");
    expect(invoke).toHaveBeenCalledOnce();
    const restored = new InMemoryProjectRepository(await repository.load());
    expect(
      (
        await new PlannerMcpService({ repository: restored, scope: scope() }).getRfCalculation({
          calculation_id: "calculation:itm",
        })
      ).calculation,
    ).toEqual(result.calculation);
  });

  it("retains the terrain reference and native error when the isolated engine rejects a run", async () => {
    const { service: planner } = await setup();
    vi.spyOn(itm, "getItmEngineCapability").mockReturnValue({
      available: true,
      runtime: "native-helper",
      platform: "test",
      model: itm.ITM_MODEL,
    });
    vi.spyOn(itm, "calculateNativeItm").mockImplementation(() => {
      throw new itm.ItmNativeError("invalidInput", "terrainProfile: path outside model range");
    });
    const result = await planner.calculateItmPointToPoint({
      ...envelope,
      content: await terrainContent(),
      parameters,
    });
    expect(result.calculation.status).toBe("failed");
    expect(result.calculation.failure?.code).toBe("invalidInput");
    expect(result.calculation.references[0]?.checksum).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.calculation.outputs).toBeUndefined();
  });

  it("rejects tampered terrain without appending engineering evidence", async () => {
    const { service: planner, repository } = await setup();
    const parsed = JSON.parse(await terrainContent());
    parsed.profile.samples[0].elevationMeters = 999;
    await expect(
      planner.calculateItmPointToPoint({
        ...envelope,
        content: JSON.stringify(parsed),
        parameters,
      }),
    ).rejects.toThrow(/checksum/i);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
  });
});
