import {
  commitTransaction,
  currentSnapshot,
  currentState,
  type ProjectLedger,
  type RfEndpointChainInput,
} from "@ayrical-rf/project-core";
import {
  createRfDesignRecord,
  type RfModelAttempt,
  recordRfModelCalculation,
} from "@ayrical-rf/rf-project";
import { describe, expect, it } from "vitest";
import { createDemoLedger } from "../test/demoSeed";
import { deriveLinkConfidence } from "./linkConfidence";
import { createProjectView } from "./projectView";

function options(ledger: ProjectLedger, id: string, time = "2026-09-04T10:00:00Z") {
  return {
    transactionId: id,
    expectedRevision: currentSnapshot(ledger).revision,
    actorId: "synthetic-review",
    actorType: "agent" as const,
    occurredAt: time,
    reason: "Synthetic RF review evidence",
  };
}

type ChainLosses = Pick<
  RfEndpointChainInput,
  "feederLossDb" | "connectorLossDb" | "miscellaneousLossDb"
>;

function designLedger(endpointALosses: ChainLosses = {}, endpointBLosses: ChainLosses = {}) {
  const ledger = createDemoLedger();
  return createRfDesignRecord(
    ledger,
    {
      id: "review-design",
      scenarioId: "baseline",
      rfLinkId: "link-lookout-north",
      name: "Review budget",
      status: "ready",
      endpointA: { radio: { txPowerDbm: 20 }, antenna: { gainDbi: 30 }, ...endpointALosses },
      endpointB: { radio: {}, antenna: { gainDbi: 30 }, ...endpointBLosses },
      path: {},
      requestedModels: ["scalar-link-budget"],
      missingInputs: [],
      references: [],
    },
    options(ledger, "create-review-design"),
  ).ledger;
}

function record(
  ledger: ProjectLedger,
  id: string,
  attempt?: RfModelAttempt,
  tx = 20,
  time?: string,
) {
  return recordRfModelCalculation(
    ledger,
    {
      calculationId: id,
      designId: "review-design",
      model: {
        id: "scalar-link-budget",
        version: "1.0.0",
        implementation: "synthetic test fixture",
      },
      inputs: {
        transmitPowerDbm: tx,
        transmitterAntennaGainDbi: 30,
        receiverAntennaGainDbi: 30,
        pathLossDb: 120,
        transmitterCableLossDb: 1,
        receiverCableLossDb: 1,
        transmitterMiscellaneousLossDb: 0,
        receiverMiscellaneousLossDb: 0,
        ...(attempt?.status === "partial" ? {} : { receiverSensitivityDbm: -70 }),
      },
      // Independent arithmetic: 20+30+30-120-1-1=-42 dBm; -42-(-70)=28 dB.
      attempt: attempt ?? {
        status: "complete",
        outputs: { receivedPowerDbm: -42, fadeMarginDb: 28 },
      },
    },
    options(ledger, `record-${id}`, time),
  ).ledger;
}

describe("recorded scalar budget in human review", () => {
  it("shows the agent's exact current scalar result while leaving availability/capacity unmodeled", () => {
    const ledger = record(designLedger(), "budget");
    expect(createProjectView(ledger).link).toMatchObject({
      receiveLevelDbm: -42,
      fadeMarginDb: 28,
      availability: null,
      capacityMbps: null,
      status: "draft",
      scalarBudgetEvidence: { id: "budget", inputs: { pathLossDb: 120 } },
    });
  });

  it("preserves received power when sensitivity is missing without inventing a fade margin", () => {
    const ledger = record(designLedger(), "partial", {
      status: "partial",
      outputs: { receivedPowerDbm: -42, fadeMarginDb: null },
      missingInputs: [
        {
          path: "inputs.receiverSensitivityDbm",
          reason: "Not supplied",
          requiredBy: ["scalar-link-budget:fade-margin"],
        },
      ],
    });
    expect(createProjectView(ledger).link).toMatchObject({
      receiveLevelDbm: -42,
      fadeMarginDb: null,
    });
  });

  it("marks an accepted partial received-power record current without implying a fade margin", () => {
    const ledger = record(designLedger(), "partial-current", {
      status: "partial",
      outputs: { receivedPowerDbm: -42, fadeMarginDb: null },
      missingInputs: [
        {
          path: "inputs.receiverSensitivityDbm",
          reason: "Not supplied",
          requiredBy: ["scalar-link-budget:fade-margin"],
        },
      ],
    });
    const link = createProjectView(ledger).link;
    if (!link) throw new Error("Fixture link missing");
    const confidence = deriveLinkConfidence(link, currentState(ledger).rfCalculations);
    expect(confidence.checklist.find(({ key }) => key === "currency")).toMatchObject({
      state: "satisfied",
      detail: "Recorded inputs still match the current link",
    });
    expect(confidence.checklist.find(({ key }) => key === "rf-chain")?.state).toBe("not-evaluated");
    expect(link.fadeMarginDb).toBeNull();
  });

  it.each([
    "a",
    "b",
  ] as const)("rejects scalar losses below explicit design losses at endpoint %s", (endpoint) => {
    const losses = { miscellaneousLossDb: 7 };
    const ledger = record(
      designLedger(endpoint === "a" ? losses : {}, endpoint === "b" ? losses : {}),
      "contradictory-loss",
    );
    expect(createProjectView(ledger).link).toMatchObject({
      receiveLevelDbm: null,
      fadeMarginDb: null,
    });
  });

  it("requires matching totals when every design loss is explicit, without guessing connector allocation", () => {
    const matching = record(
      designLedger({ feederLossDb: 0.5, connectorLossDb: 0.5, miscellaneousLossDb: 0 }),
      "matching-loss",
    );
    expect(createProjectView(matching).link?.receiveLevelDbm).toBe(-42);
    const contradictory = record(
      designLedger({ feederLossDb: 0, connectorLossDb: 0, miscellaneousLossDb: 0 }),
      "extra-loss",
    );
    expect(createProjectView(contradictory).link?.receiveLevelDbm).toBeNull();
    const partial = record(designLedger({ feederLossDb: 0 }), "unknown-loss");
    expect(createProjectView(partial).link?.receiveLevelDbm).toBe(-42);
  });

  it("withdraws numbers after a link input changes", () => {
    let ledger = record(designLedger(), "budget");
    const link = currentState(ledger).rfLinks[0];
    if (!link) throw new Error("Fixture link missing");
    ledger = commitTransaction(
      ledger,
      [{ type: "put-entity", entityType: "rfLink", entity: { ...link, txPowerDbm: 19 } }],
      options(ledger, "change-power"),
    );
    expect(createProjectView(ledger).link).toMatchObject({
      receiveLevelDbm: null,
      fadeMarginDb: null,
    });
  });

  it("does not revive an older success after a later failed attempt with an earlier client timestamp", () => {
    let ledger = record(designLedger(), "success");
    ledger = record(
      ledger,
      "failed",
      { status: "failed", failure: { code: "invalid", message: "Synthetic failed retry" } },
      20,
      "2026-09-04T09:00:00Z",
    );
    expect(createProjectView(ledger).link).toMatchObject({
      receiveLevelDbm: null,
      fadeMarginDb: null,
    });
  });

  it("rejects a nominally current record whose explicit power contradicts the visible link", () => {
    const ledger = record(designLedger(), "contradictory", undefined, 30);
    expect(createProjectView(ledger).link).toMatchObject({
      receiveLevelDbm: null,
      fadeMarginDb: null,
    });
  });
});
