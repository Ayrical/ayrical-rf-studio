import { currentState, HistoryConflictError, type ProjectState } from "@ayrical-rf/project-core";
import { z } from "zod/v4";
import type { PlannerContractMcpServer } from "./contract-server.js";
import { assertAuthorized, assertProjectScope, type ConnectionScope } from "./policy.js";
import { createProjectFile, type ProjectCreationRepository } from "./project-creation.js";
import type { PlannerMcpService } from "./service.js";
import { McpServiceError } from "./service-errors.js";
import { identifier } from "./tool-schemas.js";

interface RegistrationContext {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
  scope: ConnectionScope;
  now?: () => string;
  projectCreationRepository?: ProjectCreationRepository;
}

import { compactCapacityInputs, toolResult } from "./server-support.js";
import {
  PLANNER_SERVICE_INPUT_SHAPES as INPUTS,
  MCP_LIST_TRANSACTIONS_INPUT_SHAPE,
} from "./service-input-contracts.js";

const auditEventOutput = z.object({ type: z.string() }).passthrough();
const fullTransactionOutput = z
  .object({
    id: z.string(),
    commandChecksum: z.string(),
    chainChecksum: z.string(),
    actorId: z.string(),
    actorType: z.enum(["human", "agent", "system"]),
    occurredAt: z.string(),
    expectedRevision: z.number().int().nonnegative().optional(),
    reason: z.string().optional(),
    revertsTransactionId: z.string().optional(),
    baseRevision: z.number().int().nonnegative(),
    committedRevision: z.number().int().positive(),
    events: z.array(auditEventOutput),
  })
  .passthrough();
const scenarioTransactionOutput = z
  .object({
    view: z.literal("scenario-transaction"),
    integrity: z.literal("redacted"),
    scenarioId: z.string(),
    id: z.string(),
    actorId: z.string(),
    actorType: z.enum(["human", "agent", "system"]),
    occurredAt: z.string(),
    expectedRevision: z.number().int().nonnegative().optional(),
    reason: z.string().optional(),
    revertsTransactionId: z.string().optional(),
    baseRevision: z.number().int().nonnegative(),
    committedRevision: z.number().int().positive(),
    events: z.array(auditEventOutput),
  })
  .strict();
const auditTransactionOutput = z.union([fullTransactionOutput, scenarioTransactionOutput]);
const transactionListOutput = {
  transactions: z.array(auditTransactionOutput),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
};
const transactionGetOutput = {
  transaction: auditTransactionOutput,
  revision: z.number().int().nonnegative(),
};
const namedRevisionOutput = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    projectRevision: z.number().int().nonnegative(),
    stateChecksum: z.string(),
    historyChecksum: z.string(),
    scenarioId: z.string().optional(),
    scenarioChecksum: z.string().optional(),
    previousMarkerId: z.string().optional(),
    actorId: z.string(),
    actorType: z.enum(["human", "agent", "system"]),
    createdAt: z.string(),
  })
  .strict();
const namedRevisionListOutput = {
  named_revisions: z.array(namedRevisionOutput),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
};
const namedRevisionGetOutput = {
  named_revision: namedRevisionOutput,
  revision: z.number().int().nonnegative(),
};
const revisionDiffOutput = z
  .object({
    leftRevision: z.number().int().nonnegative(),
    rightRevision: z.number().int().nonnegative(),
    scenarioId: z.string().optional(),
    changes: z.array(
      z
        .object({
          entityType: z.string(),
          entityId: z.string(),
          kind: z.enum(["created", "updated", "deleted"]),
          beforeChecksum: z.string().optional(),
          afterChecksum: z.string().optional(),
          changedPaths: z.array(z.string()),
          pathsTruncated: z.boolean(),
        })
        .strict(),
    ),
    counts: z
      .object({
        created: z.number().int().nonnegative(),
        updated: z.number().int().nonnegative(),
        deleted: z.number().int().nonnegative(),
      })
      .strict(),
    truncated: z.boolean(),
  })
  .strict();

