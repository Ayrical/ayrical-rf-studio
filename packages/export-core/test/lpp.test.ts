import { readFileSync } from "node:fs";
import {
  type LppMigrationPreview,
  loadSqlWasmBase64,
  previewLppMigration,
} from "@ayrical-rf/import-core";
import { PROJECT_SCHEMA_VERSION, type ProjectState } from "@ayrical-rf/project-core";
import seekBzip from "seek-bzip";
import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { exportProjectLpp, LPP_WRITER_VERSION } from "../src/index.js";

const TABLES = [
  "access_points",
  "antenna_gains",
  "antennas",
  "channel_plans",
  "channels",
  "custom_fields",
  "customer_info",
  "ends",
  "expression_groups",
  "expressions",
  "hubs",
  "icons",
  "links",
  "mesh_links",
  "places",
  "pmp_estimates",
  "pmp_templates",
  "profiles",
  "project",
  "ptp_estimates",
  "rules",
  "save_log",
  "subscriber_items",
  "subscriber_places",
  "subscriber_variants",
  "subscribers",
  "switch_estimates",
  "wifi_estimates",
] as const;

async function wasmBytes(): Promise<Uint8Array> {
  const binary = atob(await loadSqlWasmBase64());
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function bunzip(bytes: Uint8Array): Uint8Array {
  const decoded = seekBzip.decode(bytes);
  if (decoded === undefined) throw new Error("bzip2 decode produced no output");
  return decoded;
}

async function database(bytes: Uint8Array): Promise<Database> {
  const sql = await initSqlJs({ wasmBinary: (await wasmBytes()).buffer as ArrayBuffer });
  return new sql.Database(bunzip(bytes));
}

function fixture(): Uint8Array {
  return readFileSync(
    new URL("../../import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp", import.meta.url),
  );
}

function canonicalRecords(migration: LppMigrationPreview) {
  return {
    metadata: migration.metadata,
    places: migration.places
      .map(({ databaseId: _databaseId, ...place }) => place)
      .sort((a, b) => a.externalKey.localeCompare(b.externalKey)),
    links: migration.links
      .map(({ databaseId: _databaseId, ends, ...link }) => ({
        ...link,
        ends: ends.map(({ databaseId: _endId, placeDatabaseId: _placeId, ...end }) => end),
      }))
      .sort((a, b) => a.externalKey.localeCompare(b.externalKey)),
  };
}

function state(): ProjectState {
  const provenance = {
    method: "manual" as const,
    actorId: "test",
    recordedAt: "2026-08-04T00:00:00.000Z",
  };
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    project: {
      id: "project:lpp",
      name: "LPP test",
      lifecycleState: "proposed",
      createdAt: provenance.recordedAt,
      updatedAt: provenance.recordedAt,
      tags: [],
    },
    scenarios: [{ id: "scenario:lpp", name: "Base", state: "draft", provenance }],
    sites: [
      {
        id: "site:b",
        scenarioId: "scenario:lpp",
        name: "Bravo",
        location: { latitude: 40, longitude: -104 },
        structureHeightM: 30,
        tags: [],
        provenance,
      },
      {
        id: "site:a",
        scenarioId: "scenario:lpp",
        name: "Alpha",
        location: { latitude: 39, longitude: -105, altitudeM: 1700 },
        structureHeightM: 20,
        groundElevationM: 1680,
        tags: [],
        provenance,
      },
    ],
    equipment: [],
    devices: [],
    interfaces: [],
    ipPrefixes: [],
    ipAddresses: [],
    rfLinks: [
      {
        id: "link:one",
        scenarioId: "scenario:lpp",
        name: "Alpha - Bravo",
        kind: "licensed-microwave",
        endpointA: { siteId: "site:a", antennaHeightM: 20 },
        endpointB: { siteId: "site:b", antennaHeightM: 30 },
        frequencyMHz: 11_175,
        channelWidthMHz: 40,
        state: "proposed",
        provenance,
      },
    ],
    rfDesigns: [],
    rfCalculations: [],
    attachments: [],
  };
}

