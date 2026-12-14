/// <reference path="./seek-bzip.d.ts" />
import seekBzip from "seek-bzip";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import {
  LPP_MAX_COMPRESSED_BYTES,
  LPP_MAX_DECOMPRESSED_BYTES,
  LPP_MAX_ENDS_ROWS,
  LPP_MAX_LINKS_ROWS,
  LPP_MAX_PLACES_ROWS,
} from "./limits.js";
import { sha256Hex, sha256Text } from "./sha256.js";
import { loadSqlWasmBase64 } from "./sql-wasm.js";
import type {
  ImportDiagnostic,
  ImportPreview,
  ImportSource,
  NormalizedLinkRecord,
  NormalizedSiteRecord,
  NormalizedUnresolvedInput,
  SiteFieldMapping,
  SourceFingerprint,
} from "./types.js";

export const LPP_PARSER_VERSION = "lpp-3.x-migration@1.1.0";

export interface LppPlaceMigration {
  readonly databaseId: number;
  readonly externalKey: string;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly maximumHeight?: string;
  readonly heightAsl?: string;
  readonly uniqueId: string;
  readonly nodeType?: string;
}

export interface LppEndMigration {
  readonly databaseId: number;
  readonly placeDatabaseId: number;
  readonly placeExternalKey: string;
  readonly name: string;
  readonly antennaHeight?: string;
  readonly transmitFrequency?: string;
  /** LINKPlanner GUID retained as inert vendor provenance; never catalog-resolved. */
  readonly antennaGuid: string;
  /** Exact SQLite TEXT value retained as inert vendor provenance; never interpreted. */
  readonly equipmentJson: string;
}

export interface LppLinkMigration {
  readonly databaseId: string;
  readonly externalKey: string;
  readonly name: string;
  readonly endpointExternalKeys: readonly [string, string];
  readonly ends: readonly [LppEndMigration, LppEndMigration];
}

export interface LppMigrationPreview {
  readonly format: "lpp";
  readonly parserVersion: typeof LPP_PARSER_VERSION;
  readonly source: SourceFingerprint & { readonly fileName?: string };
  readonly accepted: boolean;
  readonly producerHints: readonly string[];
  readonly metadata: { readonly appVersion: string; readonly fileVersion: string } | undefined;
  readonly places: readonly LppPlaceMigration[];
  readonly subscriberPlaces: readonly LppPlaceMigration[];
  readonly links: readonly LppLinkMigration[];
  readonly diagnostics: readonly ImportDiagnostic[];
  readonly preservationNotice: string;
}

interface SqlRow {
  readonly [column: string]: unknown;
}

const LPP_DEFERRED_TABLES = [
  "subscriber_places",
  "hubs",
  "access_points",
  "pmp_estimates",
  "channel_plans",
  "profiles",
] as const;

type CountedLppTable = (typeof LPP_DEFERRED_TABLES)[number] | "places" | "links" | "ends";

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

function decompressBounded(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength > LPP_MAX_COMPRESSED_BYTES)
    throw new Error(`LPP exceeds the ${LPP_MAX_COMPRESSED_BYTES}-byte compressed limit`);
  const output = new Uint8Array(LPP_MAX_DECOMPRESSED_BYTES);
  let length = 0;
  seekBzip.decode(bytes, {
    writeByte(byte: number) {
      if (length >= LPP_MAX_DECOMPRESSED_BYTES)
        throw new Error(`LPP exceeds the ${LPP_MAX_DECOMPRESSED_BYTES}-byte expanded limit`);
      output[length] = byte;
      length += 1;
    },
  });
  return output.slice(0, length);
}

function sqliteHeader(bytes: Uint8Array): boolean {
  const header = new TextEncoder().encode("SQLite format 3\0");
  return header.every((byte, index) => bytes[index] === byte);
}

/** Detects the full bzip2 + SQLite container signature without consulting a filename. */
export function isLppSource(source: ImportSource): boolean {
  try {
    return sqliteHeader(decompressBounded(source.bytes));
  } catch {
    return false;
  }
}

function rows(database: Database, sql: string): SqlRow[] {
  const statement = database.prepare(sql);
  const result: SqlRow[] = [];
  try {
    while (statement.step()) result.push(statement.getAsObject());
  } finally {
    statement.free();
  }
  return result;
}

function requiredString(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`${column} must be text`);
  return value;
}

function requiredInteger(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new Error(`${column} must be an integer`);
  return value;
}

