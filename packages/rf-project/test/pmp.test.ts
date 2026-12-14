import { readFileSync } from "node:fs";
import {
  assertPmpEvaluationInput,
  assertProjectLedgerIntegrity,
  checksum,
  cloneJson,
  commitTransaction,
  compareProjectRevisions,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentState,
  exportProjectJson,
  importProjectJson,
  listNamedRevisions,
  type PmpEvaluationInput,
  planCloneScenario,
  planCloneScenarioFromState,
  pmpEvaluationSchema,
  pmpSubscriberSetDigest,
  previewScenarioMerge,
  revertTransaction,
  sha256Checksum,
  stateAtRevision,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { evaluatePmp, recordPmpEvaluation } from "../src/index.js";

const reference = JSON.parse(
  readFileSync(new URL("./fixtures/pmp-reference-v1.expected.json", import.meta.url), "utf8"),
);
const NOW = "2026-09-04T00:00:00.000Z";
function fixture(): PmpEvaluationInput {
  const input: unknown = JSON.parse(
    readFileSync(new URL("./fixtures/pmp-reference-v1.json", import.meta.url), "utf8"),
  );
  assertPmpEvaluationInput(input);
  return input;
}
const options = (id: string, revision: number) => ({
  transactionId: id,
  expectedRevision: revision,
  actorId: "engineer",
  actorType: "human" as const,
  reason: "Synthetic PMP reference validation",
  occurredAt: NOW,
});
function ledger() {
  const input = fixture();
  const state = createEmptyProject({
    projectId: "pmp-test",
    name: "PMP reference",
    actorId: "engineer",
    createdAt: NOW,
  });
  state.sites = [input.sector.ap, ...input.subscribers.map((s) => s.terminal)].map((t) => ({
    id: t.siteId,
    scenarioId: "baseline",
    name: t.siteId,
    location: { latitude: t.latitude, longitude: t.longitude },
    groundElevationM: t.groundElevationM,
    tags: [],
    provenance: { method: "manual" as const, actorId: "engineer", recordedAt: NOW },
  }));
  return createProjectLedger(state);
}
function recorded() {
  return recordPmpEvaluation(
    ledger(),
    { id: "eval-1", scenarioId: "baseline", inputs: fixture() },
    options("pmp-1", 0),
  );
}

describe("explicit PMP reference model", () => {
  it("matches independent kTB, linear interference and hand-reconciled airtime reference", () => {
    const result = evaluatePmp(fixture());
    const first = result.subscribers[0]!;
    // NIST exact k, T=290 K, B=20 MHz => 8.0077642e-11 mW; two -90 dBm sources => 2e-9 mW.
    expect(first.noiseDbm).toBeCloseTo(reference.noiseDbm, 9);
    expect(first.interferenceMw).toBeCloseTo(2e-9, 18);
    expect(first.desiredRslDbm).toBe(-55); // 20+15-100+10
    expect(first.sinrDb).toBeCloseTo(reference.sinrDb, 9);
    expect(first.apBearingTrueDeg).toBe(90);
    expect(first.cpeBearingTrueDeg).toBe(270);
    expect(first.modeId).toBe("high");
    expect(first.usableRateMbps).toBe(80);
    // Subscriber 1 needs 10/80=.125 of the full frame; subscriber 2 receives the remaining .625.
    expect(result.subscribers.map((s) => s.airtimeFraction)).toEqual([0.125, 0.625]);
    expect(result.subscribers.map((s) => s.capacityContributionMbps)).toEqual([10, 50]);
    expect(result.aggregate).toEqual({
      associatedCount: 2,
      demandMbps: 110,
      throughputMbps: 60,
      airtimeFraction: 0.75,
      unusedDownlinkAirtimeFraction: 0,
    });
  });
  it("interpolates explicit cuts at half-sample offsets and wraps across true north", () => {
    const input = fixture();
    input.sector.ap.azimuthDeg = 60;
    input.sector.ap.antenna.patternPoints = [
      { cut: "azimuth", angleDegrees: 0, relativeGainDb: 0 },
      { cut: "azimuth", angleDegrees: 60, relativeGainDb: -12 },
      { cut: "azimuth", angleDegrees: 300, relativeGainDb: -12 },
      { cut: "elevation", angleDegrees: 0, relativeGainDb: 0 },
    ];
    expect(evaluatePmp(input).subscribers[0]!.apGainDbi).toBeCloseTo(9, 10);
    input.sector.ap.azimuthDeg = 120;
    expect(evaluatePmp(input).subscribers[0]!.apGainDbi).toBeCloseTo(9, 10);
    input.sector.ap.azimuthDeg = 0;
    const a = evaluatePmp(input);
    input.sector.ap.azimuthDeg = 360;
    expect(evaluatePmp(input)).toEqual(a);
  });
  it("uses external noise at the receiver input after feeder noise, without inventing cable temperature", () => {
    const input = fixture();
    input.interference.emitters = [];
    input.subscribers[0]!.rxFeederLossDb = 10;
    // Independent passive-feed reference: Tantenna=30 K, L=10, Tfeed=290 K => 30/10+290*(1−1/10)=264 K.
    input.subscribers[0]!.receiverInputNoiseTemperatureK = 264;
    const first = evaluatePmp(input).subscribers[0]!;
    expect(first.desiredRslDbm).toBe(-65);
    expect(first.noiseDbm).toBeCloseTo(reference.receiverInput264KNoiseDbm, 9);
    input.subscribers[0]!.noiseFigureDb = 10 * Math.log10(2);
    // Receiver NF adds 290 K; external264K remains already corrected to the input plane.
    expect(evaluatePmp(input).subscribers[0]!.noiseDbm).toBeCloseTo(
      reference.receiverInput554KNoiseDbm,
      9,
    );
  });
  it("honors association, demand caps, retransmission costs and upstream bottleneck", () => {
    const input = fixture();
    input.capacity.upstreamLimitMbps = 40;
    const result = evaluatePmp(input);
    expect(result.aggregate.throughputMbps).toBeCloseTo(40, 12);
    expect(result.aggregate.airtimeFraction).toBeCloseTo(0.5, 12);
    expect(result.subscribers[0]!.capacityContributionMbps).toBeCloseTo(20 / 3, 12);
    input.associations[1]!.state = "candidate";
    const candidate = evaluatePmp(input);
    expect(candidate.subscribers[1]!.capacityContributionMbps).toBe(0);
    expect(candidate.subscribers[1]!.slaMet).toBe(false);
    expect(candidate.aggregate.throughputMbps).toBe(10);
    input.capacity.retransmissionEfficiency = 0.5;
    expect(evaluatePmp(input).subscribers[0]!.airtimeFraction).toBe(0.25);
  });
  it("does not invent a mode when SINR falls below every supplied threshold", () => {
    const input = fixture();
    for (const a of input.associations) a.path.basicLossDb = 200;
    const result = evaluatePmp(input);
    expect(result.aggregate.throughputMbps).toBe(0);
    expect(result.subscribers.every((s) => s.modeId === null && s.phyRateMbps === 0)).toBe(true);
  });
  it.each([
    (i: PmpEvaluationInput) => {
      i.associations.pop();
    },
    (i: PmpEvaluationInput) => {
      i.associations[1]!.subscriberId = i.associations[0]!.subscriberId;
    },
    (i: PmpEvaluationInput) => {
      i.interference.emitters[0]!.receivedPowerDbmBySubscriber.pop();
    },
    (i: PmpEvaluationInput) => {
      i.sector.ap.antenna.patternPoints.pop();
    },
    (i: PmpEvaluationInput) => {
      i.capacity.modes = [];
    },
    (i: PmpEvaluationInput) => {
      i.capacity.windowSeconds = 30;
    },
    (i: PmpEvaluationInput) => {
      i.sector.downlinkDutyFraction = Number.NaN;
    },
  ])("rejects incomplete or ambiguous scientific inputs before calculation", (mutate) => {
    const input = fixture();
    mutate(input);
    expect(() => evaluatePmp(input)).toThrow();
  });
  it("is deterministic under subscriber, association, emitter and mode ordering", () => {
    const input = fixture();
    const first = evaluatePmp(input);
    input.subscribers.reverse();
    input.associations.reverse();
    input.interference.emitters.reverse();
    input.capacity.modes.reverse();
    expect(evaluatePmp(input)).toEqual(first);
  });
});

describe("PMP ledger evidence", () => {
  it("reopens, replays and undoes the exact durable run without a fake RF link", () => {
    const result = recorded();
    const reopened = importProjectJson(exportProjectJson(result.ledger));
    expect(currentState(reopened).rfLinks).toEqual([]);
    expect(currentState(reopened).pmpEvaluations).toEqual([result.evaluation]);
    expect(stateAtRevision(reopened, 1).pmpEvaluations).toEqual([result.evaluation]);
    expect(
      currentState(revertTransaction(reopened, "pmp-1", options("undo-1", 1))).pmpEvaluations,
    ).toEqual([]);
    expect(() =>
      recordPmpEvaluation(
        reopened,
        { id: "eval-1", scenarioId: "baseline", inputs: fixture() },
        options("duplicate", 1),
      ),
    ).toThrow(/already exists/);
  });
  it("protects evidence identity and includes PMP in named-revision comparison", () => {
    const result = recorded();
    const changed = cloneJson(result.evaluation);
    changed.inputs.capacity.upstreamLimitMbps = 1;
    changed.inputChecksum = sha256Checksum(changed.inputs);
    changed.outputs = evaluatePmp(changed.inputs);
    changed.outputChecksum = sha256Checksum(changed.outputs);
    expect(() =>
      commitTransaction(
        result.ledger,
        [{ type: "put-entity", entityType: "pmpEvaluation", entity: changed }],
        options("overwrite", 1),
      ),
    ).toThrow(/immutable/);
    const marked = createNamedRevision(
      result.ledger,
      { name: "PMP reviewed", scenarioId: "baseline" },
      options("mark", 1),
    );
    const reopened = importProjectJson(exportProjectJson(marked));
    expect(listNamedRevisions(reopened)[0]!.scenarioChecksum).toBeDefined();
    expect(JSON.stringify(compareProjectRevisions(reopened, 0, 1))).toContain("pmpEvaluation");
    assertProjectLedgerIntegrity(reopened);
  });
  it("retains scientific identity after undo while allowing exact compensating restoration", () => {
    const result = recorded();
    const undone = revertTransaction(result.ledger, "pmp-1", options("undo-pmp", 1));
    const input = fixture();
    input.capacity.upstreamLimitMbps = 1;
    expect(() =>
      recordPmpEvaluation(
        undone,
        { id: "eval-1", scenarioId: "baseline", inputs: input },
        options("reuse", 2),
      ),
    ).toThrow(/already exists/);
    const restored = revertTransaction(undone, "undo-pmp", options("restore-pmp", 2));
    expect(currentState(restored).pmpEvaluations).toEqual([result.evaluation]);
    assertProjectLedgerIntegrity(restored);
  });
  it("invalidates current evidence on geometry change and refuses mismatched input coordinates", () => {
    const result = recorded();
    const state = currentState(result.ledger);
    const site = state.sites[0]!;
    const changed = commitTransaction(
      result.ledger,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...site, location: { ...site.location, latitude: 1 } },
        },
      ],
      options("move", 1),
    );
    expect(currentState(changed).pmpEvaluations![0]!.status).toBe("stale");
    assertProjectLedgerIntegrity(changed);
    const input = fixture();
    input.sector.ap.latitude = 2;
    expect(() =>
      recordPmpEvaluation(
        ledger(),
        { id: "bad", scenarioId: "baseline", inputs: input },
        options("bad", 0),
      ),
    ).toThrow(/coordinates/);
  });
  it("rejects sealed but internally inconsistent subscriber digests or aggregate totals", () => {
    const record = recorded().evaluation;
    const tampered = cloneJson(record);
    tampered.outputs.aggregate.throughputMbps += 1;
    tampered.outputChecksum = sha256Checksum(tampered.outputs);
    expect(() => pmpEvaluationSchema.parse(tampered)).toThrow();
    const wrongMode = cloneJson(record);
    wrongMode.outputs.subscribers[0]!.modeId = null;
    wrongMode.outputs.subscribers[0]!.phyRateMbps = 0;
    wrongMode.outputChecksum = sha256Checksum(wrongMode.outputs);
    expect(() => pmpEvaluationSchema.parse(wrongMode)).toThrow();
    tampered.outputs = cloneJson(record.outputs);
    tampered.outputs.subscriberSetDigest = sha256Checksum([]);
    tampered.outputChecksum = sha256Checksum(tampered.outputs);
    expect(() => pmpEvaluationSchema.parse(tampered)).toThrow();
  });
  it("clones terminal and association identities, preserves numeric results, and refuses PMP merge", () => {
    const result = recorded();
    const provenance = { method: "manual" as const, actorId: "engineer", recordedAt: NOW };
    const plan = planCloneScenario(
      currentState(result.ledger),
      { sourceScenarioId: "baseline", target: { id: "alternative", name: "Alternative" } },
      provenance,
    );
    const cloned = commitTransaction(result.ledger, plan.commands, options("clone", 1));
    const record = currentState(cloned).pmpEvaluations!.find(
      (r) => r.scenarioId === "alternative",
    )!;
    expect(record.inputs.sector.ap.siteId).toBe(plan.idMap.sites.ap);
    expect(record.inputs.associations.map((a) => a.subscriberId).sort()).toEqual(
      record.inputs.subscribers.map((s) => s.id).sort(),
    );
    expect(record.outputs.subscriberSetDigest).toBe(pmpSubscriberSetDigest(record.inputs));
    expect(record.outputs.aggregate).toEqual(result.evaluation.outputs.aggregate);
    expect(record.inputChecksum).not.toBe(result.evaluation.inputChecksum);
    assertProjectLedgerIntegrity(cloned);
    expect(previewScenarioMerge(cloned, "alternative", "baseline").conflicts).toContain(
      "PMP evaluation snapshots cannot be merged yet. Keep this alternative for review; recreate the selected sector evaluation in the destination with explicit inputs.",
    );
  });
  it("marks historical clones stale when shared equipment changed after the source snapshot", () => {
    const state = currentState(ledger());
    const provenance = { method: "manual" as const, actorId: "engineer", recordedAt: NOW };
    const equipment = {
      id: "antenna-a",
      catalogPin: {
        schemaVersion: "1.0.0" as const,
        recordType: "antenna" as const,
        recordId: "fixture-antenna",
        revision: 1,
      },
      displayName: "Original antenna",
      provenance,
    };
    state.equipment.push(equipment);
    const inputs = fixture();
    inputs.sector.ap.antennaEquipmentId = equipment.id;
    const run = recordPmpEvaluation(
      createProjectLedger(state),
      { id: "historical", scenarioId: "baseline", inputs },
      options("pmp-historical", 0),
    );
    const source = currentState(run.ledger);
    const changed = commitTransaction(
      run.ledger,
      [
        {
          type: "put-entity",
          entityType: "equipment",
          entity: { ...equipment, catalogPin: { ...equipment.catalogPin, revision: 2 } },
        },
      ],
      options("equipment-change", 1),
    );
    const plan = planCloneScenarioFromState(
      currentState(changed),
      source,
      { sourceScenarioId: "baseline", target: { id: "restored", name: "Historical alternative" } },
      provenance,
    );
    const restored = commitTransaction(changed, plan.commands, options("restore-historical", 2));
    const record = currentState(restored).pmpEvaluations!.find((r) => r.scenarioId === "restored")!;
    expect(record.status).toBe("stale");
    expect(record.outputs.aggregate).toEqual(run.evaluation.outputs.aggregate);
    assertProjectLedgerIntegrity(restored);
  });
  it("persists the maximum accepted aggregate interferer power without an output-bound mismatch", () => {
    const inputs = fixture();
    const emitter = inputs.interference.emitters[0]!;
    inputs.interference.emitters = Array.from({ length: 128 }, (_, index) => ({
      ...cloneJson(emitter),
      id: `emitter-${index}`,
      receivedPowerDbmBySubscriber: inputs.subscribers.map((s) => ({
        subscriberId: s.id,
        powerDbm: 100,
      })),
    }));
    const result = recordPmpEvaluation(
      ledger(),
      { id: "maximum-interference", scenarioId: "baseline", inputs },
      options("maximum-interference", 0),
    );
    expect(result.evaluation.outputs.subscribers[0]!.interferenceMw).toBe(1.28e12);
    expect(result.evaluation.outputs.aggregate.throughputMbps).toBe(0);
    assertProjectLedgerIntegrity(result.ledger);
  });
  it("migrates format 6 without changing historical state/checksums, then appends PMP", () => {
    const old = cloneJson(ledger()) as unknown as {
      formatVersion: number;
      transactions: unknown[];
      snapshots: { state: { pmpEvaluations?: unknown[] }; checksum: string }[];
    };
    old.formatVersion = 6;
    for (const snapshot of old.snapshots) {
      delete snapshot.state.pmpEvaluations;
      snapshot.checksum = checksum(snapshot.state);
    }
    const migrated = importProjectJson(JSON.stringify(old));
    expect(migrated.formatVersion).toBe(7);
    expect(migrated.snapshots).toEqual(old.snapshots);
    expect(currentState(migrated).pmpEvaluations).toBeUndefined();
    const appended = recordPmpEvaluation(
      migrated,
      { id: "after-upgrade", scenarioId: "baseline", inputs: fixture() },
      options("upgrade", 0),
    );
    expect(importProjectJson(exportProjectJson(appended.ledger)).snapshots[0]).toEqual(
      old.snapshots[0],
    );
  });
});
