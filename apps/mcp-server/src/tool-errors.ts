import { ImportDependencyError, ImportValidationError } from "@ayrical-rf/import-project";
import { HistoryConflictError } from "@ayrical-rf/project-core";
import { RfValidationError } from "@ayrical-rf/rf-core";
import { z } from "zod/v4";
import { AuthorizationError, type FeatureGroup } from "./policy.js";
import { McpServiceError, type ScenarioRequiredReason } from "./service-errors.js";

export type ToolErrorCode =
  | "authorization_denied"
  | "tool_unavailable"
  | "revision_conflict"
  | "idempotency_conflict"
  | "lock_contention"
  | "not_found"
  | "dependency_conflict"
  | "validation_failed"
  | "scenario_required"
  | "commit_outcome_unknown"
  | "io_error"
  | "network_error"
  | "internal_error";

export type ToolUnavailableReason =
  | { kind: "project_not_yet_created" }
  | { kind: "read_write_required" }
  | { kind: "missing_feature_groups"; missing: FeatureGroup[] }
  | { kind: "not_supported_by_server" }
  | { kind: "out_of_connection_scope" };

export type ToolErrorReason = ToolUnavailableReason | ScenarioRequiredReason;

export class ToolUnavailableError extends Error {
  constructor(
    message: string,
    readonly reasons: ToolUnavailableReason[],
  ) {
    super(message);
    this.name = "ToolUnavailableError";
  }
}

export interface ToolErrorBody {
  code: ToolErrorCode;
  message: string;
  retryable: boolean;
  reasons?: ToolErrorReason[];
  current_revision?: number;
  required_feature?: string;
  authorization_scope?: string;
  field_issues?: Array<{ path: string; message: string }>;
}

function contextualFieldIssues(
  error: unknown,
): Array<{ path: string; message: string }> | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const issues =
    "issues" in error && Array.isArray(error.issues)
      ? error.issues
      : "details" in error && Array.isArray(error.details)
        ? error.details
        : undefined;
  if (issues === undefined) return undefined;
  const normalized = issues.flatMap((issue) => {
    if (typeof issue !== "object" || issue === null || !("message" in issue)) return [];
    const message = String(issue.message);
    const rawPath = "path" in issue ? issue.path : "field" in issue ? issue.field : "";
    const path = Array.isArray(rawPath) ? rawPath.map(String).join(".") : String(rawPath ?? "");
    return [{ path, message }];
  });
  return normalized.length === 0 ? undefined : normalized;
}

export function mapToolError(error: unknown): ToolErrorBody {
  const message = error instanceof Error ? error.message : "Unknown MCP tool failure";
  if (error instanceof ToolUnavailableError) {
    return {
      code: "tool_unavailable",
      message,
      retryable: false,
      reasons: error.reasons,
    };
  }
  if (error instanceof AuthorizationError) {
    return {
      code: "authorization_denied",
      message,
      retryable: false,
      ...(error.requiredFeature === undefined ? {} : { required_feature: error.requiredFeature }),
      ...(error.authorizationScope === undefined
        ? {}
        : { authorization_scope: error.authorizationScope }),
    };
  }
  if (error instanceof z.ZodError) {
    return {
      code: "validation_failed",
      message,
      retryable: false,
      field_issues: error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    };
  }
  if (error instanceof RfValidationError) {
    return {
      code: "validation_failed",
      message,
      retryable: false,
      field_issues: error.issues.map((issue) => ({
        path: issue.field,
        message: issue.message,
      })),
    };
  }
  if (error instanceof ImportValidationError) {
    return { code: "validation_failed", message, retryable: false };
  }
  if (error instanceof ImportDependencyError) {
    return { code: "dependency_conflict", message, retryable: false };
  }
  if (error instanceof McpServiceError) {
    return {
      code: error.code,
      message,
      retryable: error.code === "commit_outcome_unknown",
      ...(error.reasons === undefined ? {} : { reasons: error.reasons }),
    };
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = String(error.code);
    if (code === "EACCES" || code === "EPERM") {
      return {
        code: "io_error",
        message: `${message}. Check file and parent-folder permissions and OS access restrictions before retrying.`,
        retryable: false,
      };
    }
    const transferable = new Set<ToolErrorCode>([
      "authorization_denied",
      "tool_unavailable",
      "revision_conflict",
      "idempotency_conflict",
      "lock_contention",
      "not_found",
      "dependency_conflict",
      "validation_failed",
      "scenario_required",
      "commit_outcome_unknown",
      "io_error",
      "network_error",
      "internal_error",
    ]);
    if (transferable.has(code as ToolErrorCode)) {
      const fieldIssues = contextualFieldIssues(error);
      return {
        code: code as ToolErrorCode,
        message,
        retryable:
          "retryable" in error && typeof error.retryable === "boolean"
            ? error.retryable
            : code === "network_error" || code === "lock_contention",
        ...(fieldIssues === undefined ? {} : { field_issues: fieldIssues }),
      };
    }
  }
  if (error instanceof HistoryConflictError) {
    const currentRevision = /current revision is (\d+)/iu.exec(message)?.[1];
    const code =
      error.kind === undefined
        ? fallbackHistoryConflictCode(message)
        : (
            {
              idempotency: "idempotency_conflict",
              lock: "lock_contention",
              revision: "revision_conflict",
              dependency: "dependency_conflict",
            } as const
          )[error.kind];
    return {
      code,
      message,
      retryable: code === "revision_conflict" || code === "lock_contention",
      ...(currentRevision === undefined ? {} : { current_revision: Number(currentRevision) }),
    };
  }
  // Compatibility fallback for upstream errors that do not expose a typed discriminant.
  if (/was not found|not found in this scope/iu.test(message)) {
    return { code: "not_found", message, retryable: false };
  }
  if (
    /referenced|cannot|belongs to another|outside scenario|archived|read-only until|no changes/iu.test(
      message,
    )
  ) {
    return { code: "dependency_conflict", message, retryable: false };
  }
  if (/invalid|validation|must |exceeds|rejected|unsupported|requires/iu.test(message)) {
    const fieldIssues = contextualFieldIssues(error);
    return {
      code: "validation_failed",
      message,
      retryable: false,
      ...(fieldIssues === undefined ? {} : { field_issues: fieldIssues }),
    };
  }
  return { code: "internal_error", message, retryable: false };
}

function fallbackHistoryConflictCode(message: string): ToolErrorCode {
  if (/idempotency_key/iu.test(message)) return "idempotency_conflict";
  if (/lock/iu.test(message)) return "lock_contention";
  if (/revision|concurrent|content changed/iu.test(message)) return "revision_conflict";
  return "dependency_conflict";
}
