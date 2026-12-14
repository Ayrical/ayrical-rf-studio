import { sha256Text } from "@ayrical-rf/import-core";
import { assertWgs84Position } from "@ayrical-rf/map-core";

export const ITU_CLIMATE_MAX_BYTES = 40 * 1024 * 1024;
export const ITU_CLIMATE_DATASETS = [
  "p837-8-r001",
  "p530-19-logk",
  "p530-19-dn75",
  "p453-14-dn1km-50",
] as const;
export type ItuClimateDataset = (typeof ITU_CLIMATE_DATASETS)[number];
const COPYRIGHT = "https://www.itu.int/home/copyright/index.html";
const MAPS = {
  "p837-8-r001": {
    fileName: "R001.TXT",
    recommendation: "P.837-8",
    date: "202509",
    rows: 1441,
    columns: 2881,
    latitudeStart: -90,
    latitudeStep: 0.125,
    longitudeStart: -180,
    step: 0.125,
    delimiter: "whitespace",
    quantity: "rainfall-rate-exceeded-0.01-percent-average-year",
    unit: "mm/h",
    min: 0,
    max: 10000,
    modelField: "rain_rate_exceeded_001_mm_h",
    sha256: "360cc6fa81df0403ba00a881cc2e0d58cd67123187dd3244f79273bdb330e553",
  },
  "p530-19-logk": {
    fileName: "LogK.csv",
    recommendation: "P.530-19",
    date: "202509",
    rows: 721,
    columns: 1441,
    latitudeStart: 90,
    latitudeStep: -0.25,
    longitudeStart: -180,
    step: 0.25,
    delimiter: "comma",
    quantity: "log10-geoclimatic-factor-average-worst-month-percent",
    unit: "log10(K %)",
    min: -100,
    max: 2,
    modelField: "geoclimatic_factor_worst_month_percent",
    sha256: "90bfda07292a942322f6ab3052cd7bacc4122e43b4445baf72334ded16db9f38",
  },
  "p530-19-dn75": {
    fileName: "dN75.csv",
    recommendation: "P.530-19",
    date: "202509",
    rows: 721,
    columns: 1441,
    latitudeStart: 90,
    latitudeStep: -0.25,
    longitudeStart: -180,
    step: 0.25,
    delimiter: "comma",
    quantity: "refractivity-increase-lowest-75m-0.1-percent-average-worst-month",
    unit: "N-units",
    min: -1000,
    max: 1000,
    modelField: "refractivity_increase_dnd75_n_units",
    sha256: "ed5235ce3ef401a40f7ad86f5ec441bd6e29f7ac97640b73f00da8708a6ee364",
  },
  "p453-14-dn1km-50": {
    fileName: "DN_50d00_v1.txt",
    recommendation: "P.453-14",
    date: "201908",
    rows: 241,
    columns: 481,
    latitudeStart: 90,
    latitudeStep: -0.75,
    longitudeStart: 0,
    step: 0.75,
    delimiter: "whitespace",
    quantity: "signed-refractivity-gradient-lowest-1km-annual-50-percent-map",
    unit: "N-units/km",
    min: -100000,
    max: 100000,
    modelField: null,
    sha256: "da06713217b9bfbce02769442c2e5045c2a4d35e13bcf6dbed1c4d780ef9de06",
  },
} as const;

export interface ItuClimateLookupInput {
  readonly dataset: ItuClimateDataset;
  readonly latitude: number;
  readonly longitude: number;
  readonly source: {
    readonly file_name: string;
    readonly encoding: "utf8";
    readonly content: string;
    readonly retrieved_at: string;
    readonly sha256?: string | undefined;
    /** Only use a numeric sentinel documented for the supplied file. NaN is also a void. */
    readonly no_data_value?: number | undefined;
  };
}

export interface ClimateGridCorner {
  readonly row: number;
  readonly column: number;
  readonly latitude: number;
  readonly longitude: number;
  readonly value: number | null;
  readonly weight: number;
}

