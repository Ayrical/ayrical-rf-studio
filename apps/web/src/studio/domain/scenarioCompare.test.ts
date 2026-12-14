import {
  currentSnapshot,
  currentState,
  type ProjectCommand,
  type ProjectLedger,
  type Provenance,
  planCloneScenario,
  planCreateScenario,
  projectScenario,
  type RfLink,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { createDemoLedger } from "../test/demoProject";
import { buildScenarioComparison } from "./scenarioCompare";
import { siteCodeFromTags } from "./siteCode";
import { commitTopologyCommands } from "./topologyEditor";

const PROVENANCE: Provenance = {
  method: "manual",
  actorId: "user:local",
  recordedAt: "2026-07-20T12:00:00.000Z",
};

/** Clones the demo baseline into a new scenario (records are not inherited — ids re-mint). */
function cloneBaseline(
  ledger: ProjectLedger,
  targetId: string,
  name: string,
): { ledger: ProjectLedger; clonedLink: RfLink } {
  const state = currentSnapshot(ledger).state;
  const plan = planCloneScenario(
    state,
    { sourceScenarioId: "baseline", target: { id: targetId, name } },
    PROVENANCE,
  );
  const { ledger: next } = commitTopologyCommands(
    ledger,
    plan.commands,
    currentSnapshot(ledger).revision,
    `Clone scenario ${name}`,
    "2026-07-20T12:00:00.000Z",
  );
  const clonedLink = projectScenario(currentState(next), targetId).state.rfLinks[0];
  if (!clonedLink) throw new Error("Expected the clone to own an RF link");
  return { ledger: next, clonedLink };
}

/**
 * Two independently created scenarios — no clone lineage between them — where the right one holds
 * two sites sharing the left one's site name. Identity can only fall back to the natural key, and
 * that key resolves to two candidates on one side.
 */
function twoManualScenarios(): ProjectLedger {
  const base = createDemoLedger();
  const state = currentSnapshot(base).state;
  const site = (id: string, scenarioId: string): ProjectCommand => ({
    type: "put-entity",
    entityType: "site",
    entity: {
      id,
      scenarioId,
      name: "Ridge",
      location: { latitude: 39.7, longitude: -104.9 },
      tags: [],
      provenance: PROVENANCE,
    },
  });
  return commitTopologyCommands(
    base,
    [
      ...planCreateScenario(state, { id: "scenario:left", name: "Left" }, PROVENANCE),
      ...planCreateScenario(state, { id: "scenario:right", name: "Right" }, PROVENANCE),
      site("site:left-ridge", "scenario:left"),
      site("site:right-ridge-a", "scenario:right"),
      site("site:right-ridge-b", "scenario:right"),
    ],
    currentSnapshot(base).revision,
    "Create two manual scenarios",
    "2026-07-20T12:10:00.000Z",
  ).ledger;
}

function putRfLink(ledger: ProjectLedger, link: RfLink): ProjectLedger {
  return commitTopologyCommands(
    ledger,
    [{ type: "put-entity", entityType: "rfLink", entity: link }],
    currentSnapshot(ledger).revision,
    "Adjust RF link",
    "2026-07-20T12:05:00.000Z",
  ).ledger;
}

describe("buildScenarioComparison", () => {
  it("keeps parallel links on the same endpoint pair as distinct rows", () => {
    // A backup link between the same two sites is valid; the endpoint pair alone must not
    // collapse it into the primary link (which would hide a divergence as "identical").
    const base = createDemoLedger();
    const primary = currentSnapshot(base).state.rfLinks[0] as RfLink;
    const withParallel = putRfLink(base, {
      ...primary,
      id: "rf-link:backup",
      name: "Backup path",
    });
    const { ledger } = cloneBaseline(withParallel, "scenario:copy", "Copy");
    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:copy");

    expect(comparison.linkRows).toHaveLength(2);
    const names = comparison.linkRows.map((row) => row.linkName).sort();
    expect(names).toEqual(["Backup path", primary.name].sort());
    for (const row of comparison.linkRows) expect(row.presence).toBe("both");
  });

  it("matches links across scenarios by endpoint pair despite re-minted clone ids", () => {
    const { ledger } = cloneBaseline(createDemoLedger(), "scenario:copy", "Copy");
    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:copy");

    expect(comparison.left.id).toBe("baseline");
    expect(comparison.right.id).toBe("scenario:copy");
    expect(comparison.linkRows.length).toBeGreaterThan(0);
    for (const row of comparison.linkRows) {
      // The clone re-mints every id, so id-matching would fail here — the endpoint-pair
      // key is what makes the two sides line up. Every link must appear on both sides.
      expect(row.presence).toBe("both");
      expect(row.endpointLabel).toContain("↔");
      expect(row.deltas.distanceMeters).toBeCloseTo(0, 6);
      expect(row.deltas.frequencyGhz).toBeCloseTo(0, 9);
    }
    // An identical clone shows no topology drift.
    expect(comparison.topologyDiff.links.added).toHaveLength(0);
    expect(comparison.topologyDiff.links.removed).toHaveLength(0);
    expect(comparison.topologyDiff.links.modified).toHaveLength(0);
    expect(comparison.topologyDiff.sites.added).toHaveLength(0);
    expect(comparison.topologyDiff.sites.removed).toHaveLength(0);
  });

  it("uses deterministic clone lineage when sites have no display-code tags", () => {
    const base = createDemoLedger();
    const state = currentState(base);
    const withoutCodes = commitTopologyCommands(
      base,
      state.sites.map((site) => ({
        type: "put-entity" as const,
        entityType: "site" as const,
        entity: {
          ...site,
          tags: site.tags.filter((tag) => siteCodeFromTags([tag]) === undefined),
        },
      })),
      currentSnapshot(base).revision,
      "Remove display codes",
      "2026-07-20T11:59:00.000Z",
    ).ledger;
    const { ledger } = cloneBaseline(withoutCodes, "scenario:untagged-copy", "Untagged copy");
    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:untagged-copy");

    expect(comparison.topologyDiff.sites.added).toEqual([]);
    expect(comparison.topologyDiff.sites.removed).toEqual([]);
    expect(comparison.topologyDiff.links.added).toEqual([]);
    expect(comparison.topologyDiff.links.removed).toEqual([]);
    expect(comparison.linkRows.every(({ presence }) => presence === "both")).toBe(true);
    expect(comparison.linkRows[0]?.endpointLabel).toContain("Lookout Mountain");
    expect(comparison.linkRows[0]?.endpointLabel).toContain("North Ridge POP");
    expect(comparison.linkRows[0]?.endpointLabel).not.toContain("site-");
  });

  it("never fabricates a calculation: an unrecorded link reads as no recorded figure", () => {
    const { ledger } = cloneBaseline(createDemoLedger(), "scenario:copy", "Copy");
    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:copy");
    // The demo seeds no durable RF calculations, so both sides are honestly empty.
    for (const row of comparison.linkRows) {
      expect(row.left?.freeSpace).toBeNull();
      expect(row.right?.freeSpace).toBeNull();
      expect(row.deltas.freeSpacePathLossDb).toBeNull();
    }
  });

  it("surfaces a real frequency delta and marks the link modified when the clone diverges", () => {
    const { ledger: cloned, clonedLink } = cloneBaseline(
      createDemoLedger(),
      "scenario:copy",
      "Copy",
    );
    // Retune the cloned link — same endpoints, higher band.
    const ledger = putRfLink(cloned, { ...clonedLink, frequencyMHz: 12_000 });
    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:copy");

    const row = comparison.linkRows[0];
    if (!row) throw new Error("Expected a matched link row");
    expect(row.presence).toBe("both");
    // 12000 MHz vs the demo's 11175 MHz → +0.825 GHz on the right.
    expect(row.deltas.frequencyGhz).toBeCloseTo(0.825, 6);
    expect(comparison.topologyDiff.links.modified.length).toBeGreaterThan(0);
  });

  it("reports a link dropped from one scenario as one-sided", () => {
    const { ledger: cloned, clonedLink } = cloneBaseline(
      createDemoLedger(),
      "scenario:copy",
      "Copy",
    );
    // Delete the link from the clone: it now exists only in the baseline.
    const ledger = commitTopologyCommands(
      cloned,
      [{ type: "delete-entity", entityType: "rfLink", entityId: clonedLink.id }],
      currentSnapshot(cloned).revision,
      "Remove RF link",
      "2026-07-20T12:06:00.000Z",
    ).ledger;
    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:copy");

    const row = comparison.linkRows.find((candidate) => candidate.presence === "left-only");
    expect(row).toBeDefined();
    expect(row?.right).toBeNull();
    expect(comparison.topologyDiff.links.removed.length).toBeGreaterThan(0);
  });

  it("reports indistinguishable records as ambiguous instead of dropping one of them (#165)", () => {
    // The workbench used to key its diff by name into a plain Map, so a second record with the
    // same name silently overwrote the first: two sites became one and the diff read "identical".
    // Identity now comes from the domain, which lists every candidate rather than choosing.
    const ledger = twoManualScenarios();

    const comparison = buildScenarioComparison(ledger, "scenario:left", "scenario:right");

    expect(comparison.recordCounts.ambiguous).toBe(1);
    const ambiguous = comparison.ambiguous[0];
    if (!ambiguous) throw new Error("Expected the duplicate name to be reported as ambiguous");
    expect(ambiguous.recordType).toBe("site");
    expect(ambiguous.label).toBe("Ridge");
    expect(ambiguous.leftIds).toEqual(["site:left-ridge"]);
    // Both right-hand candidates are listed; neither is discarded.
    expect([...ambiguous.rightIds].sort()).toEqual(["site:right-ridge-a", "site:right-ridge-b"]);
    expect(ambiguous.reason).toContain("natural key");
    // And the unresolved record is not quietly counted as matched, added, removed or modified.
    expect(comparison.topologyDiff.sites).toEqual({ added: [], removed: [], modified: [] });
  });

  it("carries the domain's identity and truncation statement to the surface", () => {
    // The comparison is only trustworthy if the surface can say how identity was decided and
    // whether anything was left out; inventing that sentence locally would let the two drift.
    const { ledger } = cloneBaseline(createDemoLedger(), "scenario:copy", "Copy");

    const comparison = buildScenarioComparison(ledger, "baseline", "scenario:copy");

    expect(comparison.limitation).toContain("clone lineage");
    expect(comparison.limitation).toContain("ambiguous");
    expect(comparison.truncated).toBe(false);
    expect(comparison.recordCounts.matched).toBeGreaterThan(0);
  });
});
