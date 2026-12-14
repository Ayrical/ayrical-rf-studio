import { MAX_IMPORT_SOURCE_BYTES } from "./source.js";
import type { ImportLimits } from "./types.js";
import { ImportConfigurationError } from "./types.js";

export const DEFAULT_IMPORT_LIMITS: ImportLimits = Object.freeze({
  maxBytes: MAX_IMPORT_SOURCE_BYTES,
  maxRecords: 100_000,
  maxColumns: 256,
  maxFieldLength: 64 * 1024,
  maxDiagnostics: 1_000,
});

export const HARD_IMPORT_LIMITS: ImportLimits = Object.freeze({
  maxBytes: 256 * 1024 * 1024,
  maxRecords: 2_000_000,
  maxColumns: 4_096,
  maxFieldLength: 4 * 1024 * 1024,
  maxDiagnostics: 100_000,
});

export const LPP_MAX_COMPRESSED_BYTES = 10 * 1024 * 1024;
export const LPP_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
export const LPP_MAX_PLACES_ROWS = 100_000;
export const LPP_MAX_LINKS_ROWS = 20_000;
export const LPP_MAX_ENDS_ROWS = 40_000;

export function resolveLimits(overrides?: Partial<ImportLimits>): ImportLimits {
  const limits = { ...DEFAULT_IMPORT_LIMITS, ...overrides };
  const issues: Array<{ field: string; message: string }> = [];
  for (const key of Object.keys(limits) as Array<keyof ImportLimits>) {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value <= 0) {
      issues.push({ field: `limits.${key}`, message: "must be a positive safe integer" });
    } else if (value > HARD_IMPORT_LIMITS[key]) {
      issues.push({
        field: `limits.${key}`,
        message: `must not exceed the hard safety limit of ${HARD_IMPORT_LIMITS[key]}`,
      });
    }
  }
  if (issues.length > 0) throw new ImportConfigurationError(issues);
  return limits;
}