export function registerProjectTools({
  server,
  service,
  scope,
  now,
  projectCreationRepository,
}: RegistrationContext): void {
  server.registerTool(
    "create_project",
    {
      title: "Create configured project",
      description:
        "Create a revision-zero project exclusively at this connection's configured path. Name defaults from the filename stem and id from its slug. This genesis exception accepts no path and no transaction write envelope.",
      inputSchema: {
        name: z.string().trim().min(1).max(512).optional(),
        id: identifier.optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: {
        supportedByServer: projectCreationRepository !== undefined,
        availableWhileProjectPending: true,
        readOnlyMessage:
          "This read-only connection cannot create its configured project. Reconnect without --read-only, or point the connection at an existing project file.",
      },
    },
    async (input) => {
      assertAuthorized(scope, "projects", true);
      const repository = projectCreationRepository;
      if (repository === undefined) throw new Error("Project creation adapter is unavailable");
      if (server.isProjectBound()) {
        throw await bindExistingProject(server, scope, repository);
      }
      const existing = await bindExistingProjectIfPresent(server, scope, repository);
      if (existing !== undefined) throw existing;
      try {
        const created = await createProjectFile(
          {
            destination: repository.path,
            actorId: scope.actorId,
            actorType: "agent",
            ...(input.id === undefined ? {} : { projectId: input.id }),
            ...(input.name === undefined ? {} : { name: input.name }),
            createdAt: now?.() ?? new Date().toISOString(),
          },
          {
            repository,
            validateGenesis: (state) => validateGenesisScope(scope, state),
            validationLabels: {
              name: "name (the configured project filename has no usable stem)",
              id: "id (the configured project filename produced no usable slug)",
            },
          },
        );
        server.markProjectBound();
        const { path: _path, ...response } = created.data;
        return toolResult(response);
      } catch (error) {
        if (error instanceof HistoryConflictError && error.kind === "dependency") {
          throw await bindExistingProject(server, scope, repository);
        }
        throw error;
      }
    },
  );
  server.registerTool(
    "get_project",
    {
      title: "Get scoped project",
      description:
        "Return project metadata, scenarios, revision, checksum, entity counts, and connection scope.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(await service.getProject()),
  );
  server.registerTool(
    "export_project_package",
    {
      title: "Export portable project package",
      description:
        "Return complete portable project JSON by default, canonical-base64 LINKPlanner with format=lpp, or customer-safe UTF-8 GeoJSON/KML with format=geojson|kml. Scenario scope produces an explicit history-free snapshot. Use response_mode=validated-manifest for a compact receipt after internal re-import and deterministic re-export validation.",
      inputSchema: INPUTS.exportProjectPackage,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.exportProjectPackage(input)),
  );
  server.registerTool(
    "validate_project",
    {
      title: "Validate configured project",
      description:
        "Fully validate the configured project through bounded decode, checksum-chain verification, history replay, and graph and RF integrity checks.",
      inputSchema: INPUTS.validateProject,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(await service.validateProject()),
  );
  server.registerTool(
    "list_transactions",
    {
      description:
        "List newest audit transactions first, filtered to visible events on a scenario-scoped connection.",
      inputSchema: MCP_LIST_TRANSACTIONS_INPUT_SHAPE,
      outputSchema: transactionListOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listTransactions(input)),
  );
  server.registerTool(
    "get_transaction",
    {
      description:
        "Get a complete audit transaction when unscoped, or an explicit redacted scenario view without full-transaction integrity checksums when scenario-scoped.",
      inputSchema: INPUTS.getTransaction,
      outputSchema: transactionGetOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getTransaction(input)),
  );
  server.registerTool(
    "list_named_revisions",
    {
      title: "List immutable named revisions",
      description:
        "List named revision markers newest first. A scenario-scoped connection sees only markers bound to its own scenario. Markers are immutable: they can never be renamed, deleted, or reverted.",
      inputSchema: INPUTS.listNamedRevisions,
      outputSchema: namedRevisionListOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listNamedRevisions(input)),
  );
  server.registerTool(
    "get_named_revision",
    {
      title: "Get one immutable named revision",
      description:
        "Get one named revision marker by id. A scenario-scoped marker binds the exact scenario projection checksum; a project-scoped marker stays project-wide.",
      inputSchema: INPUTS.getNamedRevision,
      outputSchema: namedRevisionGetOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getNamedRevision(input)),
  );
  server.registerTool(
    "compare_revisions",
    {
      title: "Compare two numeric project revisions",
      description:
        "Bounded structural diff between two numeric revisions. Changes carry before/after checksums and RFC 6901 changed paths rather than full entity payloads; counts always describe every change even when the list is truncated.",
      inputSchema: INPUTS.compareProjectRevisions,
      outputSchema: {
        diff: revisionDiffOutput,
        revision: z.number().int().nonnegative(),
        semantics: z.literal("bounded-structural-revision-diff"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.compareProjectRevisions(input)),
  );
  server.registerTool(
    "compare_named_revisions",
    {
      title: "Compare two immutable named revisions",
      description:
        "Bounded structural diff between the project revisions two markers pin. Scenario scoping applies only when both markers belong to the same scenario.",
      inputSchema: INPUTS.compareNamedRevisions,
      outputSchema: {
        diff: revisionDiffOutput,
        revision: z.number().int().nonnegative(),
        semantics: z.literal("bounded-structural-named-revision-diff"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.compareNamedRevisions(input)),
  );
  server.registerTool(
    "create_named_revision",
    {
      title: "Name the current project revision",
      description:
        "Record an immutable named revision marker for the current head as an ordinary audited transaction. Names are unique under Unicode NFKC case-folding. A scenario-scoped connection binds the marker to its own scenario. Markers cannot be renamed, deleted, or reverted.",
      inputSchema: INPUTS.createNamedRevision,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createNamedRevision(input)),
  );
  server.registerTool(
    "revert_transaction",
    {
      description:
        "Create a compensating audit transaction that reverses a prior transaction if its entities have not since changed.",
      inputSchema: INPUTS.revertTransaction,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async (input) => toolResult(await service.revertTransaction(input)),
  );
  server.registerTool(
    "generate_ptp_assessment",
    {
      title: "Review a PTP design and its evidence",
      description:
        "Collect current PTP RF evidence, explicit gaps, assigned equipment, BOM and prioritized human review steps. Bundled parts are synthetic. Selects latest ledger attempts and withholds stale, failed, or contradictory numeric results. Does not calculate, mutate the project, or invent availability/capacity/SKUs. Optional Markdown renders the same structured report.",
      inputSchema: INPUTS.generatePtpAssessment,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.generatePtpAssessment(input)),
  );
  server.registerTool(
    "generate_bom_report",
    {
      title: "Generate deterministic bill of materials",
      description:
        "Generate an inventory from assigned project equipment. Procurement examples use synthetic parts. Unassigned devices and draft catalog records remain visible as warnings. Optionally include separate formula-safe inventory and procurement CSV artifacts.",
      inputSchema: INPUTS.generateBomReport,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.generateBomReport(input)),
  );
  server.registerTool(
    "generate_us_licensing_worksheet",
    {
      title: "Generate U.S. licensing worksheet",
      description:
        "Generate a U.S. licensed-microwave data worksheet and missing-input warnings. This is planning output, not an FCC filing or frequency-coordination result. Optionally include formula-safe CSV.",
      inputSchema: INPUTS.generateUsLicensingWorksheet,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.generateUsLicensingWorksheet(input)),
  );
  server.registerTool(
    "generate_acceptance_test_package",
    {
      title: "Generate blank acceptance-test package",
      description:
        "Generate blank, not-tested commissioning sheets for scoped RF links, including per-link durable RF calculation evidence with fail-closed staleness status. The package records expected project values but never claims that field tests were performed.",
      inputSchema: INPUTS.generateAcceptanceTestPackage,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.generateAcceptanceTestPackage(input)),
  );
  server.registerTool(
    "generate_capacity_report",
    {
      title: "Generate sourced capacity report",
      description:
        "Generate a capacity report only from explicit, bounded, per-link engineered/required/observed inputs with a non-empty source, including per-link durable RF calculation evidence with fail-closed staleness status. Missing links are reported as unmodeled; capacity is never inferred or invented. Optionally include formula-safe CSV.",
      inputSchema: INPUTS.generateCapacityReport,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) =>
      toolResult(
        await service.generateCapacityReport({
          ...input,
          capacity_inputs: compactCapacityInputs(input.capacity_inputs),
        }),
      ),
  );
}

function validateGenesisScope(scope: ConnectionScope, state: ProjectState): void {
  assertProjectScope(scope, state.project.id);
  if (
    scope.scenarioRef !== undefined &&
    !state.scenarios.some(({ id }) => id === scope.scenarioRef)
  ) {
    throw new McpServiceError(
      "not_found",
      `Scenario '${scope.scenarioRef}' was not found in the configured project`,
    );
  }
}

async function bindExistingProject(
  server: PlannerContractMcpServer,
  scope: ConnectionScope,
  repository: ProjectCreationRepository,
): Promise<McpServiceError> {
  const state = currentState(await repository.load());
  validateGenesisScope(scope, state);
  server.markProjectBound();
  const project = state.project;
  return new McpServiceError(
    "dependency_conflict",
    `Project '${project.name}' already exists at the configured path; this connection is now bound to it.`,
  );
}

async function bindExistingProjectIfPresent(
  server: PlannerContractMcpServer,
  scope: ConnectionScope,
  repository: ProjectCreationRepository,
): Promise<McpServiceError | undefined> {
  try {
    return await bindExistingProject(server, scope, repository);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" && error !== null && "code" in error && String(error.code) === code
  );
}
