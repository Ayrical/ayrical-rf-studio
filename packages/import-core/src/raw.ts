import type { GeoJsonGeometryType } from "./types.js";

export interface RawPointGeometry {
  readonly longitude: number;
  readonly latitude: number;
}

export interface RawImportRecord {
  readonly index: number;
  readonly sourceLine?: number;
  readonly values: ReadonlyMap<string, unknown>;
  readonly pointGeometry?: RawPointGeometry;
  readonly valid: boolean;
}

export interface ParsedImport {
  readonly detectedFields: readonly string[];
  readonly records: readonly RawImportRecord[];
  readonly recordCount: number;
  readonly fatal: boolean;
}

export interface ParsedGeoJsonImport extends ParsedImport {
  readonly geometryTypes: readonly GeoJsonGeometryType[];
}
