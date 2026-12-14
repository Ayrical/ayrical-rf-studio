import {
  currentSnapshot,
  currentState,
  type ProjectLedger,
  type ProjectState,
} from "@ayrical-rf/project-core";
import type { LinkCapacityInput } from "@ayrical-rf/report-core";
import { type ConnectionScope, scopedScenario } from "./policy.js";
import {
  assertBoundedText,
  digest,
  referencedScenarioState,
  safeFilename,
} from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import {
  MAX_CAPACITY_INPUTS,
  MAX_CAPACITY_MBPS,
  MAX_REPORT_CSV_BYTES,
  type ReportInput,
} from "./service-types.js";

export function reportState(
  ledger: ProjectLedger,
  scope: ConnectionScope,
  input: Pick<ReportInput, "generated_at" | "scenario_ref">,
): { state: ProjectState; scenarioRef?: string; generatedAt: string } {
  assertBoundedText(input.generated_at, "generated_at", 128);
  if (!input.generated_at.includes("T") || !Number.isFinite(Date.parse(input.generated_at))) {
    throw new McpServiceError("validation_failed", "generated_at must be an ISO date-time");
  }
  const state = currentState(ledger);
  const scenarioRef = scopedScenario(scope, input.scenario_ref);
  if (scenarioRef === undefined) return { state, generatedAt: input.generated_at };
  return {
    state: referencedScenarioState(state, scenarioRef),
    scenarioRef,
    generatedAt: input.generated_at,
  };
}

export function assertCapacityInputs(inputs: LinkCapacityInput[]): void {
  if (!Array.isArray(inputs))
    throw new McpServiceError("validation_failed", "capacity_inputs must be an array");
  if (inputs.length > MAX_CAPACITY_INPUTS) {
    throw new McpServiceError(
      "validation_failed",
      `capacity_inputs exceeds the ${MAX_CAPACITY_INPUTS} item limit`,
    );
  }
  for (const [index, input] of inputs.entries()) {
    assertBoundedText(input.linkId, `capacity_inputs[${index}].linkId`, 256);
    assertBoundedText(input.source, `capacity_inputs[${index}].source`, 2_048);
    assertBoundedCapacity(
      input.engineeredCapacityMbps,
      `capacity_inputs[${index}].engineeredCapacityMbps`,
      false,
    );
    assertBoundedCapacity(
      input.requiredCapacityMbps,
      `capacity_inputs[${index}].requiredCapacityMbps`,
      true,
    );
    if (input.observedPeakMbps !== undefined) {
      assertBoundedCapacity(
        input.observedPeakMbps,
        `capacity_inputs[${index}].observedPeakMbps`,
        true,
      );
    }
    if (
      input.confidence !== undefined &&
      (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1)
    ) {
      throw new McpServiceError(
        "validation_failed",
        `capacity_inputs[${index}].confidence must be between 0 and 1`,
      );
    }
  }
}

export function assertBoundedCapacity(value: number, name: string, allowZero: boolean): void {
  if (
    !Number.isFinite(value) ||
    (allowZero ? value < 0 : value <= 0) ||
    value > MAX_CAPACITY_MBPS
  ) {
    const lowerBound = allowZero ? "between 0 and" : "greater than 0 and no more than";
    throw new McpServiceError(
      "validation_failed",
      `${name} must be ${lowerBound} ${MAX_CAPACITY_MBPS}`,
    );
  }
}

export function reportResponse(
  ledger: ProjectLedger,
  scenarioRef: string | undefined,
  report: object,
  csv: string | undefined,
  filenameStem: string,
): Record<string, unknown> {
  const response: Record<string, unknown> = {
    report,
    revision: currentSnapshot(ledger).revision,
    scenario_ref: scenarioRef ?? null,
  };
  if (csv === undefined) return response;
  response.csv = reportCsvEnvelope(ledger, csv, filenameStem);
  return response;
}

export function reportCsvEnvelope(
  ledger: ProjectLedger,
  csv: string,
  filenameStem: string,
): Record<string, unknown> {
  const byteLength = Buffer.byteLength(csv, "utf8");
  if (byteLength > MAX_REPORT_CSV_BYTES) {
    throw new McpServiceError(
      "validation_failed",
      `CSV export exceeds the ${MAX_REPORT_CSV_BYTES} byte MCP response limit; use the desktop report export`,
    );
  }
  return {
    media_type: "text/csv; charset=utf-8",
    filename: `${safeFilename(currentState(ledger).project.name)}-${filenameStem}.csv`,
    sha256: digest(csv),
    byte_length: byteLength,
    content: csv,
  };
}
