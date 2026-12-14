import { createHash } from "node:crypto";
import { createSyntheticBomLookup } from "@ayrical-rf/catalog-data";
import {
  inspectGeoJson,
  previewKmlMigration,
  previewLppMigration,
  utf8Source,
} from "@ayrical-rf/import-core";
import {
  calculationCommitOrder,
  canonicalStringify,
  checksum,
  currentSnapshot,
  currentState,
  exportProjectJson,
  importProjectJson,
  projectScenario,
} from "@ayrical-rf/project-core";
import {
  bomProcurementToCsv,
  bomReportToCsv,
  generateAcceptanceTestPackage as buildAcceptanceTestPackage,
  generateBomReport as buildBomReport,
  generateCapacityReport as buildCapacityReport,
  generateLicensingWorksheet as buildLicensingWorksheet,
  generatePtpAssessment as buildPtpAssessment,
  capacityReportToCsv,
  licensingWorksheetToCsv,
  ptpAssessmentToMarkdown,
} from "@ayrical-rf/report-core";
import { scopedScenario } from "./policy.js";
import { exportProjectArtifact, type ProjectArtifactFormat } from "./project-export.js";
import {
  assertCapacityInputs,
  reportCsvEnvelope,
  reportResponse,
  reportState,
} from "./report-support.js";
import { digest, referencedScenarioState, safeFilename } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import {
  type BomReportInput,
  type CapacityReportInput,
  MAX_PACKAGE_INPUT_BYTES,
  type PtpAssessmentInput,
  type ReportInput,
} from "./service-types.js";

export class ProjectReportService {
  constructor(private readonly context: ServiceContext) {}

