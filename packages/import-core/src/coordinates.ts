export type CoordinateAxis = "latitude" | "longitude";

export class CoordinateParseError extends Error {
  constructor(
    message: string,
    readonly code?: "ambiguous-order",
  ) {
    super(message);
    this.name = "CoordinateParseError";
  }
}

function axisHemisphere(axis: CoordinateAxis, hemisphere: string): boolean {
  return axis === "latitude"
    ? hemisphere === "N" || hemisphere === "S"
    : hemisphere === "E" || hemisphere === "W";
}

function rangeFor(axis: CoordinateAxis): number {
  return axis === "latitude" ? 90 : 180;
}

// Coordinate strings are short; a generous cap bounds untrusted input so the
// symbol/number scanners below can never be handed a pathological payload.
const MAX_COORDINATE_LENGTH = 128;

function normalizeSymbols(value: string): string {
  if (value.length > MAX_COORDINATE_LENGTH)
    throw new CoordinateParseError("Coordinate value is too long to parse.");
  return value
    .normalize("NFKC")
    .replace(/[º˚]/gu, "°")
    .replace(/[′’‘]/gu, "'")
    .replace(/[″“”]/gu, '"')
    .trim()
    .toUpperCase();
}

export function parseCoordinate(value: string, axis: CoordinateAxis): number {
  const normalized = normalizeSymbols(value);
  const label = axis === "latitude" ? "Latitude" : "Longitude";
  if (!normalized) throw new CoordinateParseError(`${label} is required.`);
  const hemisphereMatch = /([NSEW])\s*$/u.exec(normalized);
  const hemisphere = hemisphereMatch?.[1];
  if (hemisphere && !axisHemisphere(axis, hemisphere))
    throw new CoordinateParseError(`${hemisphere} is not a valid ${axis} hemisphere`);
  const body = hemisphere ? normalized.slice(0, hemisphereMatch.index).trim() : normalized;
  const explicitSign = /^[+-]/u.exec(body)?.[0];
  const pieces = body.replace(/[°'"]/gu, " ").split(/\s+/u).filter(Boolean);
  if (pieces.length < 1 || pieces.length > 3)
    throw new CoordinateParseError(
      `${axis} must be decimal degrees, degrees/minutes, or degrees/minutes/seconds`,
    );
  if (!pieces.every((piece) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(piece)))
    throw new CoordinateParseError(`${axis} contains an invalid coordinate component`);
  const [degreeText = "", minuteText, secondText] = pieces;
  if ((minuteText?.startsWith("-") ?? false) || (secondText?.startsWith("-") ?? false))
    throw new CoordinateParseError(`${axis} minutes and seconds cannot be signed`);
  const degrees = Math.abs(Number(degreeText));
  const minutes = minuteText === undefined ? 0 : Number(minuteText);
  const seconds = secondText === undefined ? 0 : Number(secondText);
  if (!Number.isFinite(degrees) || !Number.isFinite(minutes) || !Number.isFinite(seconds))
    throw new CoordinateParseError(`${axis} must contain finite numbers`);
  if (minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60)
    throw new CoordinateParseError(`${axis} minutes and seconds must be between 0 and 60`);
  const magnitude = degrees + minutes / 60 + seconds / 3600;
  const maximum = rangeFor(axis);
  if (magnitude > maximum || (degrees === maximum && (minutes !== 0 || seconds !== 0)))
    throw new CoordinateParseError(`${axis} must be between ${-maximum} and ${maximum} degrees`);
  const hemisphereNegative = hemisphere === "S" || hemisphere === "W";
  if (
    (explicitSign === "-" && hemisphere && !hemisphereNegative) ||
    (explicitSign === "+" && hemisphereNegative)
  )
    throw new CoordinateParseError(`${axis} sign conflicts with ${hemisphere} hemisphere`);
  const negative = explicitSign === "-" || (explicitSign === undefined && hemisphereNegative);
  return negative ? -magnitude : magnitude;
}

export interface CoordinatePair {
  readonly latitude: number;
  readonly longitude: number;
}

export interface CoordinateRegion {
  readonly id: string;
  readonly label: string;
  readonly latitude: { readonly min: number; readonly max: number };
  readonly longitude: { readonly min: number; readonly max: number };
}

export const COORDINATE_REGIONS: readonly CoordinateRegion[] = [
  {
    id: "united-states",
    label: "United States",
    latitude: { min: 18, max: 72 },
    longitude: { min: -180, max: -65 },
  },
  {
    id: "canada",
    label: "Canada",
    latitude: { min: 41, max: 84 },
    longitude: { min: -141, max: -52 },
  },
  {
    id: "europe",
    label: "Europe",
    latitude: { min: 34, max: 72 },
    longitude: { min: -11, max: 45 },
  },
  {
    id: "australia-nz",
    label: "Australia / New Zealand",
    latitude: { min: -48, max: -9 },
    longitude: { min: 112, max: 180 },
  },
  {
    id: "world",
    label: "World",
    latitude: { min: -90, max: 90 },
    longitude: { min: -180, max: 180 },
  },
] as const;
// US Aleutian islands west of the antimeridian fall outside this registry's
// United States box and rely on the downstream plausibility safety net.

export interface CoordinateAssumption {
  readonly kind: "order" | "longitude-sign" | "latitude-sign";
  readonly message: string;
}

export interface CoordinateInterpretation {
  readonly latitude: number;
  readonly longitude: number;
  readonly assumptions: readonly CoordinateAssumption[];
  readonly alternates: readonly CoordinatePair[];
}

/**
 * Parse a pasted pair only when order is explicit by label, GeoJSON prefix, or
 * distinct N/S and E/W hemispheres. Bare numeric pairs are rejected as ambiguous.
 */
export function parseCoordinatePair(value: string): CoordinatePair {
  const normalized = normalizeSymbols(value);
  const geoJson = /^GEOJSON\s*:\s*(.+)$/u.exec(normalized);
  const labelled =
    /^(?:LAT(?:ITUDE)?\s*[,=:]\s*)?(.+?)\s*[,;]\s*(?:LON(?:GITUDE)?\s*[,=:]\s*)?(.+)$/u.exec(
      geoJson?.[1] ?? normalized,
    );
  if (!labelled) {
    const latitudePart = /(.+?[NS])(?:\s+|,\s*)(.+?[EW])$/u.exec(normalized);
    if (latitudePart) {
      const latitudeText = latitudePart[1];
      const longitudeText = latitudePart[2];
      if (latitudeText === undefined || longitudeText === undefined)
        throw new CoordinateParseError("Coordinate pair is incomplete");
      return {
        latitude: parseCoordinate(latitudeText, "latitude"),
        longitude: parseCoordinate(longitudeText, "longitude"),
      };
    }
    const longitudePart = /(.+?[EW])(?:\s+|,\s*)(.+?[NS])$/u.exec(normalized);
    if (!longitudePart)
      throw new CoordinateParseError(
        "Coordinate order is ambiguous; label latitude/longitude, add hemispheres, or prefix GeoJSON:",
        "ambiguous-order",
      );
    const longitudeText = longitudePart[1];
    const latitudeText = longitudePart[2];
    if (latitudeText === undefined || longitudeText === undefined)
      throw new CoordinateParseError("Coordinate pair is incomplete");
    return {
      latitude: parseCoordinate(latitudeText, "latitude"),
      longitude: parseCoordinate(longitudeText, "longitude"),
    };
  }
  const first = labelled[1];
  const second = labelled[2];
  if (first === undefined || second === undefined)
    throw new CoordinateParseError("Coordinate pair is incomplete");
  if (geoJson)
    return {
      longitude: parseCoordinate(first, "longitude"),
      latitude: parseCoordinate(second, "latitude"),
    };
  const explicitlyLabelled = /^LAT(?:ITUDE)?\s*[,=:]/u.test(normalized);
  const hemispheresExplicit = /[NS]\s*[,;]/u.test(normalized) && /[EW]\s*$/u.test(normalized);
  const reverseHemispheresExplicit =
    /[EW]\s*[,;]/u.test(normalized) && /[NS]\s*$/u.test(normalized);
  if (reverseHemispheresExplicit)
    return {
      latitude: parseCoordinate(second, "latitude"),
      longitude: parseCoordinate(first, "longitude"),
    };
  if (!explicitlyLabelled && !hemispheresExplicit)
    throw new CoordinateParseError(
      "Coordinate order is ambiguous; label latitude/longitude, add hemispheres, or prefix GeoJSON:",
      "ambiguous-order",
    );
  return {
    latitude: parseCoordinate(first, "latitude"),
    longitude: parseCoordinate(second, "longitude"),
  };
}

function splitBarePair(value: string): readonly [string, string] {
  const normalized = normalizeSymbols(value);
  if (/^\d+\s*,\d+$/u.test(normalized))
    throw new CoordinateParseError(
      "Coordinate pair may be a decimal-comma value; add a space after the comma or use signs or hemispheres.",
    );
  const separated = normalized.split(/\s*[,;]\s*/u);
  if (separated.length === 2 && separated.every((part) => part.trim()))
    return [separated[0] ?? "", separated[1] ?? ""];
  if (separated.length !== 1)
    throw new CoordinateParseError(
      "Coordinate order is ambiguous; enter exactly two coordinate values.",
    );

  const decimalParts = normalized.split(/\s+/u);
  if (
    decimalParts.length === 2 &&
    decimalParts.every((part) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[NSEW]?$/u.test(part))
  )
    return [decimalParts[0] ?? "", decimalParts[1] ?? ""];

  const symbol = normalized.includes('"')
    ? '"'
    : normalized.includes("'")
      ? "'"
      : normalized.includes("°")
        ? "°"
        : undefined;
  if (symbol) {
    const escaped = symbol === '"' ? '"' : symbol === "'" ? "'" : "°";
    const match = new RegExp(
      `^(.+?${escaped}(?:\\s*[NSEW])?)\\s+(.+${escaped}(?:\\s*[NSEW])?)$`,
      "u",
    ).exec(normalized);
    if (match?.[1] && match[2]) return [match[1], match[2]];
  }

  const mixed = splitMixedPrecisionDms(normalized);
  if (mixed) return mixed;

  throw new CoordinateParseError(
    "Coordinate order is ambiguous; enter two decimal values or separate DMS coordinates with a comma.",
  );
}

// A single symbol DMS coordinate: mandatory degrees, then minutes, then
// seconds, in strictly descending precision. Digit counts are bounded so the
// pattern cannot backtrack pathologically on untrusted input.
const DMS_COMPONENT = String.raw`\d{1,3}(?:\.\d+)?°(?:\s*\d{1,2}(?:\.\d+)?')?(?:\s*\d{1,2}(?:\.\d+)?")?`;
const DMS_PAIR = new RegExp(`^(${DMS_COMPONENT})\\s+(${DMS_COMPONENT})$`, "u");

/**
 * A DMS pair collapses into a single coordinate when its numeric components fit
 * degrees/minutes/seconds with in-range minutes and seconds — e.g. `10° 20' 30°`
 * reads equally as `10°20'30"` with a typoed seconds symbol. Such input is
 * ambiguous and must be rejected rather than silently split.
 */
function couldReadAsSingleCoordinate(value: string): boolean {
  const numbers = value.match(/\d+(?:\.\d+)?/gu)?.map(Number) ?? [];
  if (numbers.length < 1 || numbers.length > 3) return false;
  const [, minutes, seconds] = numbers;
  if (minutes !== undefined && !(minutes >= 0 && minutes < 60)) return false;
  if (seconds !== undefined && !(seconds >= 0 && seconds < 60)) return false;
  return true;
}

/**
 * Split a space-separated DMS pair whose coordinates end on different precision
 * symbols (e.g. `40°30' 104°59'25"`). The split is anchored on the mandatory
 * degree symbol, so each side is an independent descending-precision DMS and the
 * boundary is unique. Reject anything that could also read as one coordinate.
 */
function splitMixedPrecisionDms(normalized: string): readonly [string, string] | undefined {
  const match = DMS_PAIR.exec(normalized);
  if (!match?.[1] || !match[2]) return undefined;
  if (couldReadAsSingleCoordinate(normalized)) return undefined;
  return [match[1], match[2]];
}

function hasExplicitDirection(value: string): boolean {
  return /^[+-]/u.test(value.trim()) || /[NSEW]\s*$/iu.test(value.trim());
}

function inBand(value: number, band: { readonly min: number; readonly max: number }): boolean {
  return value >= band.min && value <= band.max;
}

interface Candidate {
  readonly order: "latitude-first" | "longitude-first";
  readonly pair: CoordinatePair;
  readonly assumptions: readonly CoordinateAssumption[];
  readonly inRegion: boolean;
  readonly electiveCount: number;
}

function buildCandidates(
  first: string,
  second: string,
  order: Candidate["order"],
  region: CoordinateRegion,
): Candidate[] {
  const latitudeText = order === "latitude-first" ? first : second;
  const longitudeText = order === "latitude-first" ? second : first;
  let latitude: number;
  let longitude: number;
  try {
    latitude = parseCoordinate(latitudeText, "latitude");
    longitude = parseCoordinate(longitudeText, "longitude");
  } catch {
    return [];
  }

  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return [];
  const literal: Candidate = {
    order,
    pair: { latitude, longitude },
    assumptions: [],
    inRegion: inBand(latitude, region.latitude) && inBand(longitude, region.longitude),
    electiveCount: 0,
  };
  if (region.id === "world") return [literal];

  let flippedLatitude = latitude;
  let flippedLongitude = longitude;
  const assumptions: CoordinateAssumption[] = [];
  if (
    !hasExplicitDirection(longitudeText) &&
    !inBand(longitude, region.longitude) &&
    inBand(-longitude, region.longitude)
  ) {
    flippedLongitude = -longitude;
    assumptions.push({
      kind: "longitude-sign",
      message: `Assumed west longitude (${region.label} region).`,
    });
  }
  if (
    !hasExplicitDirection(latitudeText) &&
    !inBand(latitude, region.latitude) &&
    inBand(-latitude, region.latitude)
  ) {
    flippedLatitude = -latitude;
    assumptions.push({
      kind: "latitude-sign",
      message: `Assumed south latitude (${region.label} region).`,
    });
  }
  if (
    assumptions.length === 0 ||
    !inBand(flippedLatitude, region.latitude) ||
    !inBand(flippedLongitude, region.longitude)
  )
    return [literal];
  return [
    literal,
    {
      order,
      pair: { latitude: flippedLatitude, longitude: flippedLongitude },
      assumptions,
      inRegion: true,
      electiveCount: assumptions.length,
    },
  ];
}

function withOrderCost(candidate: Candidate, latitudeFirstIsValid: boolean): Candidate {
  return {
    ...candidate,
    electiveCount:
      candidate.assumptions.length +
      (candidate.order === "longitude-first" && latitudeFirstIsValid ? 1 : 0),
  };
}

function samePair(left: CoordinatePair, right: CoordinatePair): boolean {
  return left.latitude === right.latitude && left.longitude === right.longitude;
}

function deduplicateCandidates(candidates: readonly Candidate[]): Candidate[] {
  const distinct: Candidate[] = [];
  for (const candidate of candidates) {
    const existingIndex = distinct.findIndex(({ pair }) => samePair(pair, candidate.pair));
    if (existingIndex < 0) {
      distinct.push(candidate);
      continue;
    }
    const existing = distinct[existingIndex];
    if (existing && candidate.electiveCount < existing.electiveCount)
      distinct[existingIndex] = candidate;
  }
  return distinct;
}

function compareCandidates(
  left: Candidate,
  right: Candidate,
  referencePoints: readonly CoordinatePair[],
): number {
  if (referencePoints.length > 0) {
    const distanceDifference =
      nearestReferenceDistance(left.pair, referencePoints) -
      nearestReferenceDistance(right.pair, referencePoints);
    if (distanceDifference !== 0) return distanceDifference;
  }
  if (left.inRegion !== right.inRegion) return left.inRegion ? -1 : 1;
  if (left.electiveCount !== right.electiveCount) return left.electiveCount - right.electiveCount;
  if (left.order !== right.order) return left.order === "latitude-first" ? -1 : 1;
  return 0;
}

function hasExplicitSign(value: string): boolean {
  return /^[+-]/u.test(value.trim());
}

function winnerAssumptions(
  winner: Candidate,
  bothComponentsHaveHemispheres: boolean,
): CoordinateAssumption[] {
  const assumptions = [...winner.assumptions];
  if (winner.order === "longitude-first" && !bothComponentsHaveHemispheres) {
    assumptions.unshift({
      kind: "order",
      message: "Assumed longitude first.",
    });
  }
  return assumptions;
}

function interpretationFromCandidate(
  winner: Candidate,
  candidates: readonly Candidate[],
  bothComponentsHaveHemispheres: boolean,
): CoordinateInterpretation {
  return {
    ...winner.pair,
    assumptions: winnerAssumptions(winner, bothComponentsHaveHemispheres),
    alternates: candidates.filter((candidate) => candidate !== winner).map(({ pair }) => pair),
  };
}

function explicitInterpretation(pair: CoordinatePair): CoordinateInterpretation {
  return {
    ...pair,
    assumptions: [],
    alternates: [],
  };
}

function isAmbiguousOrder(error: unknown): boolean {
  return error instanceof CoordinateParseError && error.code === "ambiguous-order";
}

function physicallyValidCandidates(
  first: string,
  second: string,
  region: CoordinateRegion,
): Candidate[] {
  const latitudeFirst = buildCandidates(first, second, "latitude-first", region);
  const longitudeFirst = buildCandidates(first, second, "longitude-first", region);
  const latitudeFirstIsValid = latitudeFirst.length > 0;
  return [...latitudeFirst, ...longitudeFirst].map((candidate) =>
    withOrderCost(candidate, latitudeFirstIsValid),
  );
}

function applyOrderGuard(
  candidates: readonly Candidate[],
  first: string,
  second: string,
): Candidate[] {
  const latitudeFirstExists = candidates.some(({ order }) => order === "latitude-first");
  if ((hasExplicitSign(first) || hasExplicitSign(second)) && latitudeFirstExists)
    return candidates.filter(({ order }) => order === "latitude-first");
  return [...candidates];
}

function applyCompoundInferenceCap(candidates: readonly Candidate[]): Candidate[] {
  return candidates.some(({ electiveCount }) => electiveCount <= 1)
    ? candidates.filter(({ electiveCount }) => electiveCount <= 1)
    : [...candidates];
}

function rankCandidates(
  candidates: readonly Candidate[],
  referencePoints: readonly CoordinatePair[],
): Candidate[] {
  return [...candidates].sort((left, right) => compareCandidates(left, right, referencePoints));
}

function hasHemisphere(value: string): boolean {
  return /[NSEW]\s*$/iu.test(value.trim());
}

function candidateInterpretation(
  first: string,
  second: string,
  region: CoordinateRegion,
  referencePoints: readonly CoordinatePair[],
): CoordinateInterpretation {
  const generated = physicallyValidCandidates(first, second, region);
  const guarded = deduplicateCandidates(applyOrderGuard(generated, first, second));
  const rankedForElection = rankCandidates(applyCompoundInferenceCap(guarded), referencePoints);
  const winner = rankedForElection[0];
  if (!winner) throw new CoordinateParseError("Neither reading is a valid coordinate.");
  // Compound candidates cannot win when a simpler reading exists, but remain
  // available as explicit user-selectable alternatives.
  const rankedAlternates = rankCandidates(
    guarded.filter(({ pair }) => !samePair(pair, winner.pair)),
    referencePoints,
  );
  return interpretationFromCandidate(
    winner,
    [winner, ...rankedAlternates],
    hasHemisphere(first) && hasHemisphere(second),
  );
}

function nearestReferenceDistance(
  pair: CoordinatePair,
  referencePoints: readonly CoordinatePair[],
): number {
  let nearest = Number.POSITIVE_INFINITY;
  const latitudeRadians = (pair.latitude * Math.PI) / 180;
  for (const reference of referencePoints) {
    const referenceLatitudeRadians = (reference.latitude * Math.PI) / 180;
    const latitudeDelta = referenceLatitudeRadians - latitudeRadians;
    const longitudeDelta = ((reference.longitude - pair.longitude) * Math.PI) / 180;
    const x = longitudeDelta * Math.cos((latitudeRadians + referenceLatitudeRadians) / 2);
    nearest = Math.min(nearest, Math.hypot(x, latitudeDelta));
  }
  return nearest;
}

/**
 * Interpret a coordinate pair leniently for direct entry while preserving the
 * strict parseCoordinatePair path for imports and other fail-closed callers.
 */
export function interpretCoordinates(
  value: string,
  hints: {
    readonly region?: CoordinateRegion;
    readonly referencePoints?: readonly CoordinatePair[];
  } = {},
): CoordinateInterpretation {
  try {
    return explicitInterpretation(parseCoordinatePair(value));
  } catch (error) {
    if (!isAmbiguousOrder(error)) throw error;
  }

  const [first, second] = splitBarePair(value);
  const region = hints.region ?? COORDINATE_REGIONS[0];
  if (!region) throw new CoordinateParseError("Coordinate region is unavailable.");
  return candidateInterpretation(first, second, region, hints.referencePoints ?? []);
}
