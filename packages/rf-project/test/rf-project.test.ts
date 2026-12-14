import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  importProjectJson,
  type Provenance,
  type RfLink,
  revertTransaction,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  calculateStoredLinkFspl,
  createRfDesignRecord,
  type RfModelCalculationInput,
  type RfRecordTransactionOptions,
  recordRfModelCalculation,
  updateRfDesignRecord,
} from "../src/index.js";

const NOW = "2026-07-14T18:00:00.000Z";
const LATER = "2026-07-14T18:05:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:engineer",
  recordedAt: NOW,
};

function options(
  transactionId: string,
  expectedRevision: number,
  occurredAt = NOW,
): RfRecordTransactionOptions {
  return {
    transactionId,
    expectedRevision,
    occurredAt,
    reason: "RF design test",
    actorId: "agent:rf-planner",
    actorType: "agent",
  };
}

function seededLedger(coincident = false) {
  const state = createEmptyProject({
    projectId: "project:rf",
    name: "RF workflow fixture",
    createdAt: NOW,
    actorId: provenance.actorId,
  });
  state.sites.push(
    {
      id: "site:a",
      scenarioId: "baseline",
      name: "Alpha",
      location: { latitude: 35, longitude: -106 },
      tags: [],
      provenance,
    },
    {
      id: "site:b",
      scenarioId: "baseline",
      name: "Bravo",
      location: coincident
        ? { latitude: 35, longitude: -106 }
        : { latitude: 35.1, longitude: -106.1 },
      tags: [],
      provenance,
    },
  );
  const link: RfLink = {
    id: "link:ab",
    scenarioId: "baseline",
    name: "Alpha to Bravo",
    kind: "licensed-microwave",
    endpointA: { siteId: "site:a", antennaHeightM: 30 },
    endpointB: { siteId: "site:b", antennaHeightM: 24 },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    polarization: "vertical",
    targetAvailabilityPercent: 99.999,
    state: "proposed",
    provenance,
  };
  state.rfLinks.push(link);
  return createProjectLedger(state);
}

