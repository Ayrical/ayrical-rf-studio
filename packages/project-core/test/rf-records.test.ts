import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalStringify,
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  effectiveRfCalculation,
  exportProjectJson,
  importProjectJson,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_SCHEMA_VERSION,
  type Provenance,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  type RfCalculationRecord,
  type RfDesignRecord,
  type RfLink,
  rfCalculationSchema,
  rfDependencyFingerprint,
  rfDesignSchema,
  sha256Checksum,
  unresolvedRfLinkInputs,
} from "../src/index.js";

const NOW = "2026-07-14T16:00:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:rf-engineer",
  recordedAt: NOW,
};

function seededLedger() {
  const state = createEmptyProject({
    projectId: "project:rf",
    name: "RF records",
    createdAt: NOW,
    actorId: provenance.actorId,
  });
  state.sites.push(
    {
      id: "site:a",
      scenarioId: "baseline",
      name: "A",
      location: { latitude: 35, longitude: -106 },
      tags: [],
      provenance,
    },
    {
      id: "site:b",
      scenarioId: "baseline",
      name: "B",
      location: { latitude: 35.1, longitude: -106.1 },
      tags: [],
      provenance,
    },
  );
  const link: RfLink = {
    id: "link:ab",
    scenarioId: "baseline",
    name: "A to B",
    kind: "licensed-microwave",
    endpointA: { siteId: "site:a", antennaHeightM: 30 },
    endpointB: { siteId: "site:b", antennaHeightM: 24 },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
  };
  state.rfLinks.push(link);
  return createProjectLedger(state);
}

function readyDesign(): RfDesignRecord {
  const dependencyFingerprint = rfDependencyFingerprint(currentState(seededLedger()), "link:ab");
  if (!dependencyFingerprint) throw new Error("fixture fingerprint unavailable");
  return {
    id: "design:ab:1",
    recordVersion: RF_DESIGN_RECORD_VERSION,
    revision: 1,
    scenarioId: "baseline",
    rfLinkId: "link:ab",
    dependencyFingerprint,
    name: "Licensed path baseline",
    status: "ready",
    endpointA: {
      radio: { txPowerDbm: 20, receiverThresholdDbm: -78 },
      antenna: { gainDbi: 38.7, heightAglM: 30, polarization: "vertical" },
      feederLossDb: 1.2,
      connectorLossDb: 0.3,
    },
    endpointB: {
      radio: { txPowerDbm: 20, receiverThresholdDbm: -78 },
      antenna: { gainDbi: 38.7, heightAglM: 24, polarization: "vertical" },
      feederLossDb: 1.2,
      connectorLossDb: 0.3,
    },
    path: {
      frequencyMHz: 11_000,
      channelWidthMHz: 40,
      distanceKm: 14.2,
      polarization: "vertical",
      targetAvailabilityPercent: 99.999,
      terrainProfile: {
        status: "available",
        referenceId: "terrain:3dep",
        horizontalDatum: "NAD83",
        verticalDatum: "NAVD88",
        sampleSpacingM: 10,
        sampleCount: 1_421,
      },
    },
    requestedModels: ["itu-r-p530-19", "ntia-itm-1.2.2"],
    missingInputs: [],
    references: [
      {
        id: "terrain:3dep",
        kind: "terrain",
        source: "USGS 3DEP 1/3 arc-second GeoTIFF",
        sourceRevision: "product:2026-06-30",
        retrievedAt: NOW,
        checksum: `sha256:${"a".repeat(64)}`,
        coverage: "full",
        provenance: { ...provenance, method: "import", source: "TNM Access API" },
      },
    ],
    provenance,
  };
}