/** Formats are fixed to the actual ITU supplemental files, not caller-defined generic grids. */
export function lookupItuClimate(input: ItuClimateLookupInput) {
  if (!Object.hasOwn(MAPS, input.dataset))
    throw new RangeError("Unsupported ITU climate dataset/version");
  const definition = MAPS[input.dataset];
  assertWgs84Position(input, "lookup");
  const source = input.source;
  if (source.file_name !== definition.fileName || source.encoding !== "utf8")
    throw new TypeError(
      `Expected the original ${definition.fileName} file as UTF-8 for ${definition.recommendation}`,
    );
  if (new Date(source.retrieved_at).toISOString() !== source.retrieved_at)
    throw new TypeError("retrieved_at must be exact UTC ISO-8601");
  if (
    typeof source.content !== "string" ||
    source.content.length > ITU_CLIMATE_MAX_BYTES ||
    new TextEncoder().encode(source.content).length > ITU_CLIMATE_MAX_BYTES
  )
    throw new RangeError(`Climate file exceeds the ${ITU_CLIMATE_MAX_BYTES} byte limit`);
  if (source.no_data_value !== undefined && !Number.isFinite(source.no_data_value))
    throw new TypeError("no_data_value must be finite when supplied");
  const sha256 = sha256Text(source.content);
  if (source.sha256 !== undefined && source.sha256 !== sha256)
    throw new RangeError("Climate file checksum does not match source.sha256");
  const verified = sha256 === definition.sha256;
  // Both antimeridian spellings identify one meridian. Each format carries a duplicate last column.
  const longitude =
    definition.longitudeStart === 0
      ? (input.longitude + 360) % 360
      : input.longitude === 180
        ? -180
        : input.longitude;
  const gridRow = (input.latitude - definition.latitudeStart) / definition.latitudeStep;
  const gridColumn = (longitude - definition.longitudeStart) / definition.step;
  const row = Math.min(Math.floor(gridRow), definition.rows - 2);
  const column = Math.min(Math.floor(gridColumn), definition.columns - 2);
  const dy = gridRow - row;
  const dx = gridColumn - column;
  const corners: ClimateGridCorner[] = [
    { row, column, weight: (1 - dy) * (1 - dx) },
    { row, column: column + 1, weight: (1 - dy) * dx },
    { row: row + 1, column, weight: dy * (1 - dx) },
    { row: row + 1, column: column + 1, weight: dy * dx },
  ].map((corner) => ({
    ...corner,
    latitude: definition.latitudeStart + corner.row * definition.latitudeStep,
    longitude: definition.longitudeStart + corner.column * definition.step,
    value: null,
  }));
  const rows = source.content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  if (rows.length !== definition.rows)
    throw new RangeError(
      `${definition.fileName} requires exactly ${definition.rows} rows; received ${rows.length}`,
    );
  const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  let seamDifferences = 0;
  let seamMaximumDifference = 0;
  for (let r = 0; r < rows.length; r += 1) {
    const line = rows[r]?.trim() ?? "";
    const tokens = definition.delimiter === "comma" ? line.split(",") : line.split(/\s+/);
    if (tokens.length !== definition.columns)
      throw new RangeError(
        `${definition.fileName} row ${r} requires exactly ${definition.columns} columns`,
      );
    let first: number | null = null;
    let last: number | null = null;
    for (let c = 0; c < tokens.length; c += 1) {
      const token = (tokens[c] ?? "").trim();
      if (!numberPattern.test(token) && !/^nan$/i.test(token))
        throw new TypeError(`Invalid climate number at row ${r}, column ${c}`);
      const numeric = Number(token);
      const value = Number.isNaN(numeric) || numeric === source.no_data_value ? null : numeric;
      if (
        value !== null &&
        (!Number.isFinite(value) || value < definition.min || value > definition.max)
      )
        throw new RangeError(
          `Climate value outside ${definition.quantity} input bounds at row ${r}, column ${c}`,
        );
      if (c === 0) first = value;
      if (c === tokens.length - 1) last = value;
      if (r === row || r === row + 1) {
        const index = (r - row) * 2 + c - column;
        if (c === column || c === column + 1)
          corners[index] = { ...(corners[index] as ClimateGridCorner), value };
      }
    }
    if (first !== last) {
      seamDifferences += 1;
      if (first !== null && last !== null)
        seamMaximumDifference = Math.max(seamMaximumDifference, Math.abs(first - last));
    }
  }
  const active = corners.filter((corner) => corner.weight > 0);
  const complete = active.every((corner) => corner.value !== null);
  const gridValue = complete
    ? active.reduce((sum, corner) => sum + (corner.value as number) * corner.weight, 0)
    : null;
  const modelValue =
    gridValue === null ? null : input.dataset === "p530-19-logk" ? 10 ** gridValue : gridValue;
  const modelInputs: Record<string, number> = {};
  if (
    definition.modelField &&
    modelValue !== null &&
    !(input.dataset === "p837-8-r001" && modelValue === 0) &&
    !(input.dataset === "p530-19-dn75" && modelValue < 0)
  )
    modelInputs[definition.modelField] = modelValue;
  const sourceUri = `https://www.itu.int/rec/R-REC-${definition.recommendation}-${definition.date}-I/en`;
  const lookup = {
    dataset: input.dataset,
    recommendation: definition.recommendation,
    file_name: definition.fileName,
    quantity: definition.quantity,
    unit: definition.unit,
    coordinates: { latitude: input.latitude, longitude: input.longitude },
    normalized_longitude: longitude,
    interpolation: "bilinear" as const,
    value: gridValue,
    corners,
    coverage: "global-geographic-grid" as const,
    longitude_seam: {
      differing_rows: seamDifferences,
      maximum_numeric_difference: seamMaximumDifference,
      policy:
        "preserve supplied endpoint values; exact +/-180 uses -180 (P.453 uses 180); no seam repair",
    },
    resolution_degrees: definition.step,
    source_sha256: sha256,
    source_uri: sourceUri,
    retrieved_at: source.retrieved_at,
    source_verification: verified
      ? "matches-reviewed-ITU-file-sha256"
      : "unverified-user-supplied-file",
    ...(source.no_data_value === undefined ? {} : { no_data_value: source.no_data_value }),
    transformation:
      input.dataset === "p530-19-logk"
        ? "10^bilinear(LogK), yielding K in percent"
        : "none; retain stored quantity and units",
  };
  const inputProvenance = {
    source_id: `itu-climate:${input.dataset}:${sha256.slice(0, 16)}`,
    source_type: "import" as const,
    name: `${definition.recommendation} ${definition.fileName}`,
    version: definition.recommendation,
    uri: sourceUri,
    retrieved_at: source.retrieved_at,
    license: `ITU copyright; user-supplied file, redistribution not granted: ${COPYRIGHT}`,
    checksum: `sha256:${sha256}`,
    notes: JSON.stringify(lookup),
  };
  return {
    status: complete ? "calculated" : "missing-data",
    lookup,
    model_inputs: modelInputs,
    input_provenance: [inputProvenance],
    warnings: [
      ...(seamDifferences
        ? [
            `The supplied grid has ${seamDifferences} differing duplicate-longitude rows (maximum numeric difference ${seamMaximumDifference}). Original values are retained; exact +/-180 resolves to the same meridian. Interpolation approaching the seam may differ between its sides.`,
          ]
        : []),
      ...(!verified
        ? [
            "The supplied file does not match the reviewed official-file checksum. Its claimed recommendation/version is not authenticated; review the data source before engineering use.",
          ]
        : []),
      ...(!complete
        ? ["A contributing grid corner is NoData; no climate value or model input was calculated."]
        : []),
      ...(input.dataset === "p453-14-dn1km-50"
        ? [
            "This is the signed P.453 annual 1-km gradient map. It is neither ITM surface refractivity nor P.530-19 dN75; no mapping to those calculators is supplied.",
          ]
        : []),
      ...(input.dataset === "p530-19-dn75" && modelValue !== null && modelValue < 0
        ? [
            "The file yields a negative dN75. It is retained without clamping; the current multipath calculator requires a nonnegative value, so no dN75 model input is supplied.",
          ]
        : []),
      ...(input.dataset === "p837-8-r001" && modelValue === 0
        ? [
            "The map reports zero R0.01; the current rain calculator requires a positive rate, so no rain model input is supplied.",
          ]
        : []),
      ...(input.dataset === "p837-8-r001"
        ? [
            "R0.01 is an average-year, one-minute rain-rate statistic, not current weather, worst-month availability, or a determination of precipitation phase.",
          ]
        : input.dataset.startsWith("p530-")
          ? [
              "For P.530 LogK and dN75, supply the path centre coordinates, not an arbitrary endpoint.",
            ]
          : []),
    ],
  };
}
