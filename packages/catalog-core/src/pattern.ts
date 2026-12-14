import type { AntennaPatternPoint, CatalogDiagnostic, PatternCut } from "./types.js";

export interface PatternParseOptions {
  readonly angleUnit: "degrees" | "radians";
  readonly valueUnit: "dB";
  readonly valueConvention: "attenuation" | "relative-gain";
  readonly maxCharacters?: number;
  readonly maxRows?: number;
}

export interface PatternParseResult {
  readonly accepted: boolean;
  readonly points: readonly AntennaPatternPoint[];
  readonly diagnostics: readonly CatalogDiagnostic[];
  readonly detectedColumns: readonly string[];
}

const ANGLE_COLUMNS = ["angle", "angle_deg", "angle_degrees", "degrees"];
const AZIMUTH_ANGLE_COLUMNS = ["azimuth_angle", "azimuth_deg", "az_angle_deg"];
const ELEVATION_ANGLE_COLUMNS = ["elevation_angle", "elevation_deg", "el_angle_deg"];
const AZIMUTH_VALUE_COLUMNS = [
  "azimuth_db",
  "azimuth_attenuation_db",
  "azimuth_relative_gain_db",
  "horizontal_db",
];
const ELEVATION_VALUE_COLUMNS = [
  "elevation_db",
  "elevation_attenuation_db",
  "elevation_relative_gain_db",
  "vertical_db",
];

function requirePatternPoints(
  points: readonly AntennaPatternPoint[],
  diagnostics: CatalogDiagnostic[],
): void {
  if (points.length === 0)
    diagnostics.push({
      severity: "error",
      code: "PATTERN_POINTS_REQUIRED",
      message: "At least one valid pattern point is required.",
    });
}

function normalizedAngle(value: number, unit: PatternParseOptions["angleUnit"]): number {
  const degrees = unit === "radians" ? (value * 180) / Math.PI : value;
  return ((degrees % 360) + 360) % 360;
}

function findColumn(headers: readonly string[], aliases: readonly string[]): number {
  return headers.findIndex((header) => aliases.includes(header));
}

function csvRows(text: string, diagnostics: CatalogDiagnostic[], maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  const pushField = (): void => {
    row.push(field);
    field = "";
    closedQuote = false;
  };
  const pushRow = (): boolean => {
    pushField();
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
    if (rows.length > maxRows + 1) {
      diagnostics.push({
        severity: "error",
        code: "PATTERN_TOO_MANY_ROWS",
        message: `Pattern exceeds ${maxRows} data rows.`,
      });
      return false;
    }
    return true;
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] as string;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else field += character;
    } else if (closedQuote && character !== "," && character !== "\n" && character !== "\r") {
      diagnostics.push({
        severity: "error",
        code: "PATTERN_CSV_MALFORMED",
        message: "Unexpected character after closing quote.",
      });
      return rows;
    } else if (character === '"') {
      if (field !== "") {
        diagnostics.push({
          severity: "error",
          code: "PATTERN_CSV_MALFORMED",
          message: "Quote must begin an empty field.",
        });
        return rows;
      }
      quoted = true;
    } else if (character === ",") pushField();
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      if (!pushRow()) return rows;
    } else field += character;
  }
  if (quoted)
    diagnostics.push({
      severity: "error",
      code: "PATTERN_CSV_MALFORMED",
      message: "CSV ends inside a quoted field.",
    });
  else if (field !== "" || row.length > 0 || closedQuote) pushRow();
  return rows;
}

