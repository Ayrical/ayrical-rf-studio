import type { PlannerContractMcpServer } from "./contract-server.js";
import { toolResult } from "./server-support.js";
import type { PlannerMcpService } from "./service.js";
import { PLANNER_SERVICE_INPUT_SHAPES as INPUTS } from "./service-input-contracts.js";

interface RegistrationContext {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
}

export function registerScenarioTools({ server, service }: RegistrationContext): void {
  server.registerTool(
    "list_scenarios",
    {
      description:
        "List factual scenario summaries visible to this connection. baseScenarioId is lineage metadata only and never implies inherited entities.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(await service.listScenarios()),
  );
  server.registerTool(
    "get_scenario",
    {
      description:
        "Get one scenario summary and optionally its exact materialized state. Base entities are never inherited or merged.",
      inputSchema: INPUTS.getScenario,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getScenario(input)),
  );
  server.registerTool(
    "compare_scenarios",
    {
      description:
        "Compare factual scenario record counts and lifecycle/status counts, plus per-record matched/added/removed dispositions. Records whose identity cannot be resolved are reported as ambiguous, never merged. Deltas are not engineering rankings.",
      inputSchema: INPUTS.compareScenarios,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { connectionScope: "unscoped-or-branch" },
    },
    async (input) => toolResult(await service.compareScenarios(input)),
  );
  server.registerTool(
    "preview_scenario_merge",
    {
      description:
        "Review field-level topology changes from an alternative to its original scenario. Detects divergence against the recorded fork and explains blocked merges. Read the full preview with the user before applying.",
      inputSchema: INPUTS.previewScenarioMerge,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { connectionScope: "unscoped-or-branch" },
    },
    async (input) => toolResult(await service.previewScenarioMerge(input)),
  );
  server.registerTool(
    "merge_scenario",
    {
      description:
        "Explicitly apply an approved alternative's reviewed topology changes as one audited reversible transaction. Requires the exact preview_token and confirm_reviewed: true after human review. Refuses stale previews, divergent destinations and scenario/branch-scoped connections. Recalculate affected RF evidence afterward.",
      inputSchema: INPUTS.mergeScenario,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      availability: { connectionScope: "unscoped-or-branch" },
    },
    async (input) => toolResult(await service.mergeScenario(input)),
  );
  server.registerTool(
    "create_scenario",
    {
      description:
        "Create an empty materialized draft scenario owned by the connection actor. In branch mode, write new work into this scenario and ask the user to review it in Studio's compare tab. Implicit baseScenarioId inheritance is rejected.",
      inputSchema: INPUTS.createScenario,
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: { connectionScope: "unscoped-or-branch" },
    },
    async (input) => toolResult(await service.createScenario(input)),
  );
  server.registerTool(
    "clone_scenario",
    {
      description:
        "Atomically materialize an actor-owned topology branch with rewritten IDs and explicit omission of RF design/calculation evidence that must be recreated. Write changes there and ask the user to review it in Studio's compare tab.",
      inputSchema: INPUTS.cloneScenario,
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: { connectionScope: "unscoped-or-branch" },
    },
    async (input) => toolResult(await service.cloneScenario(input)),
  );
  server.registerTool(
    "restore_scenario_from_revision",
    {
      title: "Restore historical work as a new scenario",
      description:
        "Materialize the scenario work pinned by a named revision as a brand-new scenario at the current head. This never moves the head, never rewrites history, and never inherits: it is a forward-only clone. A project-wide marker requires an explicit source_scenario_id. Unavailable on a scenario-scoped connection.",
      inputSchema: INPUTS.restoreScenarioFromRevision,
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: { connectionScope: "unscoped-or-branch" },
    },
    async (input) => toolResult(await service.restoreScenarioFromRevision(input)),
  );
  server.registerTool(
    "update_scenario",
    {
      description:
        "Update scenario metadata or make one audited lifecycle transition. Restore an archived scenario by explicitly transitioning it to draft.",
      inputSchema: INPUTS.updateScenario,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateScenario(input)),
  );
  server.registerTool(
    "archive_scenario",
    {
      description:
        "Archive a scenario without deleting its topology or evidence. Archived scenarios are read-only until explicitly restored to draft.",
      inputSchema: INPUTS.archiveScenario,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.archiveScenario(input)),
  );
}
