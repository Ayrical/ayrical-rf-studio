import { readFileSync } from "node:fs";
import { CATALOG_SCHEMA_VERSION } from "@ayrical-rf/catalog-core";
import {
  type ImportPreview,
  kmlLinksImportPreview,
  kmlSitesImportPreview,
  lppLinksImportPreview,
  lppSitesImportPreview,
  previewKmlMigration,
  previewLppMigration,
} from "@ayrical-rf/import-core";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type ProjectLedger,
  type ProjectState,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  type ImportApplication,
  ImportDependencyError,
  ImportValidationError,
  importCommands,
  importLinkResolutions,
} from "../src/index.js";

/**
 * These tests encode the rule an imported RF link exists to protect: a link may assert its
 * geometry, its identity, and the engineering values its source genuinely states — and nothing
 * else. Anything the source cannot resolve is persisted as an explicitly unresolved reference,
 * so it stays distinguishable from a value that was never applicable and from one that is known.
 * A regression here would let a vendor file's silence become a plausible-looking default.
 */

const ACTOR = "user:importer";
const AT = "2026-08-11T00:00:00.000Z";

const KML_SOURCE = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <Placemark id="alpha"><name>Alpha</name><Point><coordinates>-105,40</coordinates></Point></Placemark>
  <Placemark id="bravo"><name>Bravo</name><Point><coordinates>-104,41</coordinates></Point></Placemark>
  <Placemark id="path"><name>Alpha-Bravo</name><LineString><coordinates>-105,40 -104,41</coordinates></LineString></Placemark>
