import {
  type LppLinkMigration,
  type LppMigrationPreview,
  type LppPlaceMigration,
  loadSqlWasmBase64,
} from "@ayrical-rf/import-core";
import { type ProjectState, unresolvedRfLinkInputs } from "@ayrical-rf/project-core";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { bzip2Compress } from "./bzip2.js";
import { resolveExportInput } from "./limits.js";
import type {
  BinaryExportArtifact,
  ExportSecurityProfile,
  ExportWarning,
  ProjectExportOptions,
} from "./types.js";
import { ExportLimitError } from "./types.js";

export const LPP_WRITER_VERSION = "lpp-3.1-writer@1.0.0";

export interface LppExportRecords {
  readonly metadata?: { readonly appVersion: string; readonly fileVersion?: string };
  readonly projectName?: string;
  /** Deterministic save-log timestamp; defaults to the epoch, never wall clock. */
  readonly savedAt?: string;
  readonly places: readonly LppPlaceMigration[];
  readonly links: readonly LppLinkMigration[];
}

const TABLE_DDL = [
  "CREATE TABLE access_points (id INTEGER, hub_id INTEGER, antenna TEXT, equipment JSON, bom JSON, attrs JSON, custom_values JSON)",
  "CREATE TABLE antenna_gains (antenna_id INTEGER, band TEXT, value TEXT)",
  "CREATE TABLE antennas (id INTEGER, kind TEXT, attrs JSON)",
  "CREATE TABLE channel_plans (id INTEGER, attrs JSON)",
  "CREATE TABLE channels (channel_plan_id INTEGER, attrs JSON)",
  "CREATE TABLE custom_fields (set_kind TEXT, kind TEXT, attrs JSON)",
  "CREATE TABLE customer_info (address TEXT, attrs JSON)",
  "CREATE TABLE ends (id INTEGER, name TEXT, link_id TEXT, link_is_path BOOL, link_is_aggregate BOOL, link_is_template BOOL, place_id INTEGER, antenna TEXT, diverse_antenna TEXT, end_losses JSON, equipment JSON, attrs JSON, custom_values JSON)",
  "CREATE TABLE expression_groups (id INTEGER, rule_id INTEGER, attrs JSON)",
  "CREATE TABLE expressions (expression_group_id INTEGER, attrs JSON)",
  "CREATE TABLE hubs (id INTEGER, place_id INTEGER, bom JSON, attrs JSON, custom_values JSON)",
  "CREATE TABLE icons (name TEXT, data JSON)",
  "CREATE TABLE links (id TEXT, description TEXT, is_path BOOL, is_aggregate BOOL, is_template BOOL, link_id TEXT, bom JSON, attrs JSON, custom_values JSON, PRIMARY KEY (id, is_path, is_aggregate))",
  "CREATE TABLE mesh_links (end1_id INTEGER, end2_id INTEGER, attrs JSON)",
  "CREATE TABLE places (id INTEGER, description TEXT, attrs JSON, custom_values JSON)",
  "CREATE TABLE pmp_estimates (id INTEGER, antenna TEXT, equipment JSON, ap_bom JSON, sm_bom JSON, attrs JSON)",
  "CREATE TABLE pmp_templates (id INTEGER, access_point_id INTEGER, subscriber_id INTEGER, attrs JSON)",
  "CREATE TABLE profiles (from_lat REAL, from_long REAL, to_lat REAL, to_long REAL, ranges CSV, heights CSV, obstructions CSV, attrs JSON)",
  "CREATE TABLE project (metadata JSON, description TEXT, ui JSON, tdd_sync_groups JSON, tdd_sync_groups_7ghz JSON, best_server JSON, attrs JSON, custom_values JSON, clutter_dict JSON, viewsheds JSON)",
  "CREATE TABLE ptp_estimates (local_id INTEGER, remote_id INTEGER, ss_local_id INTEGER, ss_remote_id INTEGER, bom JSON, attrs JSON)",
  "CREATE TABLE rules (id INTEGER, kind TEXT, attrs JSON)",
  "CREATE TABLE save_log (attrs JSON)",
  "CREATE TABLE subscriber_items (pmp_estimate_id INTEGER, attrs JSON)",
  "CREATE TABLE subscriber_places (id INTEGER, description TEXT, attrs JSON, custom_values JSON)",
  "CREATE TABLE subscriber_variants (attrs JSON)",
  "CREATE TABLE subscribers (id INTEGER, access_point_id INTEGER, place_id INTEGER, antenna TEXT, equipment JSON, slot_allocation JSON, pmp_link JSON, bom JSON, attrs JSON, custom_values JSON)",
  "CREATE TABLE switch_estimates (equipment JSON, transceivers JSON, bom JSON, attrs JSON)",
  "CREATE TABLE wifi_estimates (equipment JSON, bom JSON, attrs JSON)",
] as const;

