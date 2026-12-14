export type McpServiceErrorCode =
  | "not_found"
  | "dependency_conflict"
  | "validation_failed"
  | "scenario_required"
  | "commit_outcome_unknown";

export type ScenarioRequiredReason =
  | { kind: "create_or_clone_scenario" }
  | { kind: "explicit_baseline_required"; scenario_ref: "baseline" }
  | { kind: "owned_scenario_required"; actor_id: string }
  | { kind: "unscoped_connection_required" };

export class McpServiceError extends Error {
  readonly code: McpServiceErrorCode;
  readonly reasons: ScenarioRequiredReason[] | undefined;

  constructor(
    code: McpServiceErrorCode,
    message: string,
    options: { reasons?: ScenarioRequiredReason[] } = {},
  ) {
    super(message);
    this.name = "McpServiceError";
    this.code = code;
    this.reasons = options.reasons;
  }
}