describe("stored-link FSPL workflow", () => {
  it("atomically snapshots a design and persists exact, checksummed model inputs", () => {
    const result = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:calculate", 0),
    );

    const state = currentState(result.ledger);
    const calculation = result.calculations[0];
    expect(currentSnapshot(result.ledger).revision).toBe(1);
    expect(result.ledger.transactions[0]).toMatchObject({
      id: "tx:calculate",
      actorId: "agent:rf-planner",
      actorType: "agent",
      baseRevision: 0,
      committedRevision: 1,
    });
    expect(result.ledger.transactions[0]?.events.map(({ type }) => type)).toEqual([
      "entity.upserted",
      "entity.upserted",
    ]);
    expect(state.rfDesigns).toEqual([result.design]);
    expect(state.rfCalculations).toEqual([calculation]);
    expect(result.design).toMatchObject({
      id: "design:ab:1",
      revision: 1,
      rfLinkId: "link:ab",
      status: "ready",
      path: { frequencyMHz: 11_000, channelWidthMHz: 40 },
      requestedModels: ["free-space-path-loss"],
      provenance: { method: "derived", actorId: "agent:rf-planner" },
    });
    expect(result.design.path.distanceKm).toBeGreaterThan(0);
    expect(result.design.endpointA.radio.txPowerDbm).toBeUndefined();
    expect(result.design.endpointB.radio.txPowerDbm).toBeUndefined();
    expect(result.design.references[0]).toMatchObject({
      sourceRevision: "project-revision:0",
      coverage: "full",
    });
    expect(result.design.references[0]?.checksum).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(calculation).toMatchObject({
      id: "calculation:fspl:1",
      designRevision: 1,
      status: "complete",
      model: {
        id: "free-space-path-loss",
        version: "1.0.0",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      inputs: {
        designId: "design:ab:1",
        designRevision: 1,
        rfLinkId: "link:ab",
        frequencyHz: 11_000_000_000,
      },
      missingInputs: [],
      calculatedAt: NOW,
      provenance: { method: "derived", actorId: "agent:rf-planner" },
    });
    expect(calculation?.inputChecksum).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(calculation?.inputs.distanceMeters).toBeCloseTo(
      (result.design.path.distanceKm as number) * 1_000,
      8,
    );
    expect(calculation?.outputs?.pathLossDb).toBeGreaterThan(100);
  });

  it("is reversible as one compensating transaction", () => {
    const calculated = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:calculate", 0),
    ).ledger;
    const reverted = revertTransaction(calculated, "tx:calculate", {
      transactionId: "tx:revert-calculate",
      actorId: "user:engineer",
      actorType: "human",
      occurredAt: LATER,
      expectedRevision: 1,
      reason: "Undo RF calculation",
    });

    expect(currentState(reverted).rfDesigns).toEqual([]);
    expect(currentState(reverted).rfCalculations).toEqual([]);
    expect(reverted.transactions[1]).toMatchObject({
      id: "tx:revert-calculate",
      revertsTransactionId: "tx:calculate",
      baseRevision: 1,
      committedRevision: 2,
    });
  });

  it("records a blocked attempt instead of reusing output after live engineering inputs change", () => {
    const first = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:first", 0),
    );
    const state = currentState(first.ledger);
    const link = state.rfLinks[0] as RfLink;
    link.frequencyMHz = 18_000;
    const changedLinkLedger = commitTransaction(
      first.ledger,
      [{ type: "put-entity", entityType: "rfLink", entity: link }],
      {
        transactionId: "tx:change-link",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: LATER,
        reason: "Change operating frequency",
      },
    );

    expect(currentState(changedLinkLedger).rfCalculations[0]?.status).toBe("stale");
    const second = calculateStoredLinkFspl(
      changedLinkLedger,
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:2",
      },
      options("tx:second", 2),
    );
    expect(second.calculations[0]).toMatchObject({
      status: "blocked",
      inputs: { frequencyHz: 11_000_000_000 },
      missingInputs: [{ path: "rfLink.engineeringInputs" }],
    });
  });

  it("persists a failed invocation without inventing an output", () => {
    const result = calculateStoredLinkFspl(
      seededLedger(true),
      {
        rfLinkId: "link:ab",
        designId: "design:coincident",
        calculationId: "calculation:failed",
      },
      options("tx:failed", 0),
    );

    expect(result.design.path.distanceKm).toBe(0);
    expect(result.calculations[0]).toMatchObject({
      status: "failed",
      calculatedAt: NOW,
      failure: { code: "RF_INPUT_VALIDATION_FAILED" },
      missingInputs: [],
    });
    expect(result.calculations[0]?.outputs).toBeUndefined();
  });

  it("rejects calculation IDs, links, and revisions that do not match current truth", () => {
    const first = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:first", 0),
    );
    expect(() =>
      calculateStoredLinkFspl(
        first.ledger,
        {
          rfLinkId: "link:ab",
          designId: "design:ab:1",
          calculationId: "calculation:fspl:1",
        },
        options("tx:duplicate", 1),
      ),
    ).toThrow("already exists");
    expect(() =>
      calculateStoredLinkFspl(
        first.ledger,
        {
          rfLinkId: "link:ab",
          designId: "design:ab:1",
          calculationId: "calculation:fspl:2",
        },
        options("tx:stale-revision", 0),
      ),
    ).toThrow("Expected revision 0, but current revision is 1");

    const wrongLinkState = currentState(first.ledger);
    wrongLinkState.rfLinks.push({
      ...(wrongLinkState.rfLinks[0] as RfLink),
      id: "link:other",
      name: "Another stored link",
    });
    const wrongLinkLedger = createProjectLedger(wrongLinkState);
    expect(() =>
      calculateStoredLinkFspl(
        wrongLinkLedger,
        {
          rfLinkId: "link:other",
          designId: "design:ab:1",
          calculationId: "calculation:wrong-link",
        },
        options("tx:wrong-link", 0),
      ),
    ).toThrow("belongs to another RF link");
    expect(currentSnapshot(first.ledger).revision).toBe(1);
  });
});

