import type { RfCalculationRecord } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { createDemoProjectView } from "../test/demoProject";
import { deriveLinkConfidence, latestRfCalculation } from "./linkConfidence";

function demoLink() {
  const view = createDemoProjectView();
  if (!view.link) throw new Error("Expected demo link");
  return view.link;
}

function calculation(overrides: Partial<RfCalculationRecord>): RfCalculationRecord {
  return {
    id: "calculation:test",
    recordVersion: 2,
    scenarioId: "baseline",
    rfLinkId: demoLink().id,
    designId: "design:test",
    designRevision: 1,
    dependencyFingerprint: `sha256:${"a".repeat(64)}`,
    model: {
      id: "free-space-path-loss",
      version: "1.0.0",
      implementation: "test",
    },
    status: "complete",
    inputs: {},
    inputChecksum: `sha256:${"b".repeat(64)}`,
    missingInputs: [],
    warnings: [],
    references: [],
    calculatedAt: "2026-07-14T18:00:00.000Z",
    provenance: {
      method: "derived",
      actorId: "user:test",
      recordedAt: "2026-07-14T18:00:00.000Z",
    },
    ...overrides,
  };
}

describe("deriveLinkConfidence", () => {
  it("stays preliminary when no durable result supports stronger confidence", () => {
    const confidence = deriveLinkConfidence(demoLink(), []);

    expect(confidence.level).toBe("preliminary");
    expect(confidence.severity).toBe("neutral");
    expect(confidence.canRecalculate).toBe(false);
    expect(confidence.checklist.find((row) => row.key === "fspl")?.state).toBe("not-evaluated");
    expect(confidence.summary).toBe("1 of 4 verified");
  });

  it("names the recorded spherical model and assumptions instead of claiming WGS-84 precision", () => {
    const confidence = deriveLinkConfidence(demoLink(), []);
    const detail = confidence.checklist.find((row) => row.key === "geodesic")?.detail;

    expect(detail).toContain("spherical-haversine");
    expect(detail).toContain("Spherical Earth with radius");
    expect(detail).not.toContain("WGS-84 geodesic");
  });

  it("reports recorded confidence only from a complete current FSPL result", () => {
    const link = demoLink();
    const confidence = deriveLinkConfidence(link, [
      calculation({ rfLinkId: link.id, status: "complete" }),
    ]);

    expect(confidence.level).toBe("recorded");
    expect(confidence.severity).toBe("ok");
    expect(confidence.headline).toMatch(/free-space path loss recorded/i);
    expect(confidence.detail).not.toMatch(/line of sight|LOS clear|terrain verified/i);
  });

  it("uses ledger order so a successful retry supersedes failed or stale model history", () => {
    const link = demoLink();
    const stale = calculation({
      id: "c:stale",
      rfLinkId: link.id,
      status: "stale",
      calculatedAt: "2026-07-15T18:00:00.000Z",
      stalenessReason: "Old inputs no longer match.",
    });
    const complete = calculation({
      id: "c:complete",
      rfLinkId: link.id,
      status: "complete",
      calculatedAt: "2026-07-14T18:00:00.000Z",
    });
    const confidence = deriveLinkConfidence(
      link,
      [stale, complete],
      new Map([
        [stale.id, 1],
        [complete.id, 2],
      ]),
    );

    expect(confidence.level).toBe("recorded");
    expect(confidence.severity).toBe("ok");
    expect(confidence.canRecalculate).toBe(false);
    expect(confidence.checklist.find((row) => row.key === "currency")?.state).toBe("satisfied");
  });

  // Cross-module contract: scenarioCompare's latestCalculation delegates here rather than
  // sorting locally. A client-supplied timestamp can precede the ledger commit that
  // superseded it, so an independent timestamp-first sort would surface one calculation in
  // the compare workbench and a different one in the inspector for the same link.
  it("prefers ledger commit order over an earlier-timestamped superseding record", () => {
    const superseded = calculation({
      id: "calculation:superseded",
      calculatedAt: "2026-07-28T12:00:00.000Z",
    });
    const superseding = calculation({
      id: "calculation:superseding",
      calculatedAt: "2026-07-28T11:00:00.000Z",
    });
    const commitOrder = new Map([
      ["calculation:superseded", 1],
      ["calculation:superseding", 2],
    ]);

    expect(latestRfCalculation([superseded, superseding], commitOrder)?.id).toBe(
      "calculation:superseding",
    );
  });

  it("falls back to timestamps when ledger commit order is unavailable", () => {
    const link = demoLink();
    const stale = calculation({
      id: "c:stale",
      rfLinkId: link.id,
      status: "stale",
      calculatedAt: "2026-07-14T18:00:00.000Z",
    });
    const complete = calculation({
      id: "c:complete",
      rfLinkId: link.id,
      status: "complete",
      calculatedAt: "2026-07-15T18:00:00.000Z",
    });

    expect(deriveLinkConfidence(link, [complete, stale]).level).toBe("recorded");
  });

  it("keeps the current stale attempt fail-closed over superseded complete history", () => {
    const link = demoLink();
    const complete = calculation({ id: "c:complete", rfLinkId: link.id, status: "complete" });
    const stale = calculation({
      id: "c:stale",
      rfLinkId: link.id,
      status: "stale",
      stalenessReason: "RF inputs changed after the recorded calculation.",
    });
    const confidence = deriveLinkConfidence(
      link,
      [complete, stale],
      new Map([
        [complete.id, 1],
        [stale.id, 2],
      ]),
    );

    expect(confidence.level).toBe("stale");
    expect(confidence.severity).toBe("stale");
    expect(confidence.canRecalculate).toBe(true);
    expect(confidence.headline).toBe("Results need updating");
    expect(confidence.detail).toBe(
      "The link changed after these results were calculated. Recalculate before using them.",
    );
    expect(confidence.checklist.find((row) => row.key === "currency")?.state).toBe("contradicted");
  });

  it("applies fail-closed precedence across each model's current attempt", () => {
    const link = demoLink();
    const completeFspl = calculation({
      id: "c:fspl:complete",
      rfLinkId: link.id,
      status: "complete",
    });
    const failedItm = calculation({
      id: "c:itm:failed",
      rfLinkId: link.id,
      model: {
        id: "ntia-itm-point-to-point",
        version: "test",
        implementation: "test",
      },
      status: "failed",
      failure: { code: "ITM_NATIVE_COMMAND_FAILED", message: "Native ITM crashed." },
    });
    const confidence = deriveLinkConfidence(
      link,
      [completeFspl, failedItm],
      new Map([
        [completeFspl.id, 1],
        [failedItm.id, 2],
      ]),
    );

    expect(confidence.level).toBe("failed");
    expect(confidence.severity).toBe("danger");
    expect(confidence.failureCode).toBe("ITM_NATIVE_COMMAND_FAILED");
    expect(confidence.failureMessage).toBe("Native ITM crashed.");
  });

  it("ignores other links so unrelated evidence cannot raise confidence", () => {
    const link = demoLink();
    const confidence = deriveLinkConfidence(link, [
      calculation({ id: "c:other", rfLinkId: "link:somewhere-else", status: "complete" }),
    ]);

    expect(confidence.level).toBe("preliminary");
  });
});
