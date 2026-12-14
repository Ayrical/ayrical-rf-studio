import {
  type BinaryExportArtifact,
  type ExportArtifact,
  exportProjectGeoJson,
  exportProjectKml,
  exportProjectLpp,
  type ProjectExportOptions,
} from "@ayrical-rf/export-core";
import type { ProjectState } from "@ayrical-rf/project-core";

export type ProjectArtifactFormat = "geojson" | "kml" | "lpp";

/**
 * One export policy shared by the CLI and MCP surfaces. Callers may deliberately override either
 * setting, but an omitted value always remains customer-safe and strict.
 */
export const DEFAULT_PROJECT_EXPORT_OPTIONS = Object.freeze({
  securityProfile: "customer",
  validationMode: "strict",
} as const satisfies ProjectExportOptions);

export async function exportProjectArtifact(
  state: ProjectState,
  format: ProjectArtifactFormat,
  options: ProjectExportOptions = {},
): Promise<ExportArtifact | BinaryExportArtifact> {
  const resolvedOptions: ProjectExportOptions = {
    ...options,
    securityProfile: options.securityProfile ?? DEFAULT_PROJECT_EXPORT_OPTIONS.securityProfile,
    validationMode: options.validationMode ?? DEFAULT_PROJECT_EXPORT_OPTIONS.validationMode,
  };
  if (format === "geojson") return exportProjectGeoJson(state, resolvedOptions);
  if (format === "kml") return exportProjectKml(state, resolvedOptions);
  return exportProjectLpp(state, resolvedOptions);
}