describe("model-neutral durable calculation records", () => {
  it("saves, reopens, and replays every supported model kind including blocked and failed runs", () => {
    let ledger = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:all-models",
        calculationId: "calculation:fspl",
      },
      options("tx:fspl", 0),
    ).ledger;
    const terrainPayload = {
      format: "rfstudio-terrain-profile",
      formatVersion: "1.0.0",
      profileId: "terrain:ab",
      sampleCount: 3,
    };
    const modelRuns: RfModelCalculationInput[] = [
      {
        calculationId: "calculation:itm",
        designId: "design:all-models",
        model: { id: "ntia-itm", version: "1.2.2", implementation: "native-itm" },
        inputs: {
          terrainPackageReferenceId: "terrain:ab",
          ground: { conductivitySiemensPerMeter: 0.005, relativePermittivity: 15 },
          variability: { mode: "broadcast", timePercent: 50, locationPercent: 50 },
        },
        references: [
          {
            id: "terrain:ab",
            kind: "terrain",
            source: "test terrain package",
            checksum: sha256Checksum(terrainPayload),
            payload: terrainPayload,
            coverage: "full",
            provenance,
          },
        ],
        attempt: {
          status: "blocked",
          missingInputs: [
            {
              path: "inputs.climate",
              reason: "Climate zone not selected",
              requiredBy: ["ntia-itm"],
            },
          ],
        },
      },
      {
        calculationId: "calculation:gaseous",
        designId: "design:all-models",
        model: {
          id: "itu-r-p676-gaseous-attenuation",
          version: "P.676-13",
          implementation: "@ayrical-rf/rf-core@0.1.0",
        },
        inputs: { frequencyGHz: 11, pressureHpa: 1013.25, temperatureCelsius: 20 },
        attempt: {
          status: "failed",
          failure: { code: "MODEL_DOMAIN", message: "Fixture model failure" },
        },
      },
      ...[
        ["rain", "itu-r-p838-rain", { attenuationDb: 1.2 }],
        ["multipath", "itu-r-p530-multipath", { outagePercent: 0.0001 }],
        ["diffraction", "average-terrain-diffraction", { lossDb: 8.4 }],
        ["clutter", "terrestrial-statistical-clutter", { lossDb: 12.1 }],
      ].map(([suffix, id, outputs]) => ({
        calculationId: `calculation:${suffix as string}`,
        designId: "design:all-models",
        model: {
          id: id as string,
          version: "fixture-1",
          implementation: "@ayrical-rf/rf-core@0.1.0",
        },
        inputs: { frequencyGHz: 11, distanceKm: 14.36 },
        attempt: { status: "complete" as const, outputs: outputs as Record<string, number> },
      })),
    ];

    for (const [index, run] of modelRuns.entries()) {
      ledger = recordRfModelCalculation(
        ledger,
        run,
        options(
          `tx:model:${index}`,
          index + 1,
          `2026-07-14T18:${String(index + 1).padStart(2, "0")}:00.000Z`,
        ),
      ).ledger;
      const reopened = importProjectJson(exportProjectJson(ledger));
      expect(currentState(reopened)).toEqual(currentState(ledger));
      ledger = reopened;
    }

    expect(
      currentState(ledger).rfCalculations.map(({ model, status }) => [model.id, status]),
    ).toEqual(
      expect.arrayContaining([
        ["free-space-path-loss", "complete"],
        ["ntia-itm", "blocked"],
        ["itu-r-p676-gaseous-attenuation", "failed"],
        ["itu-r-p838-rain", "complete"],
        ["itu-r-p530-multipath", "complete"],
        ["average-terrain-diffraction", "complete"],
        ["terrestrial-statistical-clutter", "complete"],
      ]),
    );
  });
});