  async exportProjectPackage(
    input: {
      scenario_ref?: string | undefined;
      response_mode?: "inline" | "validated-manifest" | undefined;
      format?: "package" | "lpp" | "geojson" | "kml" | undefined;
    } = {},
  ): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("projects");
    const state = currentState(ledger);
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const scoped =
      scenarioRef === undefined
        ? undefined
        : {
            projection: projectScenario(state, scenarioRef),
            state: referencedScenarioState(state, scenarioRef),
          };
    if (input.format !== undefined && input.format !== "package") {
      const exportState = scoped?.state ?? state;
      const format: ProjectArtifactFormat = input.format;
      const artifact = await exportProjectArtifact(exportState, format);
      const repeated = await exportProjectArtifact(exportState, format);
      const contentBytes =
        typeof artifact.content === "string"
          ? Buffer.from(artifact.content, "utf8")
          : Buffer.from(artifact.content);
      const repeatedBytes =
        typeof repeated.content === "string"
          ? Buffer.from(repeated.content, "utf8")
          : Buffer.from(repeated.content);
      if (!contentBytes.equals(repeatedBytes))
        throw new McpServiceError(
          "validation_failed",
          `${format.toUpperCase()} export was not deterministic`,
        );
      const reopened = await validateArtifact(format, artifact.content);
      if (!reopened.accepted && (format !== "lpp" || exportState.sites.length > 0))
        throw new McpServiceError(
          "validation_failed",
          `${format.toUpperCase()} export failed native re-import validation`,
        );
      if (contentBytes.byteLength > MAX_PACKAGE_INPUT_BYTES)
        throw new McpServiceError(
          "validation_failed",
          `Export exceeds the ${MAX_PACKAGE_INPUT_BYTES} byte MCP response limit; use the desktop file export`,
        );
      const includeContent = input.response_mode !== "validated-manifest";
      return {
        media_type: artifact.mediaType,
        filename: `${safeFilename(state.project.name)}${artifact.fileExtension}`,
        sha256: createHash("sha256").update(contentBytes).digest("hex"),
        byte_length: contentBytes.byteLength,
        content_included: includeContent,
        ...(includeContent
          ? format === "lpp"
            ? { content: contentBytes.toString("base64"), content_encoding: "base64" }
            : { content: artifact.content }
          : {}),
        round_trip_validation: {
          status: "verified",
          parser: reopened.parser,
          json_parse: format === "geojson",
          content_identity: true,
          portable_integrity: true,
          deterministic_round_trip: true,
          reopened_revision: currentSnapshot(ledger).revision,
          reopened_state_checksum: checksum(exportState),
        },
        export_scope: scoped === undefined ? "complete-project" : "scenario-snapshot",
        scenario_ref: scenarioRef ?? null,
        history_included: false,
      };
    }
    const content =
      scoped === undefined
        ? exportProjectJson(ledger, true)
        : `${canonicalStringify({
            format: "rfstudio.scenario-snapshot",
            formatVersion: 1,
            sourceProjectId: state.project.id,
            sourceRevision: currentSnapshot(ledger).revision,
            scenarioChecksum: checksum(scoped.state),
            scenarioId: scoped.projection.scenarioId,
            baseScenarioIds: scoped.projection.baseScenarioIds,
            inheritance: "none",
            historyIncluded: false,
            state: scoped.state,
          })}\n`;
    if (Buffer.byteLength(content, "utf8") > MAX_PACKAGE_INPUT_BYTES) {
      throw new McpServiceError(
        "validation_failed",
        `Export exceeds the ${MAX_PACKAGE_INPUT_BYTES} byte MCP response limit; use the desktop file export`,
      );
    }
    const sha256 = digest(content);
    const byteLength = Buffer.byteLength(content, "utf8");
    const validation =
      scoped === undefined
        ? (() => {
            const reopened = importProjectJson(content, { maxBytes: MAX_PACKAGE_INPUT_BYTES });
            if (exportProjectJson(reopened, true) !== content) {
              throw new McpServiceError(
                "validation_failed",
                "Project export failed deterministic round-trip validation",
              );
            }
            return {
              status: "verified" as const,
              parser: "project-core/importProjectJson" as const,
              json_parse: true,
              content_identity: true,
              portable_integrity: true,
              deterministic_round_trip: true,
              reopened_revision: currentSnapshot(reopened).revision,
              reopened_state_checksum: checksum(currentState(reopened)),
            };
          })()
        : (() => {
            const reopened = JSON.parse(content) as {
              sourceRevision: number;
              scenarioChecksum: string;
              state: unknown;
            };
            if (checksum(reopened.state) !== reopened.scenarioChecksum) {
              throw new McpServiceError(
                "validation_failed",
                "Scenario export failed its internal round-trip checksum validation",
              );
            }
            if (`${canonicalStringify(reopened)}\n` !== content) {
              throw new McpServiceError(
                "validation_failed",
                "Scenario export failed deterministic round-trip validation",
              );
            }
            return {
              status: "verified" as const,
              parser: "json/scenario-snapshot-v1" as const,
              json_parse: true,
              content_identity: true,
              portable_integrity: true,
              deterministic_round_trip: true,
              reopened_revision: reopened.sourceRevision,
              reopened_state_checksum: reopened.scenarioChecksum,
            };
          })();
    const includeContent = input.response_mode !== "validated-manifest";
    return {
      media_type:
        scoped === undefined
          ? "application/vnd.rfstudio.project+json"
          : "application/vnd.rfstudio.scenario-snapshot+json",
      filename:
        scoped === undefined
          ? `${safeFilename(state.project.name)}.rfstudio.json`
          : `${safeFilename(state.project.name)}-${safeFilename(scoped.projection.scenarioId)}.scenario.json`,
      sha256,
      byte_length: byteLength,
      content_included: includeContent,
      ...(includeContent ? { content } : {}),
      round_trip_validation: validation,
      export_scope: scoped === undefined ? "complete-project" : "scenario-snapshot",
      scenario_ref: scenarioRef ?? null,
      history_included: scoped === undefined,
    };
  }

  async generatePtpAssessment(input: PtpAssessmentInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("reports");
    const scoped = reportState(ledger, this.context.scope, input);
    const report = buildPtpAssessment(scoped.state, scoped.generatedAt, {
      ...reportOptions(input),
      sourceRevision: currentSnapshot(ledger).revision,
      calculationCommitOrder: calculationCommitOrder(ledger),
      catalogLookup: createSyntheticBomLookup(),
      ...(input.link_id === undefined ? {} : { linkId: input.link_id }),
    });
    const response = reportResponse(
      ledger,
      scoped.scenarioRef,
      report,
      undefined,
      "ptp-assessment",
    );
    if (input.include_markdown) {
      const content = ptpAssessmentToMarkdown(report);
      const byteLength = Buffer.byteLength(content, "utf8");
      if (byteLength > MAX_PACKAGE_INPUT_BYTES)
        throw new McpServiceError(
          "validation_failed",
          "Assessment Markdown exceeds the response limit",
        );
      response.markdown = {
        content,
        media_type: "text/markdown; charset=utf-8",
        filename: `${safeFilename(scoped.state.project.name)}-ptp-assessment.md`,
        sha256: digest(content),
        byte_length: byteLength,
      };
    }
    return response;
  }

  async generateBomReport(input: BomReportInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("reports");
    const scoped = reportState(ledger, this.context.scope, input);
    const report = buildBomReport(scoped.state, scoped.generatedAt, {
      ...reportOptions(input),
      catalogLookup: createSyntheticBomLookup(),
    });
    const csv = input.include_csv ? bomReportToCsv(report) : undefined;
    const response = reportResponse(ledger, scoped.scenarioRef, report, csv, "bill-of-materials");
    if (input.include_procurement_csv) {
      response.procurement_csv = reportCsvEnvelope(
        ledger,
        bomProcurementToCsv(report),
        "procurement-bill-of-materials",
      );
    }
    return response;
  }

  async generateUsLicensingWorksheet(input: ReportInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("reports");
    const scoped = reportState(ledger, this.context.scope, input);
    const report = buildLicensingWorksheet(scoped.state, scoped.generatedAt, reportOptions(input));
    return reportResponse(
      ledger,
      scoped.scenarioRef,
      report,
      input.include_csv ? licensingWorksheetToCsv(report) : undefined,
      "us-licensing-worksheet",
    );
  }

  async generateAcceptanceTestPackage(input: Omit<ReportInput, "include_csv">) {
    const ledger = await this.context.load("reports");
    const scoped = reportState(ledger, this.context.scope, input);
    const report = buildAcceptanceTestPackage(
      scoped.state,
      scoped.generatedAt,
      reportOptions(input),
    );
    return reportResponse(ledger, scoped.scenarioRef, report, undefined, "acceptance-test-package");
  }

  async generateCapacityReport(input: CapacityReportInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("reports");
    const scoped = reportState(ledger, this.context.scope, input);
    assertCapacityInputs(input.capacity_inputs);
    const report = buildCapacityReport(
      scoped.state,
      input.capacity_inputs,
      scoped.generatedAt,
      reportOptions(input),
    );
    return reportResponse(
      ledger,
      scoped.scenarioRef,
      report,
      input.include_csv ? capacityReportToCsv(report) : undefined,
      "capacity",
    );
  }
}

async function validateArtifact(
  format: ProjectArtifactFormat,
  content: string | Uint8Array,
): Promise<{
  accepted: boolean;
  parser:
    | "import-core/inspectGeoJson"
    | "import-core/previewKmlMigration"
    | "import-core/previewLppMigration";
}> {
  if (format === "geojson") {
    if (typeof content !== "string") throw new TypeError("GeoJSON export must be UTF-8 text");
    return {
      accepted: inspectGeoJson(utf8Source(content)).accepted,
      parser: "import-core/inspectGeoJson",
    };
  }
  if (format === "kml") {
    if (typeof content !== "string") throw new TypeError("KML export must be UTF-8 text");
    return {
      accepted: previewKmlMigration(utf8Source(content), "kml").accepted,
      parser: "import-core/previewKmlMigration",
    };
  }
  if (typeof content === "string") throw new TypeError("LPP export must be binary");
  return {
    accepted: (await previewLppMigration({ bytes: content })).accepted,
    parser: "import-core/previewLppMigration",
  };
}

function reportOptions(input: ReportInput): { securityProfile?: "customer" | "internal" } {
  return input.security_profile === undefined ? {} : { securityProfile: input.security_profile };
}