function completeCalculation(): RfCalculationRecord {
  const inputs = {
    frequencyGHz: 11,
    distanceKm: 14.2,
    endpointA: { txPowerDbm: 20, antennaGainDbi: 38.7 },
    endpointB: { receiverThresholdDbm: -78, antennaGainDbi: 38.7 },
  };
  return {
    id: "calculation:p530:1",
    recordVersion: RF_CALCULATION_RECORD_VERSION,
    scenarioId: "baseline",
    rfLinkId: "link:ab",
    designId: "design:ab:1",
    designRevision: 1,
    dependencyFingerprint: readyDesign().dependencyFingerprint,
    model: {
      id: "itu-r-p530-multipath",
      version: "P.530-19:2025-09",
      implementation: "@ayrical-rf/rf-core@0.1.0",
    },
    status: "complete",
    inputs,
    inputChecksum: sha256Checksum(inputs),
    outputs: { receivedPowerDbm: -51.3, fadeMarginDb: 26.7, availabilityPercent: 99.9992 },
    missingInputs: [],
    warnings: [],
    references: readyDesign().references,
    calculatedAt: NOW,
    provenance: { ...provenance, method: "derived", source: "@ayrical-rf/rf-core" },
  };
}

describe("versioned RF engineering records", () => {
  it("projects effective calculation staleness without changing terminal or current records", () => {
    const state = currentState(seededLedger());
    const design = readyDesign();
    state.rfDesigns.push(design);
    const complete = completeCalculation();
    expect(effectiveRfCalculation(state, complete)).toBe(complete);

    const mismatched = { ...complete, designRevision: 2 };
    const stale = effectiveRfCalculation(state, mismatched);
    expect(stale).toMatchObject({
      status: "stale",
      stalenessReason:
        "RF calculation 'calculation:p530:1' is stale because its design revision or dependency fingerprint no longer matches the live stored link.",
    });
    expect(stale.warnings).toContain(stale.stalenessReason);

    for (const status of ["blocked", "failed"] as const) {
      const terminal = { ...complete, status };
      expect(effectiveRfCalculation(state, terminal)).toBe(terminal);
    }
  });

  it("preserves explicit design inputs and model outputs through audited transactions", () => {
    const ledger = commitTransaction(
      seededLedger(),
      [
        { type: "put-entity", entityType: "rfDesign", entity: readyDesign() },
        { type: "put-entity", entityType: "rfCalculation", entity: completeCalculation() },
      ],
      {
        transactionId: "tx:calculate",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
        reason: "Reviewed path calculation",
      },
    );
    const imported = importProjectJson(exportProjectJson(ledger));
    expect(currentState(imported).rfDesigns[0]).toEqual(readyDesign());
    expect(currentState(imported).rfCalculations[0]).toEqual(completeCalculation());
    expect(imported.transactions[0]?.events.map((event) => event.type)).toEqual([
      "entity.upserted",
      "entity.upserted",
    ]);
  });

  it("stores incomplete inputs without adding engineering defaults", () => {
    const incomplete: RfDesignRecord = {
      ...readyDesign(),
      id: "design:ab:incomplete",
      status: "incomplete",
      endpointA: { radio: {}, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: {},
      requestedModels: ["itu-r-p530-19"],
      missingInputs: [
        {
          path: "endpointA.radio.txPowerDbm",
          reason: "No reviewed radio configuration has been selected.",
          requiredBy: ["itu-r-p530-19"],
        },
      ],
      references: [],
    };
    const parsed = rfDesignSchema.parse(incomplete);
    expect(parsed.endpointA.radio).toEqual({});
    expect(parsed.path).toEqual({});
    expect(parsed.missingInputs[0]?.path).toBe("endpointA.radio.txPowerDbm");
  });

  it("rejects contradictory statuses and unprovenanced terrain references", () => {
    const invalidReady = {
      ...readyDesign(),
      missingInputs: [
        { path: "path.distanceKm", reason: "missing", requiredBy: ["itu-r-p530-19"] },
      ],
      references: [],
    };
    const designResult = rfDesignSchema.safeParse(invalidReady);
    expect(designResult.success).toBe(false);
    if (!designResult.success)
      expect(designResult.error).toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: "rfDesign.missingInputs" }),
          expect.objectContaining({ path: "rfDesign.path.terrainProfile.referenceId" }),
        ]),
      });

    const invalidComplete = { ...completeCalculation(), outputs: undefined };
    const calculationResult = rfCalculationSchema.safeParse(invalidComplete);
    expect(calculationResult.success).toBe(false);
    if (!calculationResult.success)
      expect(calculationResult.error).toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: "rfCalculation.outputs" }),
        ]),
      });
  });

  it("automatically stales results when their recorded design revision no longer matches", () => {
    const first = commitTransaction(
      seededLedger(),
      [
        { type: "put-entity", entityType: "rfDesign", entity: readyDesign() },
        { type: "put-entity", entityType: "rfCalculation", entity: completeCalculation() },
      ],
      {
        transactionId: "tx:first",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: NOW,
      },
    );
    const revisionTwo = { ...readyDesign(), revision: 2, name: "Revised antenna selection" };
    const updated = commitTransaction(
      first,
      [{ type: "put-entity", entityType: "rfDesign", entity: revisionTwo }],
      {
        transactionId: "tx:auto-stale-revision",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: NOW,
      },
    );
    expect(currentState(updated).rfCalculations[0]?.status).toBe("stale");
    expect(updated.transactions[1]?.events).toHaveLength(2);
  });

  it("fails closed on live dependency drift and auto-invalidates coordinate edits", () => {
    const first = commitTransaction(
      seededLedger(),
      [
        { type: "put-entity", entityType: "rfDesign", entity: readyDesign() },
        { type: "put-entity", entityType: "rfCalculation", entity: completeCalculation() },
      ],
      {
        transactionId: "tx:first",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: NOW,
      },
    );
    const tampered = currentState(first);
    const site = tampered.sites.find(({ id }) => id === "site:b");
    if (!site) throw new Error("fixture site unavailable");
    site.location.longitude = -105.9;
    expect(() => createProjectLedger(tampered)).toThrow("Invalid project state");

    const updated = commitTransaction(
      first,
      [{ type: "put-entity", entityType: "site", entity: site }],
      {
        transactionId: "tx:import-coordinate",
        actorId: "import:csv",
        actorType: "system",
        occurredAt: NOW,
        reason: "Imported reviewed coordinate correction",
      },
    );
    expect(currentState(updated).rfCalculations[0]).toMatchObject({
      status: "stale",
      stalenessReason: expect.stringContaining("design:ab:1"),
    });
    expect(currentState(updated).rfDesigns[0]).toMatchObject({
      status: "incomplete",
      revision: 2,
      missingInputs: [{ path: "rfLink.engineeringInputs" }],
    });
  });

  it("rejects tampered input snapshots, malformed digests, and mismatched embedded references", () => {
    expect(
      rfCalculationSchema.safeParse({
        ...completeCalculation(),
        inputs: { frequencyGHz: 12 },
      }).success,
    ).toBe(false);
    expect(
      rfCalculationSchema.safeParse({
        ...completeCalculation(),
        inputChecksum: "sha256:test",
      }).success,
    ).toBe(false);
    const payload = { samples: [1, 2, 3] };
    const design = readyDesign();
    const terrainReference = design.references[0];
    if (!terrainReference) throw new Error("Fixture terrain reference unavailable");
    design.references = [
      {
        ...terrainReference,
        payload,
        checksum: sha256Checksum({ samples: [1, 2, 4] }),
      },
    ];
    expect(rfDesignSchema.safeParse(design).success).toBe(false);
  });
});

