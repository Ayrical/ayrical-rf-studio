/**
 * Transport-free planner application boundary shared by the first-party CLI and MCP adapter.
 * Keep protocol registration and the MCP SDK out of this entry point.
 */
// The CLI reads operator-named files under the same bound; only the error-free variant crosses the
// boundary, so a CLI caller raises a CliError rather than surfacing an McpServiceError.
export { readAtMost } from "./bounded-read.js";
export { getItmEngineCapability } from "./itm-native.js";
export * from "./policy.js";
export * from "./project-creation.js";
export * from "./project-export.js";
export { projectValidationResult } from "./project-history-service.js";
export * from "./repository.js";
export * from "./service.js";
export { transactionNamespace } from "./service-common.js";
export * from "./service-input-contracts.js";
export * from "./tool-errors.js";
export { mapToolError as mapServiceError } from "./tool-errors.js";