function addPoint(
  points: AntennaPatternPoint[],
  seen: Set<string>,
  cut: PatternCut,
  rawAngle: string,
  rawValue: string,
  options: PatternParseOptions,
  diagnostics: CatalogDiagnostic[],
  row: number,
): void {
  if (rawAngle.trim() === "" && rawValue.trim() === "") return;
  if (rawAngle.trim() === "" || rawValue.trim() === "") {
    diagnostics.push({
      severity: "error",
      code: "PATTERN_VALUE_INVALID",
      message: "Pattern angle and value must both be present.",
      row,
    });
    return;
  }
  const angle = Number(rawAngle);
  const value = Number(rawValue);
  if (!Number.isFinite(angle) || !Number.isFinite(value)) {
    diagnostics.push({
      severity: "error",
      code: "PATTERN_VALUE_INVALID",
      message: "Pattern angle and value must be finite numbers.",
      row,
    });
    return;
  }
  const angleDegrees = normalizedAngle(angle, options.angleUnit);
  const key = `${cut}:${angleDegrees.toFixed(9)}`;
  if (seen.has(key)) {
    diagnostics.push({
      severity: "error",
      code: "DUPLICATE_PATTERN_ANGLE",
      message: `${cut} cut repeats normalized angle ${angleDegrees}.`,
      row,
    });
    return;
  }
  if (options.valueConvention === "attenuation" && value < 0)
    diagnostics.push({
      severity: "warning",
      code: "NEGATIVE_ATTENUATION",
      message: "Attenuation value is negative; confirm the declared value convention.",
      row,
    });
  seen.add(key);
  points.push({
    cut,
    angleDegrees,
    relativeGainDb: options.valueConvention === "attenuation" ? -value : value,
  });
}

export function parseAntennaPatternCsv(
  text: string,
  options: PatternParseOptions,
): PatternParseResult {
  const diagnostics: CatalogDiagnostic[] = [];
  const maxCharacters = options.maxCharacters ?? 5_000_000;
  const maxRows = options.maxRows ?? 100_000;
  if (
    (options.angleUnit !== "degrees" && options.angleUnit !== "radians") ||
    options.valueUnit !== "dB" ||
    (options.valueConvention !== "attenuation" && options.valueConvention !== "relative-gain")
  )
    throw new Error("Pattern parsing requires explicit supported units and value convention.");
  if (
    !Number.isSafeInteger(maxCharacters) ||
    maxCharacters <= 0 ||
    maxCharacters > 50_000_000 ||
    !Number.isSafeInteger(maxRows) ||
    maxRows <= 0 ||
    maxRows > 1_000_000
  )
    throw new Error("Invalid antenna pattern safety limits.");
  if (text.length > maxCharacters)
    return {
      accepted: false,
      points: [],
      diagnostics: [
        {
          severity: "error",
          code: "PATTERN_TOO_LARGE",
          message: `Pattern exceeds ${maxCharacters} characters.`,
        },
      ],
      detectedColumns: [],
    };
  const rows = csvRows(text, diagnostics, maxRows);
  const header = rows[0]?.map((value) => value.trim().toLowerCase().replaceAll(" ", "_"));
  if (header === undefined)
    return {
      accepted: false,
      points: [],
      diagnostics: [
        ...diagnostics,
        {
          severity: "error",
          code: "PATTERN_HEADER_REQUIRED",
          message: "Pattern CSV requires a header.",
        },
      ],
      detectedColumns: [],
    };
  const sharedAngle = findColumn(header, ANGLE_COLUMNS);
  const azimuthAngle = findColumn(header, AZIMUTH_ANGLE_COLUMNS);
  const elevationAngle = findColumn(header, ELEVATION_ANGLE_COLUMNS);
  const azimuthValue = findColumn(header, AZIMUTH_VALUE_COLUMNS);
  const elevationValue = findColumn(header, ELEVATION_VALUE_COLUMNS);
  if (
    (azimuthValue < 0 && elevationValue < 0) ||
    (sharedAngle < 0 && azimuthAngle < 0 && elevationAngle < 0)
  )
    diagnostics.push({
      severity: "error",
      code: "PATTERN_COLUMNS_UNRECOGNIZED",
      message: "Expected common angle and azimuth/elevation dB columns.",
    });
  const points: AntennaPatternPoint[] = [];
  const seen = new Set<string>();
  rows.slice(1).forEach((rowValues, index) => {
    if (rowValues.length !== header.length) {
      diagnostics.push({
        severity: "error",
        code: "PATTERN_COLUMN_COUNT",
        message: "Pattern row does not match header column count.",
        row: index + 2,
      });
      return;
    }
    if (azimuthValue >= 0)
      addPoint(
        points,
        seen,
        "azimuth",
        rowValues[azimuthAngle >= 0 ? azimuthAngle : sharedAngle] ?? "",
        rowValues[azimuthValue] ?? "",
        options,
        diagnostics,
        index + 2,
      );
    if (elevationValue >= 0)
      addPoint(
        points,
        seen,
        "elevation",
        rowValues[elevationAngle >= 0 ? elevationAngle : sharedAngle] ?? "",
        rowValues[elevationValue] ?? "",
        options,
        diagnostics,
        index + 2,
      );
  });
  requirePatternPoints(points, diagnostics);
  return {
    accepted: !diagnostics.some(({ severity }) => severity === "error"),
    points,
    diagnostics,
    detectedColumns: header,
  };
}

