import { readFileSync } from "node:fs";
import { kmlSitesImportPreview, previewKmlMigration, utf8Source } from "@ayrical-rf/import-core";
import { importCommands } from "@ayrical-rf/import-project";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type ProjectState,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { exportProjectKml } from "../src/index.js";

/**
 * Field engineers hand plans to Google Earth as KML, and agents are told they can round-trip a
 * customer's LINKPlanner KML: import it, then export it back. The MCP and CLI refuse any KML
 * export that the shared importer cannot reopen, so a project built from a synthetic LINKPlanner file
 * must export to KML that reopens cleanly. LINKPlanner repeats each endpoint site inside every
 * link folder, so the project holds several distinct sites with the same name (#532).
 */

const ACTOR = "user:kml-round-trip";
const AT = "2026-09-27T00:00:00.000Z";

function projectFromLinkPlannerKml(): ProjectState {
  const content = readFileSync(
    new URL("../../import-core/test/fixtures/linkplanner-6.4.2-google-earth.kml", import.meta.url),
    "utf8",
  );
  const preview = kmlSitesImportPreview(previewKmlMigration(utf8Source(content), "kml"));
  const ledger = createProjectLedger(
    createEmptyProject({
      projectId: "project:kml-round-trip",
      name: "LINKPlanner KML round trip",
      createdAt: AT,
      actorId: ACTOR,
      scenarioId: "baseline",
    }),
  );
  const state = currentState(ledger);
  const commands = importCommands(
    preview,
    state,
    "baseline",
    { kind: "site" },
    { mode: "create-only" },
    ACTOR,
    AT,
  );
  return currentState(
    commitTransaction(ledger, commands, {
      transactionId: "tx:linkplanner-kml-sites",
      actorId: ACTOR,
      actorType: "human",
      occurredAt: AT,
      reason: "Import LINKPlanner Google Earth sites",
    }),
  );
}

describe("KML round trip of an imported LINKPlanner Google Earth file", () => {
  const state = projectFromLinkPlannerKml();

  it("imports same-named LINKPlanner sites as distinct project sites", () => {
    const names = state.sites.map(({ name }) => name);
    expect(new Set(names).size).toBeLessThan(names.length);
  });

  for (const securityProfile of ["customer", "internal"] as const) {
    it(`re-exports every site as KML the importer reopens without ambiguity (${securityProfile})`, () => {
      const artifact = exportProjectKml(state, { securityProfile, validationMode: "strict" });
      const reopened = previewKmlMigration(utf8Source(artifact.content), "kml");

      expect(reopened.diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
      expect(reopened.accepted).toBe(true);
      expect(reopened.points.map(({ name }) => name).sort()).toEqual(
        state.sites.map(({ name }) => name).sort(),
      );
      // Placemark ids are export-local keys; project record ids stay out of customer files.
      if (securityProfile === "customer")
        for (const site of state.sites) expect(artifact.content).not.toContain(site.id);
    });
  }
});