// LINKPlanner's loader requires these named indexes and boilerplate rows; it
// writes them into every project it saves and fails the whole import when they
// are absent (verified empirically against LINKPlanner Web 6.4.2, issue #84).
const INDEX_DDL = [
  "CREATE INDEX idx_rules_id ON rules (id)",
  "CREATE INDEX idx_expressiongroups_id ON expression_groups (id)",
  "CREATE INDEX idx_hubs_id ON hubs (id)",
  "CREATE INDEX idx_aps_id ON access_points (id)",
] as const;

// Default clutter classification table; with the project attrs default
// use_clutter="1", an empty clutter_dict is rejected.
const LPP_DEFAULT_CLUTTER: Record<string, readonly [string, number, string]> = {
  U: ["Unclassified", 0, "#FFFFFF"],
  A: ["Rural - Open", 0, "#A22A2A"],
  B: ["Water", 0, "#0000FF"],
  C: ["Light Trees - Shrubs", 5, "#CCFFCC"],
  D: ["Deciduous Forest", 15, "#66FF66"],
  E: ["Evergreen Forest", 20, "#00E600"],
  F: ["Tropical Forest", 20, "#004D00"],
  G: ["Sparse Houses", 5, "#EAAEAE"],
  H: ["Suburban", 9, "#FFCCD5"],
  I: ["Dense Suburban", 12, "#FF4D6A"],
  J: ["Urban", 20, "#FF8080"],
  K: ["Dense Urban", 25, "#FF0000"],
  L: ["High Rise Urban", 35, "#990000"],
  M: ["Industrial Zone", 20, "#808080"],
};

// Default subscriber module variants LINKPlanner seeds into every project.
// These are file-format boilerplate identical across all projects, not
// project-specific vendor data.
const LPP_SUBSCRIBER_VARIANTS = [
  { family: "PMP-450", phy_type: null, mod_mode: "x1 (QPSK MIMO-A)", fade_margin: "0" },
  { family: "ePMP", phy_type: "11n", mod_mode: "MCS1 (QPSK 0.5)", fade_margin: "0" },
  { family: "ePMP", phy_type: "11ac", mod_mode: "MCS1 (QPSK 0.5 Sngl)", fade_margin: "0" },
  { family: "ePMP", phy_type: "11ax", mod_mode: "MCS1 (QPSK 0.5 Sngl)", fade_margin: "0" },
  { family: "cnWave", phy_type: null, mod_mode: "MCS2 (BPSK 0.5 Sngl)", fade_margin: "0" },
  { family: "cnReach", phy_type: null, mod_mode: "", fade_margin: "0" },
  { family: "cnWave 28", phy_type: null, mod_mode: "MCS4 (MCS4 Sngl)", fade_margin: "0" },
  { family: "PTP-700-HCMP", phy_type: null, mod_mode: "BPSK 0.63 Sngl", fade_margin: "0" },
  { family: "PTP-670-HCMP", phy_type: null, mod_mode: "BPSK 0.63 Sngl", fade_margin: "0" },
] as const;

let sqlPromise: Promise<SqlJsStatic> | undefined;

