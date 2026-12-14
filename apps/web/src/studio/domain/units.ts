/**
 * Unit discipline (item 05) — the single authority for every length conversion and
 * every unit-bearing display string in the desktop app.
 *
 * CANONICAL SI: the data model stores metres and megahertz only (see types.ts). The
 * old model mixed `distanceMeters` with `distanceMi` and `elevationFt`, and the
 * terrain/ITM path round-tripped a metre value through *rounded integer feet* back
 * to metres — silently corrupting the antenna heights fed to the propagation model
 * for any height that was not a whole number of feet. Keeping SI canonical and
 * converting only at the display/entry boundary removes that corruption entirely.
 *
 * RULE (item 05): never display a value in a unit its paired editor will not accept
 * as typed. The same `UnitSystem` drives both the read surfaces and the entry
 * fields, so what an engineer reads and what they type are always the same system.
 */

export type UnitSystem = "metric" | "imperial";

const METERS_PER_FOOT = 0.3048;
const METERS_PER_MILE = 1_609.344;
const METERS_PER_KILOMETER = 1_000;

export function metersToFeet(meters: number): number {
  return meters / METERS_PER_FOOT;
}
export function feetToMeters(feet: number): number {
  return feet * METERS_PER_FOOT;
}
export function metersToMiles(meters: number): number {
  return meters / METERS_PER_MILE;
}

/** The bare unit token an entry field adorns itself with for length in this system. */
export function lengthUnitLabel(system: UnitSystem): "m" | "ft" {
  return system === "metric" ? "m" : "ft";
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Format a ground/structure/antenna length (stored in metres) for display. Metric
 * keeps one decimal of metres; imperial rounds to whole feet (matching the previous
 * imperial read surfaces exactly, so switching to imperial reproduces prior values).
 */
export function formatLength(meters: number, system: UnitSystem): string {
  if (system === "imperial") return `${Math.round(metersToFeet(meters)).toLocaleString()} ft`;
  return `${round(meters, 1).toLocaleString()} m`;
}

/**
 * Format a path distance (stored in metres). Metric uses km at/above 1 km (else m);
 * imperial uses miles to one decimal (identical to the retired `distanceMi` field).
 */
export function formatDistance(meters: number, system: UnitSystem): string {
  if (system === "imperial") return `${round(metersToMiles(meters), 1).toLocaleString()} mi`;
  if (meters >= METERS_PER_KILOMETER)
    return `${round(meters / METERS_PER_KILOMETER, 2).toLocaleString()} km`;
  return `${Math.round(meters).toLocaleString()} m`;
}

/**
 * The honest cross-system echo shown while typing (item 05): the value the engineer
 * just entered, expressed in the OTHER system, so a ft/m confusion self-corrects at
 * entry time. `meters` is the parsed canonical value of what they typed.
 */
export function crossSystemEcho(meters: number, system: UnitSystem): string {
  return system === "metric"
    ? `${round(metersToFeet(meters), 1).toLocaleString()} ft`
    : `${round(meters, 1).toLocaleString()} m`;
}

/**
 * The raw numeric string to seed an entry field with, in the field's own system, so
 * a stored SI value round-trips through display and back (metric shows exact metres;
 * imperial shows feet to two decimals). Empty for an absent value.
 */
export function lengthEntryValue(
  meters: number | undefined,
  system: UnitSystem,
  displayDecimals?: number,
): string {
  if (meters === undefined) return "";
  if (displayDecimals === undefined)
    return system === "imperial" ? String(round(metersToFeet(meters), 2)) : String(meters);
  const value = system === "imperial" ? metersToFeet(meters) : meters;
  return String(round(value, displayDecimals));
}

export type ParsedLength =
  | { readonly ok: true; readonly meters: number; readonly explicitUnit: boolean }
  | { readonly ok: false };

const LENGTH_PATTERN = /^(-?\d*\.?\d+)\s*(m|meter|meters|metre|metres|ft|foot|feet|'|")?$/i;

/**
 * Parse a user-entered length into canonical metres. A bare number is interpreted in
 * the field's `system`; an explicit unit suffix (e.g. "40 ft" typed into a metric
 * field) is honoured regardless — this is exactly the cross-system mistake the plan
 * wants caught, so we convert it honestly rather than silently trusting the field.
 */
export function parseLengthToMeters(raw: string, system: UnitSystem): ParsedLength {
  const match = raw.trim().match(LENGTH_PATTERN);
  if (!match?.[1]) return { ok: false };
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return { ok: false };
  const unit = match[2]?.toLowerCase();
  const isFeet =
    unit === "ft" || unit === "foot" || unit === "feet" || unit === "'" || unit === '"';
  const isMeters = unit === "m" || unit?.startsWith("met");
  const explicitUnit = Boolean(unit);
  if (isFeet) return { ok: true, meters: feetToMeters(value), explicitUnit };
  if (isMeters) return { ok: true, meters: value, explicitUnit };
  return {
    ok: true,
    meters: system === "imperial" ? feetToMeters(value) : value,
    explicitUnit,
  };
}

/**
 * Magnitude guard (item 05): an edit that differs from the stored value by roughly a
 * factor of three is the fingerprint of a ft/m (×3.28) mix-up. Non-blocking — the UI
 * asks the engineer to confirm rather than refusing the edit.
 */
export function isMagnitudeSuspicious(previousMeters: number, nextMeters: number): boolean {
  if (previousMeters <= 0 || nextMeters <= 0) return false;
  const ratio = nextMeters / previousMeters;
  return ratio >= 2.9 || ratio <= 1 / 2.9;
}