function parseAttrs(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("attrs must be a JSON object");
  return value as Record<string, unknown>;
}

function attrString(
  attrs: Record<string, unknown>,
  key: string,
  required = false,
): string | undefined {
  const value = attrs[key];
  if (value === undefined || value === null) {
    if (required) throw new Error(`${key} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}

function coordinate(attrs: Record<string, unknown>, key: "latitude" | "longitude"): number {
  const text = attrString(attrs, key, true) ?? "";
  const value = Number(text);
  const limit = key === "latitude" ? 90 : 180;
  if (!Number.isFinite(value) || value < -limit || value > limit)
    throw new Error(`${key} is outside WGS84 bounds`);
  return value;
}

function rowCount(database: Database, table: CountedLppTable): number {
  const result = rows(database, `SELECT COUNT(*) AS count FROM ${table}`)[0]?.count;
  if (typeof result !== "number" || !Number.isSafeInteger(result))
    throw new Error(`Could not count ${table} rows`);
  return result;
}

function countRows(
  database: Database,
  table: "places" | "subscriber_places" | "links" | "ends",
  limit: number,
): void {
  const result = rowCount(database, table);
  if (result > limit) throw new Error(`${table} contains ${result} rows; the limit is ${limit}`);
}

function fatalPreview(
  source: LppMigrationPreview["source"],
  code: string,
  message: string,
): LppMigrationPreview {
  return {
    format: "lpp",
    parserVersion: LPP_PARSER_VERSION,
    source,
    accepted: false,
    producerHints: [],
    metadata: undefined,
    places: [],
    subscriberPlaces: [],
    links: [],
    diagnostics: [{ severity: "error", code, message }],
    preservationNotice: "This file did not pass the safety checks, so nothing was read from it.",
  };
}

export async function previewLppMigration(source: ImportSource): Promise<LppMigrationPreview> {
  const fingerprint = {
    sha256: sha256Hex(source.bytes),
    byteLength: source.bytes.byteLength,
    ...(source.fileName ? { fileName: source.fileName } : {}),
  };
  let sqliteBytes: Uint8Array;
  try {
    sqliteBytes = decompressBounded(source.bytes);
  } catch (error) {
    return fatalPreview(
      fingerprint,
      "INVALID_LPP_BZIP2",
      error instanceof Error ? error.message : "LPP bzip2 data could not be decoded.",
    );
  }
  if (!sqliteHeader(sqliteBytes))
    return fatalPreview(fingerprint, "INVALID_LPP_SQLITE", "Decoded LPP data is not SQLite 3.");

  let database: Database | undefined;
  try {
    database = new (await sqlModule()).Database(sqliteBytes);
    const openDatabase = database;
    const tableNames = new Set(
      rows(openDatabase, "SELECT name FROM sqlite_master WHERE type = 'table'").flatMap((row) =>
        typeof row.name === "string" ? [row.name] : [],
      ),
    );
    const missing = ["project", "places", "links", "ends"].filter(
      (table) => !tableNames.has(table),
    );
    if (missing.length > 0)
      return fatalPreview(
        fingerprint,
        "LPP_REQUIRED_TABLE_MISSING",
        `LPP is missing required table${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}.`,
      );
    countRows(database, "places", LPP_MAX_PLACES_ROWS);
    if (tableNames.has("subscriber_places"))
      countRows(database, "subscriber_places", LPP_MAX_PLACES_ROWS);
    countRows(database, "links", LPP_MAX_LINKS_ROWS);
    countRows(database, "ends", LPP_MAX_ENDS_ROWS);

    const projectRows = rows(database, "SELECT metadata FROM project LIMIT 2");
    if (projectRows.length !== 1)
      return fatalPreview(
        fingerprint,
        "LPP_PROJECT_UNREADABLE",
        "LPP project table must contain exactly one metadata row.",
      );
    let metadataAttrs: Record<string, unknown>;
    try {
      metadataAttrs = parseAttrs(requiredString(projectRows[0] ?? {}, "metadata"));
    } catch (error) {
      return fatalPreview(
        fingerprint,
        "LPP_PROJECT_UNREADABLE",
        `LPP project metadata is malformed: ${error instanceof Error ? error.message : "invalid JSON"}.`,
      );
    }
    const appVersion = attrString(metadataAttrs, "app_version", true) ?? "";
    const fileVersion = attrString(metadataAttrs, "file_version", true) ?? "";
    const versionMatch = /^(\d+)\.(\d+)$/u.exec(fileVersion);
    if (versionMatch?.[1] !== "3")
      return fatalPreview(
        fingerprint,
        "UNSUPPORTED_LPP_FILE_VERSION",
        `LPP file_version '${fileVersion}' is not supported; this parser accepts 3.x.`,
      );

    const diagnostics: ImportDiagnostic[] = [];
    for (const table of LPP_DEFERRED_TABLES) {
      if (!tableNames.has(table)) continue;
      const count = rowCount(database, table);
      if (count === 0) continue;
      diagnostics.push({
        severity: "warning",
        code: "SOURCE_CONTENT_NOT_IMPORTED",
        field: table,
        message:
          table === "subscriber_places"
            ? `${table}: ${count} ${count === 1 ? "row is" : "rows are"} present in the source and ${count === 1 ? "is" : "are"} not imported by this mapping; import them with a {"kind":"site","name":"subscriber_places.attrs.name"} site mapping.`
            : `${table}: ${count} ${count === 1 ? "row is" : "rows are"} present in the source but ${count === 1 ? "is" : "are"} not imported (this table is deferred; see docs/lpp-migration.md).`,
      });
    }
    if (versionMatch[2] !== "1")
      diagnostics.push({
        severity: "warning",
        code: "UNSEEN_LPP_FILE_VERSION_MINOR",
        message: `LPP file_version ${fileVersion} is an unseen 3.x minor version; preserved fields were parsed conservatively.`,
      });
    const readPlaces = (
      table: "places" | "subscriber_places",
      diagnosticCode: "MALFORMED_LPP_PLACE" | "MALFORMED_LPP_SUBSCRIBER_PLACE",
    ): { places: LppPlaceMigration[]; placeById: Map<number, LppPlaceMigration> } => {
      const places: LppPlaceMigration[] = [];
      const placeById = new Map<number, LppPlaceMigration>();
      for (const [recordIndex, row] of rows(
        openDatabase,
        `SELECT id, attrs FROM ${table} ORDER BY id`,
      ).entries()) {
        try {
          const databaseId = requiredInteger(row, "id");
          const attrs = parseAttrs(requiredString(row, "attrs"));
          const uniqueId = attrString(attrs, "unique_id", true) ?? "";
          const maximumHeight = attrString(attrs, "maximum_height");
          const heightAsl = attrString(attrs, "height_asl");
          const nodeType = attrString(attrs, "node_type");
          const place: LppPlaceMigration = {
            databaseId,
            externalKey: `lpp:place:${uniqueId}`,
            uniqueId,
            name: attrString(attrs, "name", true) ?? "",
            latitude: coordinate(attrs, "latitude"),
            longitude: coordinate(attrs, "longitude"),
            ...(maximumHeight === undefined ? {} : { maximumHeight }),
            ...(heightAsl === undefined ? {} : { heightAsl }),
            ...(nodeType === undefined ? {} : { nodeType }),
          };
          if (
            placeById.has(databaseId) ||
            places.some(({ externalKey }) => externalKey === place.externalKey)
          )
            throw new Error("place identity is duplicated");
          places.push(place);
          placeById.set(databaseId, place);
        } catch (error) {
          diagnostics.push({
            severity: "error",
            code: diagnosticCode,
            recordIndex,
            message: `LPP ${table} row was rejected: ${error instanceof Error ? error.message : "malformed row"}.`,
          });
        }
      }
      return { places, placeById };
    };
    const { places, placeById } = readPlaces("places", "MALFORMED_LPP_PLACE");
    const subscriberPlaces = tableNames.has("subscriber_places")
      ? readPlaces("subscriber_places", "MALFORMED_LPP_SUBSCRIBER_PLACE").places
      : [];

    const endsByLink = new Map<string, LppEndMigration[]>();
    for (const [recordIndex, row] of rows(
      database,
      "SELECT id, name, link_id, place_id, antenna, equipment, attrs FROM ends ORDER BY id",
    ).entries()) {
      try {
        const linkId = requiredString(row, "link_id");
        const placeDatabaseId = requiredInteger(row, "place_id");
        const place = placeById.get(placeDatabaseId);
        if (!place)
          throw new Error(`place_id ${placeDatabaseId} does not reference an accepted place`);
        const attrs = parseAttrs(requiredString(row, "attrs"));
        const antennaHeight = attrString(attrs, "antenna_height");
        const transmitFrequency = attrString(attrs, "transmit_frequency");
        const end: LppEndMigration = {
          databaseId: requiredInteger(row, "id"),
          placeDatabaseId,
          placeExternalKey: place.externalKey,
          name: requiredString(row, "name"),
          antennaGuid: requiredString(row, "antenna"),
          equipmentJson: requiredString(row, "equipment"),
          ...(antennaHeight === undefined ? {} : { antennaHeight }),
          ...(transmitFrequency === undefined ? {} : { transmitFrequency }),
        };
        endsByLink.set(linkId, [...(endsByLink.get(linkId) ?? []), end]);
      } catch (error) {
        diagnostics.push({
          severity: "error",
          code: "MALFORMED_LPP_END",
          recordIndex,
          message: `LPP end row was rejected: ${error instanceof Error ? error.message : "malformed row"}.`,
        });
      }
    }

    const links: LppLinkMigration[] = [];
    for (const [recordIndex, row] of rows(
      database,
      "SELECT id, attrs FROM links ORDER BY id",
    ).entries()) {
      try {
        const databaseId = requiredString(row, "id");
        const attrs = parseAttrs(requiredString(row, "attrs"));
        const linkEnds = endsByLink.get(databaseId) ?? [];
        if (linkEnds.length !== 2)
          throw new Error(`expected exactly 2 accepted ends, found ${linkEnds.length}`);
        const first = linkEnds[0];
        const second = linkEnds[1];
        if (!first || !second) throw new Error("link endpoints are incomplete");
        links.push({
          databaseId,
          externalKey: `lpp:link:${databaseId}`,
          name: attrString(attrs, "name", true) ?? "",
          endpointExternalKeys: [first.placeExternalKey, second.placeExternalKey],
          ends: [first, second],
        });
      } catch (error) {
        diagnostics.push({
          severity: "error",
          code: "MALFORMED_LPP_LINK",
          recordIndex,
          message: `LPP link row was rejected: ${error instanceof Error ? error.message : "malformed row"}.`,
        });
      }
    }
    return {
      format: "lpp",
      parserVersion: LPP_PARSER_VERSION,
      source: fingerprint,
      accepted: places.length > 0 || subscriberPlaces.length > 0,
      producerHints: [`LINKPlanner ${appVersion}`, `LPP file format ${fileVersion}`],
      metadata: { appVersion, fileVersion },
      places,
      subscriberPlaces,
      links,
      diagnostics,
      preservationNotice:
        "This preview keeps the sites, the link ends it could match without guessing, antenna heights, frequencies, and the vendor's own equipment and antenna IDs, recorded exactly as written and never interpreted. The vendor's calculation results, BOM, product performance, channel plans, terrain profiles, and PMP structures are not imported, and nothing is invented to fill the gap.",
    };
  } catch (error) {
    return fatalPreview(
      fingerprint,
      "UNSAFE_LPP_SOURCE",
      error instanceof Error ? error.message : "LPP SQLite data could not be read safely.",
    );
  } finally {
    database?.close();
  }
}

export const LPP_LINK_NORMALIZATION_VERSION = "lpp-link-migration@1.0.0";

/** LINKPlanner serializes an absent attribute as one of these tokens rather than omitting it. */
const LPP_ABSENT_TOKENS = new Set(["", "none", "null", "nan", "n/a"]);

/**
 * Reads a LINKPlanner numeric attribute without ever guessing. A token that is absent, is a
 * vendor null marker, or does not parse inside the project model's accepted range is returned as
 * an unusable token so the caller records it as unresolved instead of substituting a value.
 */
function lppNumber(
  token: string | undefined,
  minimum: number,
): { resolved: number } | { unusable: string | undefined } {
  if (token === undefined || LPP_ABSENT_TOKENS.has(token.trim().toLowerCase()))
    return { unusable: token };
  const value = Number(token.trim());
  if (!Number.isFinite(value) || value < minimum) return { unusable: token };
  return { resolved: value };
}

function lppLinkFrequency(
  link: LppLinkMigration,
): { resolved: number } | { unusable: string | undefined } {
  const [first, second] = link.ends.map(({ transmitFrequency }) => lppNumber(transmitFrequency, 1));
  if (first === undefined || second === undefined) return { unusable: undefined };
  if ("resolved" in first && "resolved" in second && first.resolved === second.resolved)
    return first;
  // Two ends that disagree are two vendor assertions, not one fact; picking either would be a
  // fabrication, so the conflict itself is recorded verbatim.
  const tokens = link.ends
    .map(({ name, transmitFrequency }) => `${name}=${transmitFrequency ?? ""}`)
    .join(" | ");
  return { unusable: tokens };
}

function lppLinkEvidence(migration: LppMigrationPreview, link: LppLinkMigration): string {
  return `LINKPlanner link migration evidence: ${JSON.stringify({
    sourceSha256: migration.source.sha256,
    ...(migration.source.fileName ? { sourceFileName: migration.source.fileName } : {}),
    appVersion: migration.metadata?.appVersion,
    fileVersion: migration.metadata?.fileVersion,
    linkId: link.databaseId,
    ends: link.ends.map((end) => ({
      name: end.name,
      placeExternalKey: end.placeExternalKey,
      antennaGuid: end.antennaGuid,
      // The equipment blob is opaque vendor provenance; only its digest is carried so the exact
      // selection stays auditable against the source file without being interpreted.
      equipmentSha256: sha256Text(end.equipmentJson),
    })),
  })}`;
}

function lppLinkRecord(
  migration: LppMigrationPreview,
  link: LppLinkMigration,
  sourceRecordIndex: number,
): NormalizedLinkRecord {
  const unresolvedInputs: NormalizedUnresolvedInput[] = [];
  const endpoints = link.ends.map((end, index) => {
    const label = index === 0 ? "endpointA" : "endpointB";
    const height = lppNumber(end.antennaHeight, 0);
    if (!("resolved" in height))
      unresolvedInputs.push({
        path: `${label}.antennaHeightM`,
        reason: `LINKPlanner end '${end.name}' states no usable antenna height.`,
        ...(height.unusable === undefined ? {} : { sourceValue: height.unusable }),
      });
    unresolvedInputs.push({
      path: `${label}.antennaEquipmentId`,
      reason: `LINKPlanner antenna GUID for end '${end.name}' matches no Ayrical RF Studio catalog record. Supply an explicit equipment mapping to bind it.`,
      sourceValue: end.antennaGuid,
    });
    unresolvedInputs.push({
      path: `${label}.deviceId`,
      reason: `The LINKPlanner equipment selection for end '${end.name}' is opaque vendor provenance and identifies no Ayrical RF Studio device.`,
    });
    return {
      siteExternalKey: end.placeExternalKey,
      ...("resolved" in height ? { antennaHeightM: height.resolved } : {}),
    };
  });
  const frequency = lppLinkFrequency(link);
  if (!("resolved" in frequency))
    unresolvedInputs.push({
      path: "frequencyMHz",
      reason: "LINKPlanner states no single usable transmit frequency for this link.",
      ...(frequency.unusable === undefined ? {} : { sourceValue: frequency.unusable }),
    });
  unresolvedInputs.push({
    path: "channelWidthMHz",
    reason:
      "LINKPlanner carries channel width only inside the opaque per-end equipment selection, which Ayrical RF Studio never interprets.",
  });
  const [endpointA, endpointB] = endpoints;
  return {
    kind: "link",
    externalKey: link.externalKey,
    externalKeyOrigin: "source",
    sourceExternalKey: link.databaseId,
    name: link.name,
    ...(endpointA === undefined ? {} : { endpointA }),
    ...(endpointB === undefined ? {} : { endpointB }),
    ...("resolved" in frequency ? { frequencyMHz: frequency.resolved } : {}),
    unresolvedInputs,
    description: lppLinkEvidence(migration, link),
    sourceRecordIndex,
  };
}

/**
 * Converts LINKPlanner links into records the project model can persist without inventing RF
 * data: identity, endpoint identity, and the per-end values the file genuinely states. Every
 * other engineering input is enumerated as unresolved rather than defaulted or dropped.
 */
export function lppLinksImportPreview(migration: LppMigrationPreview): ImportPreview {
  const records: NormalizedLinkRecord[] = [];
  const diagnostics: ImportDiagnostic[] = migration.diagnostics.filter(
    ({ code }) => code !== "MALFORMED_LPP_SUBSCRIBER_PLACE",
  );
  migration.links.forEach((link, sourceRecordIndex) => {
    const [first, second] = link.endpointExternalKeys;
    if (first === second) {
      diagnostics.push({
        severity: "error",
        code: "LPP_LINK_ENDPOINTS_IDENTICAL",
        recordIndex: sourceRecordIndex,
        message: `LINKPlanner link '${link.name}' has both ends at one place; an RF link requires two distinct endpoint sites.`,
      });
      return;
    }
    records.push(lppLinkRecord(migration, link, sourceRecordIndex));
  });
  return {
    format: "lpp",
    parserVersion: migration.parserVersion,
    normalizationVersion: LPP_LINK_NORMALIZATION_VERSION,
    source: migration.source,
    mapping: { kind: "link", name: "links.attrs.name" },
    accepted: migration.accepted && records.length > 0,
    records,
    diagnostics:
      migration.accepted && migration.links.length === 0
        ? [
            ...diagnostics,
            {
              severity: "error",
              code: "NO_LPP_LINKS",
              message: "The LINKPlanner project contains no links that can be imported.",
            },
          ]
        : diagnostics,
    diagnosticsTruncated: false,
    statistics: {
      candidateRecords: migration.links.length,
      acceptedRecords: records.length,
      rejectedRecords: migration.links.length - records.length,
      duplicateRecords: 0,
    },
  };
}

const DEFAULT_LPP_SITE_MAPPING = {
  kind: "site",
  name: "places.attrs.name",
} as const satisfies SiteFieldMapping;

export function lppSitesImportPreview(
  migration: LppMigrationPreview,
  mapping: SiteFieldMapping = DEFAULT_LPP_SITE_MAPPING,
): ImportPreview {
  const source =
    mapping.name === "places.attrs.name"
      ? {
          places: migration.places,
          malformedCode: "MALFORMED_LPP_PLACE",
          excludedMalformedCode: "MALFORMED_LPP_SUBSCRIBER_PLACE",
          importedTable: "places",
        }
      : mapping.name === "subscriber_places.attrs.name"
        ? {
            places: migration.subscriberPlaces,
            malformedCode: "MALFORMED_LPP_SUBSCRIBER_PLACE",
            excludedMalformedCode: "MALFORMED_LPP_PLACE",
            importedTable: "subscriber_places",
          }
        : undefined;
  const selectedPlaces = source?.places ?? [];
  const records: NormalizedSiteRecord[] = selectedPlaces.map((place, sourceRecordIndex) => ({
    kind: "site",
    externalKey: place.externalKey,
    externalKeyOrigin: "source",
    sourceExternalKey: place.uniqueId,
    name: place.name,
    latitudeDegrees: place.latitude,
    longitudeDegrees: place.longitude,
    description: `LINKPlanner migration evidence: ${JSON.stringify({
      sourceSha256: migration.source.sha256,
      ...(migration.source.fileName ? { sourceFileName: migration.source.fileName } : {}),
      appVersion: migration.metadata?.appVersion,
      fileVersion: migration.metadata?.fileVersion,
      maximumHeight: place.maximumHeight,
      heightAsl: place.heightAsl,
      nodeType: place.nodeType,
      uniqueId: place.uniqueId,
    })}`,
    sourceRecordIndex,
  }));
  const diagnostics = [
    ...migration.diagnostics.filter(
      ({ code, field }) =>
        code !== source?.excludedMalformedCode &&
        !(code === "SOURCE_CONTENT_NOT_IMPORTED" && field === source?.importedTable),
    ),
    ...(source === undefined
      ? [
          {
            severity: "error" as const,
            code: "UNSUPPORTED_LPP_SITE_MAPPING",
            message: "LPP site mappings support places.attrs.name or subscriber_places.attrs.name.",
          },
        ]
      : []),
    ...(mapping.name === "places.attrs.name" && migration.links.length > 0
      ? [
          {
            severity: "warning" as const,
            code: "LPP_LINKS_REQUIRE_RF_MAPPING",
            message: `${migration.links.length} LINKPlanner link${migration.links.length === 1 ? " is" : "s are"} retained with exact endpoint and opaque vendor provenance in this preview, but a site mapping persists sites only. Apply the sites first, then preview the same file with a link mapping. No RF values are inferred either way.`,
          },
        ]
      : []),
  ];
  return {
    format: "lpp",
    parserVersion: migration.parserVersion,
    normalizationVersion: "lpp-site-migration@1.1.0",
    source: migration.source,
    mapping,
    accepted: migration.accepted && source !== undefined && records.length > 0,
    records,
    diagnostics,
    diagnosticsTruncated: false,
    statistics: {
      candidateRecords: selectedPlaces.length,
      acceptedRecords: records.length,
      rejectedRecords: migration.diagnostics.filter(
        ({ severity, code }) => severity === "error" && code === source?.malformedCode,
      ).length,
      duplicateRecords: 0,
    },
  };
}