interface JsonPatternDocument {
  readonly angleUnit: "degrees" | "radians";
  readonly valueUnit: "dB";
  readonly valueConvention: "attenuation" | "relative-gain";
  readonly azimuth?: readonly { readonly angle: number; readonly value: number }[];
  readonly elevation?: readonly { readonly angle: number; readonly value: number }[];
}

export function parseAntennaPatternJson(
  text: string,
  maxCharacters = 5_000_000,
): PatternParseResult {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters <= 0 || maxCharacters > 50_000_000)
    throw new Error("Invalid antenna pattern safety limit.");
  if (text.length > maxCharacters)
    return {
      accepted: false,
      points: [],
      diagnostics: [
        {
          severity: "error",
          code: "PATTERN_TOO_LARGE",
          message: `Pattern exceeds ${maxCharacters} characters.`,
        },
      ],
      detectedColumns: [],
    };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {
      accepted: false,
      points: [],
      diagnostics: [
        { severity: "error", code: "PATTERN_JSON_INVALID", message: "Pattern is not valid JSON." },
      ],
      detectedColumns: [],
    };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {
      accepted: false,
      points: [],
      diagnostics: [
        {
          severity: "error",
          code: "PATTERN_JSON_SHAPE",
          message: "Pattern JSON must be an object.",
        },
      ],
      detectedColumns: [],
    };
  const document = value as Partial<JsonPatternDocument>;
  if (
    (document.angleUnit !== "degrees" && document.angleUnit !== "radians") ||
    document.valueUnit !== "dB" ||
    (document.valueConvention !== "attenuation" && document.valueConvention !== "relative-gain")
  )
    return {
      accepted: false,
      points: [],
      diagnostics: [
        {
          severity: "error",
          code: "PATTERN_UNITS_REQUIRED",
          message: "JSON requires explicit angleUnit, valueUnit=dB, and valueConvention.",
        },
      ],
      detectedColumns: [],
    };
  const diagnostics: CatalogDiagnostic[] = [];
  const points: AntennaPatternPoint[] = [];
  const seen = new Set<string>();
  for (const cut of ["azimuth", "elevation"] as const) {
    const entries = document[cut];
    if (entries === undefined) continue;
    if (!Array.isArray(entries) || entries.length > 100_000) {
      diagnostics.push({
        severity: "error",
        code: "PATTERN_JSON_SHAPE",
        message: `${cut} must be a bounded array.`,
      });
      continue;
    }
    entries.forEach((entry, index) => {
      if (
        typeof entry !== "object" ||
        entry === null ||
        typeof entry.angle !== "number" ||
        typeof entry.value !== "number"
      )
        diagnostics.push({
          severity: "error",
          code: "PATTERN_VALUE_INVALID",
          message: `${cut} entry must contain numeric angle and value.`,
          row: index + 1,
        });
      else
        addPoint(
          points,
          seen,
          cut,
          String(entry.angle),
          String(entry.value),
          document as PatternParseOptions,
          diagnostics,
          index + 1,
        );
    });
  }
  requirePatternPoints(points, diagnostics);
  return {
    accepted: !diagnostics.some(({ severity }) => severity === "error"),
    points,
    diagnostics,
    detectedColumns: [],
  };
}