</Document></kml>`;

function emptyLedger(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:link-import",
      name: "Link import",
      createdAt: "2026-08-11T00:00:00.000Z",
      actorId: ACTOR,
      scenarioId: "baseline",
    }),
  );
}

function apply(
  ledger: ProjectLedger,
  preview: ImportPreview,
  application: ImportApplication,
  transactionId: string,
): ProjectLedger {
  const commands = importCommands(
    preview,
    currentState(ledger),
    "baseline",
    application,
    { mode: "create-only" },
    ACTOR,
    AT,
  );
  return commitTransaction(ledger, commands, {
    transactionId,
    actorId: ACTOR,
    actorType: "human",
    occurredAt: AT,
    reason: "Import vendor migration records",
  });
}

function kmlPreviews(source = KML_SOURCE): { sites: ImportPreview; links: ImportPreview } {
  const migration = previewKmlMigration({ bytes: new TextEncoder().encode(source) }, "kml");
  return { sites: kmlSitesImportPreview(migration), links: kmlLinksImportPreview(migration) };
}

async function lppPreviews(): Promise<{ sites: ImportPreview; links: ImportPreview }> {
  const bytes = readFileSync(
    new URL("../../import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp", import.meta.url),
  );
  const migration = await previewLppMigration({ bytes, fileName: "synthetic.lpp" });
  return { sites: lppSitesImportPreview(migration), links: lppLinksImportPreview(migration) };
}

/** Sites first: a link resolves its endpoints against sites that already exist in the project. */
function withImportedSites(preview: ImportPreview): ProjectState {
  return currentState(apply(emptyLedger(), preview, { kind: "site" }, "tx:sites"));
}

function unresolvedPaths(link: { unresolvedInputs?: readonly { path: string }[] }): string[] {
  return (link.unresolvedInputs ?? []).map(({ path }) => path).sort();
}

describe("imported RF link application", () => {
  it("persists a KML link's geometry and identity while recording every absent RF input as unresolved", () => {
    const { sites, links } = kmlPreviews();
    const state = withImportedSites(sites);
    const commands = importCommands(
      links,
      state,
      "baseline",
      { kind: "link", linkKind: "ptp" },
      { mode: "create-only" },
      ACTOR,
      AT,
    );
    expect(commands).toHaveLength(1);
    const command = commands[0];
    if (command?.type !== "put-entity" || command.entityType !== "rfLink")
      throw new Error("Expected one RF link command");
    const link = command.entity;
    expect(link.name).toBe("Alpha-Bravo");
    const siteId = (name: string) => state.sites.find((site) => site.name === name)?.id;
    expect(link.endpointA.siteId).toBe(siteId("Alpha"));
    expect(link.endpointB.siteId).toBe(siteId("Bravo"));
    expect(link.endpointA.siteId).not.toBe(link.endpointB.siteId);
    // No engineering value is invented: the fields are absent, and each absence is named.
    expect(link.frequencyMHz).toBeUndefined();
    expect(link.channelWidthMHz).toBeUndefined();
    expect(link.endpointA.antennaHeightM).toBeUndefined();
    expect(link.endpointB.antennaHeightM).toBeUndefined();
    expect(unresolvedPaths(link)).toEqual([
      "channelWidthMHz",
      "endpointA.antennaHeightM",
      "endpointB.antennaHeightM",
      "frequencyMHz",
    ]);
    // KML never names an antenna or a radio, so those references are absent rather than
    // unresolved. Conflating the two would report a lookup the source never asked for.
    expect(unresolvedPaths(link)).not.toContain("endpointA.antennaEquipmentId");
    expect(link.endpointA.antennaEquipmentId).toBeUndefined();
    expect(link.endpointA.deviceId).toBeUndefined();
    expect(link.provenance.method).toBe("import");
  });

  it("keeps LPP values the file states and records the unresolvable ones with their source token", async () => {
    const { sites, links } = await lppPreviews();
    const state = withImportedSites(sites);
    const applied = currentState(
      apply(createProjectLedger(state), links, { kind: "link", linkKind: "ptp" }, "tx:links"),
    );
    expect(applied.rfLinks).toHaveLength(7);
    const link = applied.rfLinks[0];
    if (!link) throw new Error("Expected an imported RF link");
    // The file states an antenna height, so it is carried through as a resolved fact.
    expect(link.endpointA.antennaHeightM).toBe(15);
    expect(link.endpointB.antennaHeightM).toBe(15);
    expect(unresolvedPaths(link)).not.toContain("endpointA.antennaHeightM");
    // The file writes the Python null marker for transmit frequency; it is recorded verbatim
    // rather than parsed into a number or silently dropped.
    const frequency = link.unresolvedInputs?.find(({ path }) => path === "frequencyMHz");
    expect(frequency?.sourceValue).toContain("None");
    expect(link.frequencyMHz).toBeUndefined();
    // The antenna GUID is a synthetic reference that resolves to no catalog record.
    const antenna = link.unresolvedInputs?.find(
      ({ path }) => path === "endpointA.antennaEquipmentId",
    );
    expect(antenna?.sourceValue).toMatch(/^[0-9a-f-]{36}$/u);
    expect(link.endpointA.antennaEquipmentId).toBeUndefined();
    expect(unresolvedPaths(link)).toEqual([
      "channelWidthMHz",
      "endpointA.antennaEquipmentId",
      "endpointA.deviceId",
      "endpointB.antennaEquipmentId",
      "endpointB.deviceId",
      "frequencyMHz",
    ]);
    // The opaque vendor equipment blob is retained by digest, never interpreted into values.
    expect(link.provenance.notes).toContain("equipmentSha256");
  });

  it("binds an equipment reference only when the caller maps its exact vendor token", async () => {
    const { sites, links } = await lppPreviews();
    const state = withImportedSites(sites);
    const scenario = state.scenarios[0];
    if (!scenario) throw new Error("Expected the baseline scenario");
    state.equipment.push({
      id: "equipment:dish-1",
      catalogPin: {
        schemaVersion: CATALOG_SCHEMA_VERSION,
        recordType: "antenna",
        recordId: "catalog:dish-1",
        revision: 1,
      },
      displayName: "Reviewed 5.8 GHz dish",
      provenance: scenario.provenance,
    });
    const guid = links.records
      .flatMap((record) =>
        record.kind === "link"
          ? record.unresolvedInputs.filter(({ path }) => path === "endpointA.antennaEquipmentId")
          : [],
      )
      .map(({ sourceValue }) => sourceValue)[0];
    if (guid === undefined) throw new Error("Expected an unresolved LPP antenna GUID");
    const commands = importCommands(
      links,
      state,
      "baseline",
      { kind: "link", linkKind: "ptp", equipmentIds: { [guid]: "equipment:dish-1" } },
      { mode: "create-only" },
      ACTOR,
      AT,
    );
    const command = commands[0];
    if (command?.type !== "put-entity" || command.entityType !== "rfLink")
      throw new Error("Expected an RF link command");
    const link = command.entity;
    // Both ends of this fixture cite the same antenna GUID, so one explicit mapping binds both.
    expect(link.endpointA.antennaEquipmentId).toBe("equipment:dish-1");
    expect(link.endpointB.antennaEquipmentId).toBe("equipment:dish-1");
    // A bound reference must stop being reported as unresolved, or a resolved input would be
    // indistinguishable from an unresolved one.
    expect(unresolvedPaths(link)).not.toContain("endpointA.antennaEquipmentId");
    expect(unresolvedPaths(link)).not.toContain("endpointB.antennaEquipmentId");
    // Everything the caller did not map stays unresolved; mapping one token resolves one token.
    expect(unresolvedPaths(link)).toEqual([
      "channelWidthMHz",
      "endpointA.deviceId",
      "endpointB.deviceId",
      "frequencyMHz",
    ]);
  });

  it("refuses a mapping that points a vendor token at a record which is not an antenna", async () => {
    const { sites, links } = await lppPreviews();
    const state = withImportedSites(sites);
    const scenario = state.scenarios[0];
    if (!scenario) throw new Error("Expected the baseline scenario");
    state.equipment.push({
      id: "equipment:radio-1",
      catalogPin: {
        schemaVersion: CATALOG_SCHEMA_VERSION,
        recordType: "product",
        recordId: "catalog:radio-1",
        revision: 1,
      },
      displayName: "Reviewed radio",
      provenance: scenario.provenance,
    });
    const record = links.records[0];
    const guid =
      record?.kind === "link"
        ? record.unresolvedInputs.find(({ path }) => path === "endpointA.antennaEquipmentId")
            ?.sourceValue
        : undefined;
    if (guid === undefined) throw new Error("Expected an unresolved LPP antenna GUID");
    expect(() =>
      importCommands(
        links,
        state,
        "baseline",
        { kind: "link", linkKind: "ptp", equipmentIds: { [guid]: "equipment:radio-1" } },
        { mode: "create-only" },
        ACTOR,
        AT,
      ),
    ).toThrow(/not an antenna record/u);
  });

  it("requires an explicit link kind rather than inferring one from vendor geometry", () => {
    const { sites, links } = kmlPreviews();
    const state = withImportedSites(sites);
    expect(() =>
      importCommands(links, state, "baseline", undefined, { mode: "create-only" }, ACTOR, AT),
    ).toThrow(/explicit RF link kind/u);
  });

  it("applies nothing when one link cannot resolve its endpoints", () => {
    const { links } = kmlPreviews();
    // The sites were never imported, so the one link in this source cannot resolve. An
    // all-or-nothing import must fail rather than persist a partial topology.
    const state = currentState(emptyLedger());
    expect(() =>
      importCommands(
        links,
        state,
        "baseline",
        { kind: "link", linkKind: "ptp" },
        { mode: "create-only" },
        ACTOR,
        AT,
      ),
    ).toThrow(ImportDependencyError);
    expect(() =>
      importCommands(
        links,
        state,
        "baseline",
        { kind: "link", linkKind: "ptp" },
        { mode: "create-only" },
        ACTOR,
        AT,
      ),
    ).toThrow(/resolves to missing site/u);
    expect(state.rfLinks).toEqual([]);
  });

  it("refuses the whole link import when any line placemark has ambiguous endpoint identity", () => {
    const ambiguous = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark id="alpha"><name>Alpha</name><Point><coordinates>-105,40</coordinates></Point></Placemark>
      <Placemark id="bravo"><name>Bravo</name><Point><coordinates>-104,41</coordinates></Point></Placemark>
      <Placemark id="good"><name>Alpha-Bravo</name><LineString><coordinates>-105,40 -104,41</coordinates></LineString></Placemark>
      <Placemark id="floating"><name>Nowhere</name><LineString><coordinates>-103,39 -102,38</coordinates></LineString></Placemark>
    </Document></kml>`;
    const { sites, links } = kmlPreviews(ambiguous);
    const state = withImportedSites(sites);
    expect(links.diagnostics).toContainEqual(
      expect.objectContaining({ code: "KML_LINK_ENDPOINTS_UNRESOLVED", severity: "error" }),
    );
    // The resolvable link is not applied on its own: one unresolvable record blocks the batch.
    expect(() =>
      importCommands(
        links,
        state,
        "baseline",
        { kind: "link", linkKind: "ptp" },
        { mode: "create-only" },
        ACTOR,
        AT,
      ),
    ).toThrow(ImportValidationError);
    expect(() =>
      importCommands(
        links,
        state,
        "baseline",
        { kind: "link", linkKind: "ptp" },
        { mode: "create-only" },
        ACTOR,
        AT,
      ),
    ).toThrow(/error diagnostics/u);
  });

  it("reports what an apply will and will not resolve before the caller commits", async () => {
    const { sites, links } = await lppPreviews();
    const state = withImportedSites(sites);
    const resolutions = importLinkResolutions(links, state, "baseline", {
      kind: "link",
      linkKind: "ptp",
    });
    expect(resolutions).toHaveLength(7);
    const first = resolutions[0];
    expect(first?.issues).toEqual([]);
    expect([...(first?.endpointSiteIds ?? [])].sort()).toEqual(
      state.sites.map(({ id }) => id).sort(),
    );
    expect(first?.resolvedInputs).toEqual(["endpointA.antennaHeightM", "endpointB.antennaHeightM"]);
    expect(first?.unresolvedInputs.map(({ path }) => path)).toContain("frequencyMHz");
    // The report is derived from the same builder the apply uses, so what the preview promises
    // is exactly what lands.
    const applied = currentState(
      apply(createProjectLedger(state), links, { kind: "link", linkKind: "ptp" }, "tx:links"),
    );
    expect(applied.rfLinks[0]?.unresolvedInputs).toEqual(first?.unresolvedInputs);
  });

  it("reports the blocking issue instead of a resolution when a link cannot be applied", () => {
    const { links } = kmlPreviews();
    const resolutions = importLinkResolutions(links, currentState(emptyLedger()), "baseline", {
      kind: "link",
      linkKind: "ptp",
    });
    expect(resolutions[0]?.issues[0]).toMatch(/resolves to missing site/u);
    expect(resolutions[0]?.endpointSiteIds).toBeUndefined();
  });
});
