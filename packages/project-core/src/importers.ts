import type { Provenance, Site } from "./domain.js";
import { cloneJson } from "./serialization.js";
import { assertEntity } from "./validation.js";

export interface SiteImportContext {
  scenarioId: string;
  provenance: Provenance;
}

export interface CsvSiteColumnMapping {
  id: string;
  name: string;
  latitude: string;
  longitude: string;
  altitudeM: string;
  structureHeightM: string;
  address: string;
  tags: string;
}

const DEFAULT_COLUMNS: CsvSiteColumnMapping = {
  id: "id",
  name: "name",
  latitude: "latitude",
  longitude: "longitude",
  altitudeM: "altitude_m",
  structureHeightM: "structure_height_m",
  address: "address",
  tags: "tags",
};

function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && field.length === 0) quoted = true;
    else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field);
      field = "";
      if (row.some((entry) => entry.length > 0)) rows.push(row);
      row = [];
    } else field += character;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field");
  row.push(field);
  if (row.some((entry) => entry.length > 0)) rows.push(row);
  return rows;
}

function finiteNumber(value: string | undefined, field: string, row: number): number {
  const parsed = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isFinite(parsed))
    throw new Error(`CSV row ${row}: '${field}' must be a finite number`);
  return parsed;
}

export function importSitesFromCsv(
  csv: string,
  context: SiteImportContext,
  mapping: Partial<CsvSiteColumnMapping> = {},
): Site[] {
  const columns = { ...DEFAULT_COLUMNS, ...mapping };
  const rows = parseCsvRows(csv);
  const header = rows.shift()?.map((entry) => entry.trim());
  if (!header) throw new Error("CSV must contain a header row");
  for (const required of [columns.id, columns.name, columns.latitude, columns.longitude]) {
    if (!header.includes(required)) throw new Error(`CSV is missing required column '${required}'`);
  }
  const sites: Site[] = [];
  const ids = new Set<string>();
  rows.forEach((row, rowIndex) => {
    const record = Object.fromEntries(header.map((name, index) => [name, row[index]?.trim()]));
    const id = record[columns.id];
    const name = record[columns.name];
    if (!id || !name) throw new Error(`CSV row ${rowIndex + 2}: id and name must not be empty`);
    if (ids.has(id)) throw new Error(`CSV row ${rowIndex + 2}: duplicate site ID '${id}'`);
    ids.add(id);
    const altitude = record[columns.altitudeM];
    const height = record[columns.structureHeightM];
    const address = record[columns.address];
    const tags = record[columns.tags];
    const site: Site = {
      id,
      scenarioId: context.scenarioId,
      name,
      location: {
        latitude: finiteNumber(record[columns.latitude], columns.latitude, rowIndex + 2),
        longitude: finiteNumber(record[columns.longitude], columns.longitude, rowIndex + 2),
        ...(altitude ? { altitudeM: finiteNumber(altitude, columns.altitudeM, rowIndex + 2) } : {}),
      },
      ...(height
        ? { structureHeightM: finiteNumber(height, columns.structureHeightM, rowIndex + 2) }
        : {}),
      ...(address ? { address } : {}),
      tags: tags
        ? tags
            .split(";")
            .map((tag) => tag.trim())
            .filter(Boolean)
        : [],
      provenance: cloneJson(context.provenance),
    };
    assertEntity("site", site);
    sites.push(site);
  });
  return sites;
}

export function importSitesFromGeoJson(value: unknown, context: SiteImportContext): Site[] {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("GeoJSON root must be an object");
  const root = value as Record<string, unknown>;
  if (root.type !== "FeatureCollection" || !Array.isArray(root.features))
    throw new Error("GeoJSON must be a FeatureCollection");
  const ids = new Set<string>();
  return root.features.map((rawFeature, index) => {
    if (typeof rawFeature !== "object" || rawFeature === null || Array.isArray(rawFeature))
      throw new Error(`GeoJSON feature ${index} must be an object`);
    const feature = rawFeature as Record<string, unknown>;
    const geometry = feature.geometry as Record<string, unknown> | undefined;
    if (geometry?.type !== "Point" || !Array.isArray(geometry.coordinates))
      throw new Error(`GeoJSON feature ${index} must have Point geometry`);
    const [longitude, latitude, altitude] = geometry.coordinates;
    if (typeof longitude !== "number" || typeof latitude !== "number")
      throw new Error(`GeoJSON feature ${index} has invalid coordinates`);
    const properties =
      typeof feature.properties === "object" &&
      feature.properties !== null &&
      !Array.isArray(feature.properties)
        ? (feature.properties as Record<string, unknown>)
        : {};
    const id = typeof feature.id === "string" ? feature.id : properties.id;
    const name = properties.name;
    if (typeof id !== "string" || typeof name !== "string")
      throw new Error(`GeoJSON feature ${index} requires string id and name`);
    if (ids.has(id)) throw new Error(`GeoJSON contains duplicate site ID '${id}'`);
    ids.add(id);
    const site: Site = {
      id,
      scenarioId: context.scenarioId,
      name,
      location: {
        latitude,
        longitude,
        ...(typeof altitude === "number" ? { altitudeM: altitude } : {}),
      },
      ...(typeof properties.structure_height_m === "number"
        ? { structureHeightM: properties.structure_height_m }
        : {}),
      ...(typeof properties.address === "string" ? { address: properties.address } : {}),
      tags: Array.isArray(properties.tags)
        ? properties.tags.filter((tag): tag is string => typeof tag === "string")
        : [],
      provenance: cloneJson(context.provenance),
    };
    assertEntity("site", site);
    return site;
  });
}
