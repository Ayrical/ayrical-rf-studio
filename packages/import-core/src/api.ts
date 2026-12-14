import { parseCsv } from "./csv.js";
import { DiagnosticCollector } from "./diagnostics.js";
import { parseGeoJson } from "./geojson.js";
import { resolveLimits } from "./limits.js";
import { assertMappingConfiguration, normalizeRecords, validateMapping } from "./normalize.js";
import type { ParsedGeoJsonImport, ParsedImport } from "./raw.js";
import { decodeSource } from "./source.js";
import type {
  CsvInspection,
  GeoJsonInspection,
  ImportInspection,
  ImportPreview,
  ImportSource,
  InspectOptions,
  PreviewOptions,
  StructuredImportFormat,
} from "./types.js";

export const CSV_PARSER_VERSION = "csv-rfc4180@1.0.0";
export const GEOJSON_PARSER_VERSION = "geojson-featurecollection@1.0.0";
export const NORMALIZATION_VERSION = "normalized-network-records@1.1.0";

interface PreparedCsv {
  readonly parsed: ParsedImport & { readonly hasUtf8Bom: boolean };
  readonly source: ReturnType<typeof decodeSource>["fingerprint"];
  readonly diagnostics: DiagnosticCollector;
  readonly decodeFailed: boolean;
}

interface PreparedGeoJson {
  readonly parsed: ParsedGeoJsonImport;
  readonly source: ReturnType<typeof decodeSource>["fingerprint"];
  readonly diagnostics: DiagnosticCollector;
  readonly decodeFailed: boolean;
}

function emptyParsedImport(): ParsedImport {
  return { detectedFields: [], records: [], recordCount: 0, fatal: true };
}

function prepareCsv(source: ImportSource, options: InspectOptions): PreparedCsv {
  const limits = resolveLimits(options.limits);
  const diagnostics = new DiagnosticCollector(limits.maxDiagnostics);
  const decoded = decodeSource(source, limits);
  diagnostics.addAll(decoded.diagnostics);
  if (decoded.text === null) {
    return {
      parsed: { ...emptyParsedImport(), hasUtf8Bom: false },
      source: decoded.fingerprint,
      diagnostics,
      decodeFailed: true,
    };
  }
  const hasUtf8Bom =
    source.bytes[0] === 0xef && source.bytes[1] === 0xbb && source.bytes[2] === 0xbf;
  return {
    parsed: { ...parseCsv(decoded.text, limits, diagnostics), hasUtf8Bom },
    source: decoded.fingerprint,
    diagnostics,
    decodeFailed: false,
  };
}

function prepareGeoJson(source: ImportSource, options: InspectOptions): PreparedGeoJson {
  const limits = resolveLimits(options.limits);
  const diagnostics = new DiagnosticCollector(limits.maxDiagnostics);
  const decoded = decodeSource(source, limits);
  diagnostics.addAll(decoded.diagnostics);
  if (decoded.text === null) {
    return {
      parsed: { ...emptyParsedImport(), geometryTypes: [] },
      source: decoded.fingerprint,
      diagnostics,
      decodeFailed: true,
    };
  }
  return {
    parsed: parseGeoJson(decoded.text, limits, diagnostics),
    source: decoded.fingerprint,
    diagnostics,
    decodeFailed: false,
  };
}

export function inspectCsv(source: ImportSource, options: InspectOptions = {}): CsvInspection {
  const prepared = prepareCsv(source, options);
  return {
    format: "csv",
    parserVersion: CSV_PARSER_VERSION,
    source: prepared.source,
    accepted: !prepared.decodeFailed && !prepared.parsed.fatal,
    recordCount: prepared.parsed.recordCount,
    detectedFields: prepared.parsed.detectedFields,
    diagnostics: prepared.diagnostics.values,
    diagnosticsTruncated: prepared.diagnostics.truncated,
    delimiter: ",",
    hasUtf8Bom: prepared.parsed.hasUtf8Bom,
  };
}

