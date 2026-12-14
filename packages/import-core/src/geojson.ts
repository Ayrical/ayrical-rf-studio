import { type DiagnosticCollector, isFormulaLike } from "./diagnostics.js";
import type { ParsedGeoJsonImport, RawImportRecord, RawPointGeometry } from "./raw.js";
import type { GeoJsonGeometryType, ImportLimits } from "./types.js";

const KNOWN_GEOMETRY_TYPES = new Set<GeoJsonGeometryType>([
  "GeometryCollection",
  "LineString",
  "MultiLineString",
  "MultiPoint",
  "MultiPolygon",
  "Point",
  "Polygon",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function geometryType(value: unknown): GeoJsonGeometryType {
  if (value === null) return "null";
  if (!isObject(value) || typeof value.type !== "string") return "unknown";
  return KNOWN_GEOMETRY_TYPES.has(value.type as GeoJsonGeometryType)
    ? (value.type as GeoJsonGeometryType)
    : "unknown";
}

function pointGeometry(value: unknown): RawPointGeometry | undefined {
  if (!isObject(value) || value.type !== "Point" || !Array.isArray(value.coordinates)) {
    return undefined;
  }
  const longitude = value.coordinates[0];
  const latitude = value.coordinates[1];
  return typeof longitude === "number" && typeof latitude === "number"
    ? { longitude, latitude }
    : undefined;
}

export function parseGeoJson(
  text: string,
  limits: ImportLimits,
  diagnostics: DiagnosticCollector,
): ParsedGeoJsonImport {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    diagnostics.add({
      severity: "error",
      code: "INVALID_JSON",
      message: "Source is not valid JSON.",
    });
    return {
      detectedFields: [],
      records: [],
      recordCount: 0,
      fatal: true,
      geometryTypes: [],
    };
  }
  if (
    !isObject(document) ||
    document.type !== "FeatureCollection" ||
    !Array.isArray(document.features)
  ) {
    diagnostics.add({
      severity: "error",
      code: "INVALID_GEOJSON_ROOT",
      message: "GeoJSON root must be a FeatureCollection with a features array.",
    });
    return {
      detectedFields: [],
      records: [],
      recordCount: 0,
      fatal: true,
      geometryTypes: [],
    };
  }
  if (document.features.length > limits.maxRecords) {
    diagnostics.add({
      severity: "error",
      code: "TOO_MANY_RECORDS",
      message: `GeoJSON has ${document.features.length} features; the limit is ${limits.maxRecords}.`,
    });
    return {
      detectedFields: [],
      records: [],
      recordCount: document.features.length,
      fatal: true,
      geometryTypes: [],
    };
  }

  const detectedFields = new Set<string>();
  const detectedGeometryTypes = new Set<GeoJsonGeometryType>();
  let tooManyDetectedFields = false;
  const records: RawImportRecord[] = document.features.map((feature, recordIndex) => {
    if (!isObject(feature) || feature.type !== "Feature") {
      diagnostics.add({
        severity: "error",
        code: "INVALID_FEATURE",
        message: "Feature collection member must be a GeoJSON Feature object.",
        recordIndex,
      });
      return { index: recordIndex, values: new Map(), valid: false };
    }
    const type = geometryType(feature.geometry);
    detectedGeometryTypes.add(type);
    if (type === "unknown") {
      diagnostics.add({
        severity: "error",
        code: "INVALID_GEOMETRY",
        message: "Feature geometry is missing or has an unsupported type declaration.",
        recordIndex,
        field: "geometry",
      });
    }
    const properties = feature.properties;
    if (properties !== null && !isObject(properties)) {
      diagnostics.add({
        severity: "error",
        code: "INVALID_PROPERTIES",
        message: "Feature properties must be an object or null.",
        recordIndex,
        field: "properties",
      });
      return { index: recordIndex, values: new Map(), valid: false };
    }
    const values = new Map<string, unknown>();
    let valid = type !== "unknown";
    const point = pointGeometry(feature.geometry);
    if (type === "Point" && point === undefined) {
      diagnostics.add({
        severity: "error",
        code: "INVALID_POINT_COORDINATES",
        message: "Point geometry must contain numeric longitude and latitude coordinates.",
        recordIndex,
        field: "geometry.coordinates",
      });
      valid = false;
    }
    if (properties !== null) {
      for (const [field, value] of Object.entries(properties)) {
        if (field.includes("\u0000")) {
          diagnostics.add({
            severity: "error",
            code: "NUL_CHARACTER",
            message: "Property name contains a NUL character.",
            recordIndex,
            field,
          });
          valid = false;
        }
        if (!detectedFields.has(field) && detectedFields.size >= limits.maxColumns) {
          tooManyDetectedFields = true;
        } else {
          detectedFields.add(field);
        }
        values.set(field, value);
        if (typeof value === "string") {
          if (value.length > limits.maxFieldLength) {
            diagnostics.add({
              severity: "error",
              code: "FIELD_TOO_LONG",
              message: `Property exceeds the ${limits.maxFieldLength}-character limit.`,
              recordIndex,
              field,
            });
            valid = false;
          }
          if (value.includes("\u0000")) {
            diagnostics.add({
              severity: "error",
              code: "NUL_CHARACTER",
              message:
                "Property contains a NUL character, which is not accepted in normalized data.",
              recordIndex,
              field,
            });
            valid = false;
          }
          if (isFormulaLike(value)) {
            diagnostics.add({
              severity: "warning",
              code: "FORMULA_INJECTION_RISK",
              message:
                "Property begins with a spreadsheet formula marker; escape it before spreadsheet export.",
              recordIndex,
              field,
            });
          }
        }
      }
    }
    const tooManyProperties = values.size > limits.maxColumns;
    if (tooManyProperties) {
      diagnostics.add({
        severity: "error",
        code: "TOO_MANY_COLUMNS",
        message: `Feature has ${values.size} properties; the limit is ${limits.maxColumns}.`,
        recordIndex,
      });
      valid = false;
    }
    return {
      index: recordIndex,
      values,
      ...(point === undefined ? {} : { pointGeometry: point }),
      valid,
    };
  });

  if (tooManyDetectedFields) {
    diagnostics.add({
      severity: "error",
      code: "TOO_MANY_DETECTED_FIELDS",
      message: `Feature collection has more than ${limits.maxColumns} distinct property names.`,
    });
  }

  return {
    detectedFields: [...detectedFields],
    records,
    recordCount: records.length,
    fatal: tooManyDetectedFields,
    geometryTypes: [...detectedGeometryTypes],
  };
}
