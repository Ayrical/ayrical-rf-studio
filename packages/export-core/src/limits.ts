import { assertProjectState, type ProjectState } from "@ayrical-rf/project-core";
import {
  ExportLimitError,
  type ExportLimits,
  type ExportSecurityProfile,
  type ExportValidationMode,
  type ProjectExportOptions,
  type ValidatedExportInput,
} from "./types.js";

export const DEFAULT_EXPORT_LIMITS: Readonly<ExportLimits> = Object.freeze({
  maxSites: 10_000,
  maxLinks: 20_000,
  maxTextCharacters: 8_000,
  maxOutputBytes: 50 * 1024 * 1024,
});

export const HARD_EXPORT_LIMITS: Readonly<ExportLimits> = Object.freeze({
  maxSites: 100_000,
  maxLinks: 200_000,
  maxTextCharacters: 100_000,
  maxOutputBytes: 250 * 1024 * 1024,
});

function checkedLimit(
  name: keyof ExportLimits,
  requested: number | undefined,
  defaultValue: number,
): number {
  const value = requested ?? defaultValue;
  if (!Number.isSafeInteger(value) || value <= 0 || value > HARD_EXPORT_LIMITS[name]) {
    throw new ExportLimitError(
      `${name} must be a positive integer no greater than ${HARD_EXPORT_LIMITS[name]}`,
    );
  }
  return value;
}

export function resolveExportInput(
  state: ProjectState,
  options: ProjectExportOptions = {},
): ValidatedExportInput {
  const profile: ExportSecurityProfile = options.securityProfile ?? "customer";
  if (profile !== "customer" && profile !== "internal") {
    throw new TypeError("securityProfile must be customer or internal");
  }
  const validationMode: ExportValidationMode = options.validationMode ?? "strict";
  if (validationMode !== "strict" && validationMode !== "best-effort")
    throw new TypeError("validationMode must be strict or best-effort");
  if (validationMode === "strict") assertProjectState(state);

  const limits: ExportLimits = {
    maxSites: checkedLimit("maxSites", options.limits?.maxSites, DEFAULT_EXPORT_LIMITS.maxSites),
    maxLinks: checkedLimit("maxLinks", options.limits?.maxLinks, DEFAULT_EXPORT_LIMITS.maxLinks),
    maxTextCharacters: checkedLimit(
      "maxTextCharacters",
      options.limits?.maxTextCharacters,
      DEFAULT_EXPORT_LIMITS.maxTextCharacters,
    ),
    maxOutputBytes: checkedLimit(
      "maxOutputBytes",
      options.limits?.maxOutputBytes,
      DEFAULT_EXPORT_LIMITS.maxOutputBytes,
    ),
  };

  if (state.sites.length > limits.maxSites) {
    throw new ExportLimitError(
      `Project contains ${state.sites.length} sites; export limit is ${limits.maxSites}`,
    );
  }
  if (state.rfLinks.length > limits.maxLinks) {
    throw new ExportLimitError(
      `Project contains ${state.rfLinks.length} RF links; export limit is ${limits.maxLinks}`,
    );
  }

  return { state, profile, validationMode, limits };
}

export function assertOutputSize(content: string, maxOutputBytes: number): void {
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes > maxOutputBytes) {
    throw new ExportLimitError(`Export is ${bytes} bytes; output limit is ${maxOutputBytes} bytes`);
  }
}