export function inspectGeoJson(
  source: ImportSource,
  options: InspectOptions = {},
): GeoJsonInspection {
  const prepared = prepareGeoJson(source, options);
  return {
    format: "geojson",
    parserVersion: GEOJSON_PARSER_VERSION,
    source: prepared.source,
    accepted: !prepared.decodeFailed && !prepared.parsed.fatal,
    recordCount: prepared.parsed.recordCount,
    detectedFields: prepared.parsed.detectedFields,
    diagnostics: prepared.diagnostics.values,
    diagnosticsTruncated: prepared.diagnostics.truncated,
    geometryTypes: prepared.parsed.geometryTypes,
  };
}

export function inspectImport(
  source: ImportSource,
  format: StructuredImportFormat,
  options: InspectOptions = {},
): ImportInspection {
  return format === "csv" ? inspectCsv(source, options) : inspectGeoJson(source, options);
}

function previewPrepared(
  format: StructuredImportFormat,
  parserVersion: string,
  prepared: PreparedCsv | PreparedGeoJson,
  options: PreviewOptions,
): ImportPreview {
  if (prepared.decodeFailed || prepared.parsed.fatal) {
    return {
      format,
      parserVersion,
      normalizationVersion: NORMALIZATION_VERSION,
      source: prepared.source,
      mapping: options.mapping,
      accepted: false,
      records: [],
      diagnostics: prepared.diagnostics.values,
      diagnosticsTruncated: prepared.diagnostics.truncated,
      statistics: {
        candidateRecords: prepared.parsed.recordCount,
        acceptedRecords: 0,
        rejectedRecords: prepared.parsed.recordCount,
        duplicateRecords: 0,
      },
    };
  }
  const mappingValid = validateMapping(
    options.mapping,
    prepared.parsed.detectedFields,
    prepared.diagnostics,
  );
  if (!mappingValid) {
    return {
      format,
      parserVersion,
      normalizationVersion: NORMALIZATION_VERSION,
      source: prepared.source,
      mapping: options.mapping,
      accepted: false,
      records: [],
      diagnostics: prepared.diagnostics.values,
      diagnosticsTruncated: prepared.diagnostics.truncated,
      statistics: {
        candidateRecords: prepared.parsed.recordCount,
        acceptedRecords: 0,
        rejectedRecords: prepared.parsed.recordCount,
        duplicateRecords: 0,
      },
    };
  }
  const normalized = normalizeRecords(
    prepared.parsed.records,
    options.mapping,
    prepared.diagnostics,
  );
  return {
    format,
    parserVersion,
    normalizationVersion: NORMALIZATION_VERSION,
    source: prepared.source,
    mapping: options.mapping,
    accepted: true,
    records: normalized.records,
    diagnostics: prepared.diagnostics.values,
    diagnosticsTruncated: prepared.diagnostics.truncated,
    statistics: {
      candidateRecords: prepared.parsed.recordCount,
      acceptedRecords: normalized.records.length,
      rejectedRecords: normalized.rejectedRecords,
      duplicateRecords: normalized.duplicateRecords,
    },
  };
}

export function previewCsv(source: ImportSource, options: PreviewOptions): ImportPreview {
  assertMappingConfiguration(options.mapping);
  return previewPrepared("csv", CSV_PARSER_VERSION, prepareCsv(source, options), options);
}

export function previewGeoJson(source: ImportSource, options: PreviewOptions): ImportPreview {
  assertMappingConfiguration(options.mapping);
  return previewPrepared(
    "geojson",
    GEOJSON_PARSER_VERSION,
    prepareGeoJson(source, options),
    options,
  );
}

export function previewImport(
  source: ImportSource,
  format: StructuredImportFormat,
  options: PreviewOptions,
): ImportPreview {
  return format === "csv" ? previewCsv(source, options) : previewGeoJson(source, options);
}