export interface PreparedAntennaPattern {
  readonly azimuth: readonly AntennaPatternPoint[];
  readonly elevation: readonly AntennaPatternPoint[];
}

function preparePatternCut(
  points: readonly AntennaPatternPoint[],
  cut: PatternCut,
): readonly AntennaPatternPoint[] {
  const selected = points
    .filter((point) => point.cut === cut)
    .sort((a, b) => a.angleDegrees - b.angleDegrees);
  if (
    selected.some(
      (point) => !Number.isFinite(point.angleDegrees) || !Number.isFinite(point.relativeGainDb),
    )
  )
    throw new Error("Pattern points must be finite.");
  if (
    selected.some(
      (point, index) =>
        index > 0 &&
        Math.abs(point.angleDegrees - (selected[index - 1] as AntennaPatternPoint).angleDegrees) <
          1e-9,
    )
  )
    throw new Error("Pattern cut contains duplicate angles.");
  return Object.freeze(selected.map((point) => Object.freeze({ ...point })));
}

/** Sort and validate both cuts once for repeated interpolation queries. */
export function prepareAntennaPattern(
  points: readonly AntennaPatternPoint[] | undefined,
): PreparedAntennaPattern | null {
  if (points === undefined) return null;
  return Object.freeze({
    azimuth: preparePatternCut(points, "azimuth"),
    elevation: preparePatternCut(points, "elevation"),
  });
}

function interpolatePreparedCut(
  selected: readonly AntennaPatternPoint[],
  angleDegrees: number,
): number | null {
  const query = normalizedAngle(angleDegrees, "degrees");
  const exact = selected.find((point) => Math.abs(point.angleDegrees - query) < 1e-9);
  if (exact) return exact.relativeGainDb;
  const upperIndex = selected.findIndex((point) => point.angleDegrees > query);
  const lower =
    upperIndex <= 0
      ? (selected.at(-1) as AntennaPatternPoint)
      : (selected[upperIndex - 1] as AntennaPatternPoint);
  const upper =
    upperIndex <= 0
      ? (selected[0] as AntennaPatternPoint)
      : (selected[upperIndex] as AntennaPatternPoint);
  const lowerAngle = upperIndex <= 0 ? lower.angleDegrees - 360 : lower.angleDegrees;
  const upperAngle = upper.angleDegrees;
  const adjustedQuery = upperIndex <= 0 && query > upper.angleDegrees ? query - 360 : query;
  const ratio = (adjustedQuery - lowerAngle) / (upperAngle - lowerAngle);
  return lower.relativeGainDb + ratio * (upper.relativeGainDb - lower.relativeGainDb);
}

/** Query a prepared pattern without sorting or re-validating its points. */
export function interpolatePreparedPattern(
  pattern: PreparedAntennaPattern,
  cut: PatternCut,
  angleDegrees: number,
): number | null {
  if (!Number.isFinite(angleDegrees)) throw new Error("Query angle must be finite.");
  const selected = pattern[cut];
  if (selected.length === 0) return null;
  if (selected.length === 1) return (selected[0] as AntennaPatternPoint).relativeGainDb;
  return interpolatePreparedCut(selected, angleDegrees);
}

export function interpolatePattern(
  points: readonly AntennaPatternPoint[] | undefined,
  cut: PatternCut,
  angleDegrees: number,
): number | null {
  if (points === undefined) return null;
  if (!Number.isFinite(angleDegrees)) throw new Error("Query angle must be finite.");
  const selected = preparePatternCut(points, cut);
  if (selected.length === 0) return null;
  if (selected.length === 1) return (selected[0] as AntennaPatternPoint).relativeGainDb;
  return interpolatePreparedCut(selected, angleDegrees);
}