describe("RF record project migration", () => {
  it("migrates portable version three/schema two projects to empty RF record collections", () => {
    const current = seededLedger();
    const oldState = structuredClone(current.snapshots[0]?.state) as unknown as Record<
      string,
      unknown
    >;
    oldState.schemaVersion = 2;
    delete oldState.rfDesigns;
    delete oldState.rfCalculations;
    const legacy = {
      format: PORTABLE_FORMAT,
      formatVersion: 3,
      transactions: [],
      snapshots: [
        {
          revision: 0,
          createdAt: NOW,
          checksum: checksum(oldState),
          state: oldState,
        },
      ],
    };
    const migrated = importProjectJson(JSON.stringify(legacy));
    expect(migrated.formatVersion).toBe(PORTABLE_FORMAT_VERSION);
    expect(currentState(migrated)).toMatchObject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      rfDesigns: [],
      rfCalculations: [],
    });
  });

  /**
   * Making frequencyMHz, channelWidthMHz, and endpoint antennaHeightM optional widened the
   * persisted RF link. Widening is only safe if it is invisible to projects saved before it: an
   * existing file must still load, replay, and round-trip byte-for-byte, and — because RF designs
   * and calculations are bound to their link by dependency fingerprint — the fingerprint must be
   * the same string as before, or every stored engineering result would silently go stale.
   *
   * The fixture is a real portable project written by the pre-change serializer, not a document
   * this test builds, so it cannot drift with the code it is meant to hold still.
   */
  it("loads, replays, and round-trips a project saved before RF link inputs could be unresolved", () => {
    const raw = readFileSync(
      new URL("./fixtures/pre-unresolved-inputs-project.json", import.meta.url),
      "utf8",
    );
    // importProjectJson performs the full transaction replay and snapshot comparison, so this
    // call is the load, the validation, and the replay.
    const ledger = importProjectJson(raw);
    expect(ledger.formatVersion).toBe(PORTABLE_FORMAT_VERSION);
    const state = currentState(ledger);
    expect(state.schemaVersion).toBe(3); // Preserve the historical state and checksum chain.
    expect(currentSnapshot(ledger).revision).toBe(1);
    expect(state.sites.map(({ name }) => name)).toEqual(["A renamed", "B"]);

    const link = state.rfLinks[0];
    if (!link) throw new Error("Expected the pre-change RF link");
    expect(link.frequencyMHz).toBe(11_000);
    expect(link.channelWidthMHz).toBe(40);
    expect(link.endpointA.antennaHeightM).toBe(30);
    expect(link.endpointB.antennaHeightM).toBe(24);
    // A link saved before the change has nothing unresolved, and gains no empty array either.
    expect(link.unresolvedInputs).toBeUndefined();
    expect(unresolvedRfLinkInputs(link)).toEqual([]);

    // The exact fingerprint the pre-change build wrote into the design and the calculation.
    const fingerprint = "sha256:136457efee0c8c679e6c531447db6c7462dcae9299cbc7fb10b6ee37cbb59f6b";
    expect(rfDependencyFingerprint(state, "link:ab")).toBe(fingerprint);
    expect(state.rfDesigns[0]?.dependencyFingerprint).toBe(fingerprint);
    const calculation = state.rfCalculations[0];
    if (!calculation) throw new Error("Expected the pre-change RF calculation");
    // The stored result stays usable: widening the link did not invalidate it.
    expect(effectiveRfCalculation(state, calculation).status).toBe("complete");
    expect(effectiveRfCalculation(state, calculation).stalenessReason).toBeUndefined();

    // Format migration changes only the header; historical state, RF records and checksums remain exact.
    const reopened = exportProjectJson(ledger);
    expect(reopened).toBe(
      `${canonicalStringify({ ...JSON.parse(raw), formatVersion: PORTABLE_FORMAT_VERSION })}\n`,
    );
    expect(exportProjectJson(importProjectJson(reopened))).toBe(reopened);

    // The reopened ledger is live, not merely parseable: it still accepts a new transaction.
    const appended = commitTransaction(
      ledger,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...state.sites[1], name: "B renamed" } as never,
        },
      ],
      {
        transactionId: "tx:append",
        actorId: "user:rf-engineer",
        actorType: "human",
        occurredAt: "2026-08-11T00:00:00.000Z",
        expectedRevision: 1,
        reason: "Append after reopening a pre-change project",
      },
    );
    expect(currentSnapshot(appended).revision).toBe(2);
    expect(currentState(appended).rfLinks[0]?.unresolvedInputs).toBeUndefined();
  });
});
