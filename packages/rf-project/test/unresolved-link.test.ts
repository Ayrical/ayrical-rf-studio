import {
  createEmptyProject,
  createProjectLedger,
  currentState,
  type ProjectLedger,
  type Provenance,
  rfLinkSchema,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  calculateStoredLinkFspl,
  missingInputsFromLink,
  type RfRecordTransactionOptions,
  STORED_LINK_FSPL_MODEL,
} from "../src/index.js";

/**
 * A link imported from a vendor file can carry unresolved engineering inputs. Every model run
 * over such a link must fail closed with those inputs named: computing with a default and
 * presenting the number as engineering output is the failure this whole path exists to prevent.
 */

const NOW = "2026-08-11T00:00:00.000Z";
const provenance: Provenance = { method: "import", actorId: "user:importer", recordedAt: NOW };

const options: RfRecordTransactionOptions = {
  transactionId: "tx:calculate",
  expectedRevision: 0,
  occurredAt: NOW,
  reason: "Attempt FSPL over an imported link",
  actorId: "agent:rf-planner",
  actorType: "agent",
};

function importedLinkLedger(): ProjectLedger {
  const state = createEmptyProject({
    projectId: "project:imported",
    name: "Imported plan",
    createdAt: NOW,
    actorId: provenance.actorId,
  });
  state.sites.push(
    {
      id: "site:a",
      scenarioId: "baseline",
      name: "Alpha",
      location: { latitude: 35, longitude: -106 },
      tags: ["planned"],
      provenance,
    },
    {
      id: "site:b",
      scenarioId: "baseline",
      name: "Bravo",
      location: { latitude: 35.1, longitude: -106.1 },
      tags: ["planned"],
      provenance,
    },
  );
  state.rfLinks.push(
    rfLinkSchema.parse({
      id: "link:ab",
      scenarioId: "baseline",
      name: "Alpha to Bravo",
      kind: "ptp",
      endpointA: { siteId: "site:a" },
      endpointB: { siteId: "site:b" },
      state: "proposed",
      unresolvedInputs: [
        { path: "frequencyMHz", reason: "KML line geometry states no operating frequency." },
        { path: "channelWidthMHz", reason: "KML line geometry states no channel width." },
        {
          path: "endpointA.antennaHeightM",
          reason: "KML line geometry states no antenna centreline height for this end.",
        },
        {
          path: "endpointB.antennaHeightM",
          reason: "KML line geometry states no antenna centreline height for this end.",
        },
      ],
      provenance,
    }),
  );
  return createProjectLedger(state);
}

describe("RF calculations over a link with unresolved inputs", () => {
  it("blocks the FSPL model and names the missing inputs instead of assuming a frequency", () => {
    const result = calculateStoredLinkFspl(
      importedLinkLedger(),
      { rfLinkId: "link:ab", designId: "design:ab:1", calculationId: "calculation:fspl:1" },
      options,
    );
    const calculation = result.calculations[0];
    expect(calculation?.status).toBe("blocked");
    expect(calculation?.outputs).toBeUndefined();
    expect(calculation?.calculatedAt).toBeUndefined();
    expect(calculation?.missingInputs.map(({ path }) => path)).toContain("path.frequencyMHz");
    expect(calculation?.missingInputs.every(({ requiredBy }) => requiredBy.length > 0)).toBe(true);
    // The durable design records the same gap, so the blockage is auditable from either record.
    expect(result.design.status).toBe("incomplete");
    expect(result.design.path.frequencyMHz).toBeUndefined();
    expect(result.design.missingInputs.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        "path.frequencyMHz",
        "path.channelWidthMHz",
        "endpointA.antenna.heightAglM",
        "endpointB.antenna.heightAglM",
      ]),
    );
    // Nothing was computed, but the attempt itself is durable evidence that it was refused.
    expect(currentState(result.ledger).rfCalculations).toHaveLength(1);
  });

  it("carries the unresolved reason and source token into the missing-input explanation", () => {
    const state = currentState(importedLinkLedger());
    const link = state.rfLinks[0];
    if (!link) throw new Error("Expected the imported link");
    const withSourceValue = {
      ...link,
      unresolvedInputs: [
        {
          path: "frequencyMHz" as const,
          reason: "LINKPlanner states no single usable transmit frequency for this link.",
          sourceValue: "local=None | remote=None",
        },
      ],
    };
    const missing = missingInputsFromLink(withSourceValue);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.path).toBe("path.frequencyMHz");
    expect(missing[0]?.requiredBy).toContain(STORED_LINK_FSPL_MODEL.id);
    // An engineer reading the blocked calculation can see both why it is missing and exactly
    // what the vendor file said, without opening the source again.
    expect(missing[0]?.reason).toContain("LINKPlanner states no single usable transmit frequency");
    expect(missing[0]?.reason).toContain("local=None | remote=None");
  });
});
