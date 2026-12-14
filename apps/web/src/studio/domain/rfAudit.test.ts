import {
  commitTransaction,
  currentSnapshot,
  currentState,
  exportProjectJson,
  importProjectJson,
  revertTransaction,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import { createTerrainProfilePackage, type TerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { describe, expect, it } from "vitest";
import { createDemoLedger, createDemoProjectView } from "../test/demoProject";
import type { EngineeringModelAudit } from "./engineeringResults";
import type { ItmPointToPointResult } from "./itmClient";
import {
  latestTerrainDesign,
  recordEngineeringModelAttempts,
  recordItmAttempt,
  recordTerrainReference,
} from "./rfAudit";
import { terrainLinkContext, terrainToItmInput } from "./terrainWorkflow";

const FIRST = "2026-07-21T12:00:00.000Z";

function options(ledger: ReturnType<typeof createDemoLedger>, id: string, occurredAt = FIRST) {
  return {
    transactionId: id,
    expectedRevision: currentSnapshot(ledger).revision,
    occurredAt,
    reason: "RF audit fixture",
    actorId: "user:test",
    actorType: "human" as const,
  };
}

function terrainPackage(): TerrainProfilePackage {
  const view = createDemoProjectView();
  if (!view.link) throw new Error("Expected demo link");
  const context = terrainLinkContext(view.link, view.sites);
  const source = {
    providerId: "fixture-provider",
    datasetName: "Immutable fixture terrain",
    serviceVersion: "2026-07-21",
    endpoint: "https://example.test/terrain",
    retrievedAt: FIRST,
    rasterId: 42,
    acquisitionDate: "2025-01-02",
    resolutionMeters: 10,
    responseSha256: "a".repeat(64),
  };
  return createTerrainProfilePackage({
    id: "terrain:desktop-audit",
    linkId: view.link.id,
    providerId: source.providerId,
    generatedAt: FIRST,
    start: context.plan.start,
    end: context.plan.end,
    pathDistanceMeters: context.plan.pathDistanceMeters,
    spacingMeters: context.plan.spacingMeters,
    samples: context.plan.samples.map((sample) => ({
      ...sample,
      elevationMeters: 2_230 - sample.index,
      source,
    })),
    diagnostics: {
      complete: true,
      missingSampleCount: 0,
      warnings: [],
      coverageGaps: [],
    },
  });
}

function successfulItmResult(): ItmPointToPointResult {
  return {
    status: "successWithWarnings",
    modelReturnCode: 1,
    warningFlags: 4,
    warnings: [{ code: "pathDistanceLarge", message: "Fixture warning" }],
    modelError: null,
    basicTransmissionLossDb: 137.25,
    intermediate: {
      horizonAngleRadians: [0.01, 0.02],
      horizonDistanceMeters: [10_000, 11_000],
      effectiveHeightMeters: [24, 36],
      surfaceRefractivityNUnits: 301,
      terrainIrregularityMeters: 75,
      referenceAttenuationDb: 5,
      freeSpaceLossDb: 132.25,
      pathDistanceKm: 25,
      propagationModeCode: 1,
      propagationMode: "diffraction",
    },
    provenance: {
      model: "NTIA Longley-Rice ITM",
      sourceRepository: "https://github.com/NTIA/itm",
      sourceCommit: "fixture-commit",
      sourceLicense: "public-domain",
      integration: "Ayrical RF Studio native adapter",
    },
  };
}

function terrainLedger() {
  const ledger = createDemoLedger();
  return recordTerrainReference(
    ledger,
    {
      rfLinkId: "link-lookout-north",
      designId: "rf-design:terrain:test",
      terrain: terrainPackage(),
    },
    options(ledger, "transaction:terrain"),
  );
}

describe("desktop RF audit transactions", () => {
  it("stores the exact terrain package as an immutable checksummed design reference", () => {
    const recorded = terrainLedger();
    const reference = recorded.design.references[0];

    expect(reference?.kind).toBe("terrain");
    expect(reference?.checksum).toBe(sha256Checksum(reference?.payload));
    expect(reference?.sourceRevision).toBe(
      `payload-sha256:${terrainPackage().integrity.payloadSha256}`,
    );
    expect(recorded.design.path.terrainProfile).toMatchObject({
      status: "available",
      referenceId: reference?.id,
      sampleCount: terrainPackage().profile.samples.length,
    });

    const reopened = importProjectJson(exportProjectJson(recorded.ledger));
    expect(
      latestTerrainDesign(currentState(reopened).rfDesigns, "link-lookout-north")?.terrain,
    ).toEqual(terrainPackage());
  });

  it("preserves exact ITM inputs across save/reopen and fails closed after a link edit", () => {
    const terrain = terrainLedger();
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const inputs = terrainToItmInput(terrainPackage(), view.link, view.sites);
    const itm = recordItmAttempt(
      terrain.ledger,
      {
        calculationId: "rf-calculation:itm:test",
        designId: terrain.design.id,
        inputs,
        result: successfulItmResult(),
      },
      options(terrain.ledger, "transaction:itm", "2026-07-21T12:01:00.000Z"),
    );

    const reopened = importProjectJson(exportProjectJson(itm.ledger));
    const reopenedCalculation = currentState(reopened).rfCalculations.find(
      ({ id }) => id === "rf-calculation:itm:test",
    );
    expect(reopenedCalculation?.inputs).toEqual(inputs);
    expect(reopenedCalculation).toMatchObject({
      status: "complete",
      model: { id: "ntia-itm-point-to-point", version: "fixture-commit" },
      outputs: { basicTransmissionLossDb: 137.25 },
    });

    const state = currentState(reopened);
    const link = state.rfLinks.find(({ id }) => id === "link-lookout-north");
    if (!link) throw new Error("Expected demo link record");
    const edited = commitTransaction(
      reopened,
      [
        {
          type: "put-entity",
          entityType: "rfLink",
          entity: { ...link, frequencyMHz: (link.frequencyMHz ?? 0) + 10 },
        },
      ],
      {
        transactionId: "transaction:edit-link",
        expectedRevision: currentSnapshot(reopened).revision,
        occurredAt: "2026-07-21T12:02:00.000Z",
        reason: "Change frequency",
        actorId: "user:test",
        actorType: "human",
      },
    );
    expect(
      currentState(edited).rfCalculations.find(({ id }) => id === reopenedCalculation?.id),
    ).toMatchObject({ status: "stale" });
  });

  it("records native failures and reverses calculation transactions without terrain orphans", () => {
    const terrain = terrainLedger();
    const view = createDemoProjectView();
    if (!view.link) throw new Error("Expected demo link");
    const failed = recordItmAttempt(
      terrain.ledger,
      {
        calculationId: "rf-calculation:itm:failed",
        designId: terrain.design.id,
        inputs: terrainToItmInput(terrainPackage(), view.link, view.sites),
        failure: { code: "nativeEngineFailure", message: "Native fixture failure" },
      },
      options(terrain.ledger, "transaction:itm-failed"),
    );
    expect(failed.calculations[0]).toMatchObject({
      status: "failed",
      failure: { code: "nativeEngineFailure", message: "Native fixture failure" },
    });

    const undone = revertTransaction(failed.ledger, failed.transactionId, {
      transactionId: "transaction:undo-itm",
      expectedRevision: currentSnapshot(failed.ledger).revision,
      occurredAt: "2026-07-21T12:03:00.000Z",
      reason: "Undo ITM attempt",
      actorId: "user:test",
      actorType: "human",
    });
    expect(currentState(undone).rfCalculations).toEqual([]);
    expect(
      latestTerrainDesign(currentState(undone).rfDesigns, "link-lookout-north")?.terrain,
    ).toEqual(terrainPackage());
  });

  it("records complete, blocked, and failed desktop model attempts in one transaction", () => {
    const terrain = terrainLedger();
    const audits: EngineeringModelAudit[] = [
      {
        model: {
          id: "itu-r-p530-multipath",
          version: "P.530-19",
          implementation: "@ayrical-rf/rf-core@0.1.0",
        },
        inputs: { fadeDepthDb: 35 },
        attempt: { status: "complete", outputs: { outagePercent: 0.001 } },
      },
      {
        model: {
          id: "average-terrain-diffraction",
          version: "P.530-19",
          implementation: "@ayrical-rf/rf-core@0.1.0",
        },
        inputs: {},
        attempt: {
          status: "blocked",
          missingInputs: [
            {
              path: "inputs.significantObstruction",
              reason: "Required input is missing.",
              requiredBy: ["average-terrain-diffraction"],
            },
          ],
        },
      },
      {
        model: {
          id: "terrestrial-statistical-clutter",
          version: "P.2108-1",
          implementation: "@ayrical-rf/rf-core@0.1.0",
        },
        inputs: { percentageLocations: 50 },
        attempt: {
          status: "failed",
          failure: { code: "MODEL_DOMAIN", message: "Fixture failure" },
        },
      },
    ];
    const result = recordEngineeringModelAttempts(
      terrain.ledger,
      terrain.design.id,
      audits,
      options(terrain.ledger, "transaction:engineering"),
    );

    expect(result.calculations.map(({ status }) => status)).toEqual([
      "complete",
      "blocked",
      "failed",
    ]);
    expect(result.ledger.transactions.at(-1)?.events).toHaveLength(3);
  });
});