async function wasmBytes(): Promise<Uint8Array> {
  const binary = atob(await loadSqlWasmBase64());
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function sqlModule(): Promise<SqlJsStatic> {
  sqlPromise ??= wasmBytes().then((bytes) =>
    initSqlJs({ wasmBinary: bytes.buffer as ArrayBuffer }),
  );
  return sqlPromise;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stableUniqueId(id: string): string {
  const bytes = new TextEncoder().encode(id);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (const byte of bytes) {
    first = Math.imul(first ^ byte, 0x01000193) >>> 0;
    second = Math.imul(second ^ byte, 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}${first
    .toString(16)
    .padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}

function migrationEvidence(notes: string | undefined): Record<string, unknown> | undefined {
  const prefix = "LINKPlanner migration evidence: ";
  if (!notes?.startsWith(prefix)) return undefined;
  try {
    const value: unknown = JSON.parse(notes.slice(prefix.length));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function recordsFromState(state: ProjectState): LppExportRecords {
  const sortedSites = [...state.sites].sort((a, b) => compareText(a.id, b.id));
  const places = sortedSites.map((site, databaseId) => {
    const evidence = migrationEvidence(site.notes);
    const uniqueId =
      typeof evidence?.uniqueId === "string" ? evidence.uniqueId : stableUniqueId(site.id);
    return {
      databaseId,
      externalKey: `lpp:place:${uniqueId}`,
      uniqueId,
      name: site.name,
      latitude: site.location.latitude,
      longitude: site.location.longitude,
      maximumHeight:
        typeof evidence?.maximumHeight === "string"
          ? evidence.maximumHeight
          : String(site.structureHeightM ?? 0),
      heightAsl:
        typeof evidence?.heightAsl === "string"
          ? evidence.heightAsl
          : site.groundElevationM === undefined
            ? "None"
            : String(site.groundElevationM),
      nodeType: typeof evidence?.nodeType === "string" ? evidence.nodeType : "",
    } satisfies LppPlaceMigration;
  });
  const placeBySiteId = new Map(sortedSites.map((site, index) => [site.id, places[index]]));
  /**
   * LINKPlanner writes its own absent marker for a value it does not hold, and the importer reads
   * that marker back as unresolved. Emitting it keeps an unresolved input unresolved across a
   * round trip instead of stamping a stringified `undefined` into a vendor file.
   */
  const vendorNumber = (value: number | undefined): string =>
    value === undefined ? "None" : String(value);
  const links = [...state.rfLinks]
    .sort((a, b) => compareText(a.id, b.id))
    .flatMap((link, index): LppLinkMigration[] => {
      const first = placeBySiteId.get(link.endpointA.siteId);
      const second = placeBySiteId.get(link.endpointB.siteId);
      if (!first || !second) return [];
      const databaseId = stableUniqueId(link.id);
      return [
        {
          databaseId,
          externalKey: `lpp:link:${databaseId}`,
          name: link.name,
          endpointExternalKeys: [first.externalKey, second.externalKey],
          ends: [
            {
              databaseId: index * 2,
              placeDatabaseId: first.databaseId,
              placeExternalKey: first.externalKey,
              name: "local",
              antennaGuid: "",
              equipmentJson: "{}",
              antennaHeight: vendorNumber(link.endpointA.antennaHeightM),
              transmitFrequency: vendorNumber(link.frequencyMHz),
            },
            {
              databaseId: index * 2 + 1,
              placeDatabaseId: second.databaseId,
              placeExternalKey: second.externalKey,
              name: "remote",
              antennaGuid: "",
              equipmentJson: "{}",
              antennaHeight: vendorNumber(link.endpointB.antennaHeightM),
              transmitFrequency: vendorNumber(link.frequencyMHz),
            },
          ],
        },
      ];
    });
  return { projectName: state.project.name, savedAt: state.project.updatedAt, places, links };
}

function isProjectState(
  input: ProjectState | LppExportRecords | LppMigrationPreview,
): input is ProjectState {
  return "project" in input && "sites" in input && "rfLinks" in input;
}

function insertProject(database: Database, records: LppExportRecords): void {
  const sync = json({
    use_asymmetric_burst_duration: "0",
    long_frame_duration: "0",
    max_burst_duration: "0",
    max_burst_duration_p2: "0",
    frame_duration: "0",
  });
  database.run("INSERT INTO project VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
    json({
      description: records.projectName ?? "Ayrical RF Studio export",
      file_version: "3.1",
      app_version: records.metadata?.appVersion ?? "6.4.2",
      terragraph_import: false,
    }),
    "",
    '""',
    sync,
    sync,
    json({
      preferred_products: "",
      preferred_product_order: "",
      group_name: "All APs",
      sm_height_choice: "2",
      height_above_ground: "3",
      height_above_clutter: "3",
    }),
    json({ model: "MODEL_ITU_530_17", default_subscriber_height: "10", use_clutter: "1" }),
    "{}",
    json(LPP_DEFAULT_CLUTTER),
    "{}",
  ]);
}

function insertBoilerplate(database: Database, records: LppExportRecords): void {
  database.run("INSERT INTO customer_info VALUES (?, ?)", [
    "",
    json({ cust_name: "", comp_name: "", phone: "", cell_phone: "", email: "" }),
  ]);
  database.run("INSERT INTO save_log VALUES (?)", [
    json({
      name: "",
      timestamp: records.savedAt ?? "1970-01-01T00:00:00.000Z",
      hostname: "ayrical-rf-studio",
    }),
  ]);
  database.run("INSERT INTO hubs VALUES (?, ?, ?, ?, ?)", [
    null,
    null,
    json({
      optional_extras: [],
      optional_remote_extras: [],
      group_extras: {},
      custom_notes: [],
      user_edits: [],
    }),
    json({ name: "Estimate Hub BOM" }),
    null,
  ]);
  for (const variant of LPP_SUBSCRIBER_VARIANTS)
    database.run("INSERT INTO subscriber_variants VALUES (?)", [json(variant)]);
}

function insertRecords(database: Database, records: LppExportRecords): void {
  const places = [...records.places].sort((a, b) => compareText(a.externalKey, b.externalKey));
  const placeIdByExternalKey = new Map<string, number>();
  for (const [id, place] of places.entries()) {
    placeIdByExternalKey.set(place.externalKey, id);
    database.run("INSERT INTO places VALUES (?, ?, ?, ?)", [
      id,
      "",
      json({
        name: place.name,
        maximum_height: place.maximumHeight ?? "0",
        height_asl: place.heightAsl ?? "None",
        latitude: String(place.latitude),
        longitude: String(place.longitude),
        colour: "",
        shape: "circle",
        icon: "",
        label_delta_x: "0",
        label_delta_y: "0",
        user_hide: "0",
        unique_id: place.uniqueId,
        node_type: place.nodeType ?? "",
      }),
      "{}",
    ]);
  }
  const bom = json({
    optional_extras: [],
    optional_remote_extras: [],
    group_extras: {},
    user_edits: [],
    custom_notes: [],
  });
  let endId = 0;
  for (const link of [...records.links].sort((a, b) => compareText(a.externalKey, b.externalKey))) {
    database.run("INSERT INTO links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      link.databaseId,
      "",
      0,
      0,
      0,
      null,
      bom,
      json({ name: link.name }),
      "{}",
    ]);
    for (const end of link.ends) {
      const placeId = placeIdByExternalKey.get(end.placeExternalKey);
      if (placeId === undefined)
        throw new TypeError(`LPP end references unknown place ${end.placeExternalKey}`);
      database.run("INSERT INTO ends VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        endId,
        end.name,
        link.databaseId,
        0,
        0,
        0,
        placeId,
        end.antennaGuid,
        "",
        null,
        end.equipmentJson,
        json({
          ...(end.antennaHeight === undefined ? {} : { antenna_height: end.antennaHeight }),
          ...(end.transmitFrequency === undefined
            ? {}
            : { transmit_frequency: end.transmitFrequency }),
        }),
        "{}",
      ]);
      endId += 1;
    }
  }
}

export async function exportProjectLpp(
  input: ProjectState | LppExportRecords | LppMigrationPreview,
  options: ProjectExportOptions = {},
): Promise<BinaryExportArtifact> {
  const stateInput = isProjectState(input);
  const records: LppExportRecords = stateInput
    ? recordsFromState(input)
    : {
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
        places: input.places,
        links: input.links,
      };
  const profile: ExportSecurityProfile = options.securityProfile ?? "customer";
  const limits = stateInput ? resolveExportInput(input, options).limits : undefined;
  const database = new (await sqlModule()).Database();
  let content: Uint8Array;
  try {
    database.run("PRAGMA page_size = 4096; PRAGMA auto_vacuum = NONE; PRAGMA journal_mode = OFF");
    database.run("BEGIN");
    for (const ddl of TABLE_DDL) database.run(ddl);
    for (const ddl of INDEX_DDL) database.run(ddl);
    insertProject(database, records);
    insertBoilerplate(database, records);
    insertRecords(database, records);
    database.run("COMMIT");
    content = await bzip2Compress(database.export(), 9);
  } finally {
    database.close();
  }
  if (limits && content.byteLength > limits.maxOutputBytes)
    throw new ExportLimitError(
      `Export is ${content.byteLength} bytes; output limit is ${limits.maxOutputBytes} bytes`,
    );
  const warnings: ExportWarning[] = stateInput
    ? [
        ...input.sites.flatMap((site): ExportWarning[] =>
          migrationEvidence(site.notes)
            ? []
            : [
                {
                  code: "lpp-export-minimal-vendor-fields",
                  message: `Site ${JSON.stringify(site.name)} has no imported LINKPlanner unique_id/node_type provenance; deterministic minimal fields were emitted`,
                  entityType: "site",
                  ...(profile === "internal" ? { entityId: site.id } : {}),
                },
              ],
        ),
        ...input.rfLinks.flatMap((link): ExportWarning[] => {
          const unresolved = unresolvedRfLinkInputs(link);
          return [
            {
              code: "lpp-export-minimal-vendor-fields",
              message: `RF link ${JSON.stringify(link.name)} has no imported LINKPlanner antenna GUID/equipment JSON; minimal schema fields were emitted`,
              entityType: "rfLink",
              ...(profile === "internal" ? { entityId: link.id } : {}),
            },
            // An exported file cannot say "not known yet" in Ayrical RF Studio's terms, so the operator is
            // told which inputs left the project as the vendor's absent marker.
            ...(unresolved.length > 0
              ? [
                  {
                    code: "lpp-export-unresolved-link-inputs" as const,
                    message: `RF link ${JSON.stringify(link.name)} records unresolved ${unresolved.join(", ")}; the LINKPlanner absent marker was emitted and no value was assumed`,
                    entityType: "rfLink" as const,
                    ...(profile === "internal" ? { entityId: link.id } : {}),
                  },
                ]
              : []),
          ];
        }),
      ]
    : [];
  return {
    content,
    fileExtension: ".lpp",
    mediaType: "application/vnd.linkplanner.project",
    securityProfile: profile,
    includedSites: records.places.length,
    includedLinks: records.links.length,
    warnings,
  };
}
