import {
  type BinaryExportArtifact,
  type ExportArtifact,
  type ExportSecurityProfile,
  exportProjectGeoJson,
  exportProjectKml,
  exportProjectLpp,
} from "@ayrical-rf/export-core";
import type { ProjectState } from "@ayrical-rf/project-core";
import type { PtpAssessmentReport, ReportWarning } from "@ayrical-rf/report-core";

export type HandoffFormat = "kml" | "geojson" | "lpp" | "assessment";
export interface AssessmentArtifact {
  content: string;
  fileExtension: ".md";
  mediaType: "text/markdown";
  securityProfile: ExportSecurityProfile;
  includedSites: number;
  includedLinks: number;
  warnings: ReportWarning[];
  report: PtpAssessmentReport;
}
export type HandoffArtifact = ExportArtifact | BinaryExportArtifact | AssessmentArtifact;

export interface HandoffExportOptions {
  format: HandoffFormat;
  securityProfile?: ExportSecurityProfile;
  sourceRevision?: number;
  calculationCommitOrder?: ReadonlyMap<string, number>;
  generatedAt?: string;
}

/**
 * Builds a bounded handoff entirely in memory. Customer-safe redaction is the
 * default in export-core and is repeated here deliberately at the UI boundary.
 */
export async function buildHandoffExport(
  state: ProjectState,
  {
    format,
    securityProfile = "customer",
    sourceRevision,
    calculationCommitOrder,
    generatedAt,
  }: HandoffExportOptions,
): Promise<HandoffArtifact> {
  if (format === "assessment") {
    if (sourceRevision === undefined || calculationCommitOrder === undefined)
      throw new Error(
        "A design review requires the current project revision and evidence history.",
      );
    const [{ generatePtpAssessment, ptpAssessmentToMarkdown }, { createSyntheticBomLookup }] =
      await Promise.all([import("@ayrical-rf/report-core"), import("@ayrical-rf/catalog-data")]);
    const report = generatePtpAssessment(state, generatedAt ?? new Date().toISOString(), {
      sourceRevision,
      calculationCommitOrder,
      securityProfile,
      catalogLookup: createSyntheticBomLookup(),
    });
    const content = ptpAssessmentToMarkdown(report);
    if (new TextEncoder().encode(content).byteLength > 32 * 1024 * 1024)
      throw new Error("Design review exceeds the 32 MiB export limit. Review a smaller scenario.");
    return {
      content,
      fileExtension: ".md",
      mediaType: "text/markdown",
      securityProfile,
      includedSites: state.sites.length,
      includedLinks: report.links.length,
      warnings: report.bom.warnings,
      report,
    };
  }
  const options = { securityProfile } as const;
  return format === "kml"
    ? exportProjectKml(state, options)
    : format === "geojson"
      ? exportProjectGeoJson(state, options)
      : exportProjectLpp(state, options);
}