describe("native LINKPlanner LPP export", () => {
  it("writes a deterministic 28-table bzip2 SQLite project with string attrs", async () => {
    const first = await exportProjectLpp(state());
    const reordered = state();
    reordered.sites.reverse();
    const second = await exportProjectLpp(reordered);
    expect(first.content).toEqual(second.content);
    expect(new TextDecoder().decode(first.content.slice(0, 3))).toBe("BZh");
    expect(LPP_WRITER_VERSION).toBe("lpp-3.1-writer@1.0.0");

    const db = await database(first.content);
    try {
      const result = db.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
      expect(result[0]?.values.flat()).toEqual(TABLES);
      // LINKPlanner Web rejects files missing these (verified live, issue #84):
      const indexes = db.exec(
        "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY name",
      );
      expect(indexes[0]?.values.flat()).toEqual([
        "idx_aps_id",
        "idx_expressiongroups_id",
        "idx_hubs_id",
        "idx_rules_id",
      ]);
      const clutter = JSON.parse(
        String(db.exec("SELECT clutter_dict FROM project")[0]?.values[0]?.[0]),
      );
      expect(Object.keys(clutter)).toHaveLength(14);
      expect(clutter.U).toEqual(["Unclassified", 0, "#FFFFFF"]);
      for (const [table, count] of [
        ["customer_info", 1],
        ["save_log", 1],
        ["hubs", 1],
        ["subscriber_variants", 9],
      ] as const)
        expect(db.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values[0]?.[0]).toBe(count);
      const attrs = JSON.parse(
        String(db.exec("SELECT attrs FROM places ORDER BY id LIMIT 1")[0]?.values[0]?.[0]),
      );
      expect(attrs).toMatchObject({ name: "Alpha", latitude: "39", longitude: "-105" });
      for (const value of Object.values(attrs)) expect(typeof value).toBe("string");
      expect(new TextDecoder().decode(bunzip(first.content).slice(0, 16))).toBe(
        "SQLite format 3\0",
      );
    } finally {
      db.close();
    }
  });

  it("round-trips project sites and links and reports non-fabricated vendor omissions", async () => {
    const source = state();
    const artifact = await exportProjectLpp(source, { securityProfile: "internal" });
    const imported = await previewLppMigration({ bytes: artifact.content });
    expect(imported.accepted).toBe(true);
    expect(
      imported.places.map(({ name, latitude, longitude }) => ({ name, latitude, longitude })),
    ).toEqual([
      { name: "Alpha", latitude: 39, longitude: -105 },
      { name: "Bravo", latitude: 40, longitude: -104 },
    ]);
    expect(imported.links).toHaveLength(1);
    expect(imported.links[0]?.name).toBe("Alpha - Bravo");
    expect(
      imported.links[0]?.ends.map(({ antennaGuid, equipmentJson }) => ({
        antennaGuid,
        equipmentJson,
      })),
    ).toEqual([
      { antennaGuid: "", equipmentJson: "{}" },
      { antennaGuid: "", equipmentJson: "{}" },
    ]);
    expect(artifact.warnings).toHaveLength(3);
    expect(artifact.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "lpp-export-minimal-vendor-fields",
          entityId: "link:one",
        }),
      ]),
    );
    const reexported = await exportProjectLpp(imported);
    const reimported = await previewLppMigration({ bytes: reexported.content });
    expect(canonicalRecords(reimported)).toEqual(canonicalRecords(imported));
  });

  it("exports the vendor absent marker for an unresolved link input instead of a value", async () => {
    const source = state();
    const link = source.rfLinks[0];
    if (!link) throw new Error("Expected the fixture link");
    const { frequencyMHz: _unresolved, ...withoutFrequency } = link;
    source.rfLinks[0] = {
      ...withoutFrequency,
      unresolvedInputs: [
        { path: "frequencyMHz", reason: "The source states no operating frequency." },
      ],
    };
    const artifact = await exportProjectLpp(source, { securityProfile: "internal" });
    const imported = await previewLppMigration({ bytes: artifact.content });
    // A stringified `undefined` in a vendor file would read as data. LINKPlanner's own absent
    // marker survives the round trip as the same unresolved input the link left as.
    expect(imported.links[0]?.ends.map(({ transmitFrequency }) => transmitFrequency)).toEqual([
      "None",
      "None",
    ]);
    expect(artifact.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "lpp-export-unresolved-link-inputs",
          entityId: "link:one",
        }),
      ]),
    );
  });

  it("re-exports the real fixture with record-level identity and verbatim opaque provenance", async () => {
    const imported = await previewLppMigration({ bytes: fixture() });
    const exported = await exportProjectLpp(imported);
    const reimported = await previewLppMigration({ bytes: exported.content });
    expect(canonicalRecords(reimported)).toEqual(canonicalRecords(imported));
    expect(exported.warnings).toEqual([]);
    expect(reimported.links[0]?.ends[0]?.equipmentJson).toBe(
      imported.links[0]?.ends[0]?.equipmentJson,
    );
    expect(reimported.links[0]?.ends[0]?.antennaGuid).toBe(imported.links[0]?.ends[0]?.antennaGuid);
  });
});