describe("RF design lifecycle", () => {
  it("records blocked FSPL attempts when an existing design lacks explicit inputs", () => {
    const created = createRfDesignRecord(
      seededLedger(),
      {
        id: "design:incomplete",
        scenarioId: "baseline",
        rfLinkId: "link:ab",
        name: "Incomplete design",
        status: "incomplete",
        endpointA: { radio: {}, antenna: {} },
        endpointB: { radio: {}, antenna: {} },
        path: {},
        requestedModels: ["free-space-path-loss"],
        missingInputs: [
          {
            path: "path.frequencyMHz",
            reason: "Not selected",
            requiredBy: ["free-space-path-loss"],
          },
        ],
        references: [],
      },
      options("tx:create-incomplete", 0),
    );
    const calculated = calculateStoredLinkFspl(
      created.ledger,
      {
        rfLinkId: "link:ab",
        designId: "design:incomplete",
        calculationId: "calculation:blocked",
      },
      options("tx:blocked", 1),
    );

    expect(created.design.provenance).toMatchObject({
      method: "agent",
      actorId: "agent:rf-planner",
    });
    expect(calculated.calculations[0]).toMatchObject({
      status: "blocked",
      missingInputs: [{ path: "path.distanceKm" }, { path: "path.frequencyMHz" }],
    });
    expect(calculated.calculations[0]?.outputs).toBeUndefined();
    expect(calculated.calculations[0]?.calculatedAt).toBeUndefined();
  });

  it("advances the design and marks prior output-bearing results stale atomically", () => {
    const calculated = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:calculate", 0),
    );
    const updated = updateRfDesignRecord(
      calculated.ledger,
      calculated.design.id,
      { name: "Reviewed RF design" },
      options("tx:update-design", 1, LATER),
    );
    const state = currentState(updated.ledger);

    expect(updated.design).toMatchObject({ revision: 2, name: "Reviewed RF design" });
    expect(state.rfCalculations[0]).toMatchObject({
      id: "calculation:fspl:1",
      designRevision: 1,
      status: "stale",
    });
    expect(state.rfCalculations[0]?.outputs?.pathLossDb).toBeGreaterThan(100);
    expect(state.rfCalculations[0]?.stalenessReason).toContain("advanced from revision 1 to 2");
    expect(updated.ledger.transactions[1]?.events).toHaveLength(2);

    const reverted = revertTransaction(updated.ledger, "tx:update-design", {
      transactionId: "tx:revert-update",
      actorId: "user:engineer",
      actorType: "human",
      occurredAt: "2026-07-14T18:10:00.000Z",
      expectedRevision: 2,
      reason: "Undo design edit",
    });
    expect(currentState(reverted).rfDesigns[0]?.revision).toBe(1);
    expect(currentState(reverted).rfCalculations[0]?.status).toBe("complete");
  });

  it("refuses confident calculations against a superseded design but records blocked evidence", () => {
    const calculated = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:calculate", 0),
    );
    const replacement = createRfDesignRecord(
      calculated.ledger,
      {
        id: "design:ab:2",
        scenarioId: "baseline",
        rfLinkId: "link:ab",
        name: "Replacement design",
        status: "ready",
        endpointA: { radio: {}, antenna: {} },
        endpointB: { radio: {}, antenna: {} },
        path: {},
        requestedModels: ["free-space-path-loss"],
        missingInputs: [],
        references: [],
      },
      options("tx:create-replacement", 1, LATER),
    );
    const reviewed = updateRfDesignRecord(
      replacement.ledger,
      "design:ab:2",
      { name: "Replacement design (reviewed)" },
      options("tx:review-replacement", 2, LATER),
    );
    const approved = updateRfDesignRecord(
      reviewed.ledger,
      "design:ab:2",
      { notes: "Approved for supersession" },
      options("tx:approve-replacement", 3, LATER),
    );
    // The successor must carry a newer revision than the design it retires.
    const superseded = updateRfDesignRecord(
      approved.ledger,
      calculated.design.id,
      { status: "superseded", supersededByDesignId: "design:ab:2" },
      options("tx:supersede", 4, LATER),
    );
    const confidentRun = {
      calculationId: "calculation:retired-design",
      designId: calculated.design.id,
      model: {
        id: "itu-r-p838-rain",
        version: "fixture-1",
        implementation: "@ayrical-rf/rf-core@0.1.0",
      },
      inputs: { frequencyGHz: 11, distanceKm: 14.36 },
      attempt: { status: "complete" as const, outputs: { rainAttenuationDb: 4.2 } },
    };

    // A retired design must never gain new confident engineering evidence: the
    // fingerprint alone cannot catch this because superseding leaves it live.
    expect(() =>
      recordRfModelCalculation(superseded.ledger, confidentRun, options("tx:confident", 5, LATER)),
    ).toThrow(/superseded/);

    const blocked = recordRfModelCalculation(
      superseded.ledger,
      {
        ...confidentRun,
        calculationId: "calculation:blocked-on-retired-design",
        attempt: {
          status: "blocked" as const,
          missingInputs: [
            {
              path: "rfDesign.status",
              reason: "Design is superseded; recalculate against the current design",
              requiredBy: ["itu-r-p838-rain"],
            },
          ],
        },
      },
      options("tx:blocked", 5, LATER),
    );
    expect(
      currentState(blocked.ledger).rfCalculations.find(
        ({ id }) => id === "calculation:blocked-on-retired-design",
      )?.status,
    ).toBe("blocked");
  });

  it("preserves the original staleness evidence across later design revisions", () => {
    const calculated = calculateStoredLinkFspl(
      seededLedger(),
      {
        rfLinkId: "link:ab",
        designId: "design:ab:1",
        calculationId: "calculation:fspl:1",
      },
      options("tx:calculate", 0),
    );
    const firstUpdate = updateRfDesignRecord(
      calculated.ledger,
      calculated.design.id,
      { name: "Reviewed RF design" },
      options("tx:update-design", 1, LATER),
    );
    const originalCalculation = currentState(firstUpdate.ledger).rfCalculations[0];
    const secondUpdate = updateRfDesignRecord(
      firstUpdate.ledger,
      calculated.design.id,
      { notes: "Second review" },
      options("tx:update-design-again", 2, "2026-07-14T18:10:00.000Z"),
    );
    const preservedCalculation = currentState(secondUpdate.ledger).rfCalculations[0];

    expect(preservedCalculation).toEqual(originalCalculation);
    expect(preservedCalculation?.stalenessReason).toContain("advanced from revision 1 to 2");
    expect(secondUpdate.ledger.transactions[2]?.events).toHaveLength(1);
  });
});
