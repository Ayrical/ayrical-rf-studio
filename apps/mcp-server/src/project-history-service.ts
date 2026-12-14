import {
  analyzeTransactionScenarioImpact,
  applyRecordedEvent,
  checksum,
  cloneJson,
  compareNamedRevisions as compareNamedRevisionStates,
  compareProjectRevisions as compareProjectRevisionStates,
  createNamedRevision as createNamedRevisionMarker,
  currentSnapshot,
  currentState,
  listNamedRevisions as listRevisionMarkers,
  type NamedRevision,
  type ProjectLedger,
  type ProjectState,
  projectScenario,
  resolveNamedRevision,
  revertTransaction as revertLedgerTransaction,
  type ScenarioMutationBlock,
  type ScenarioTransactionView,
  scopeTransactionToScenario,
  summarizeScenario,
  type Transaction,
  type TransactionScenarioImpact,
} from "@ayrical-rf/project-core";
import {
  AuthorizationError,
  assertAuthorized,
  featureForEntityType,
  scopedScenario,
} from "./policy.js";
import {
  assertEquipmentNotReferencedByArchivedScenario,
  entityCounts,
  referencedScenarioState,
} from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type { NamedRevisionInput, WriteEnvelope, WriteResult } from "./service-types.js";
import { namedRevisionInputSchema } from "./tool-schemas.js";

export function projectValidationResult(ledger: ProjectLedger): Record<string, unknown> {
  const snapshot = currentSnapshot(ledger);
  return {
    valid: true,
    project: snapshot.state.project,
    revision: snapshot.revision,
    transactions: ledger.transactions.length,
    checksum: snapshot.checksum,
    format_version: ledger.formatVersion,
    schema_version: snapshot.state.schemaVersion,
  };
}

interface RevisionDiffInput {
  scenario_ref?: string | undefined;
  max_changes?: number | undefined;
  max_paths_per_change?: number | undefined;
  max_serialized_bytes?: number | undefined;
}

function diffOptions(input: RevisionDiffInput, scenarioId: string | undefined) {
  return {
    ...(scenarioId === undefined ? {} : { scenarioId }),
    ...(input.max_changes === undefined ? {} : { maxChanges: input.max_changes }),
    ...(input.max_paths_per_change === undefined
      ? {}
      : { maxPathsPerChange: input.max_paths_per_change }),
    ...(input.max_serialized_bytes === undefined
      ? {}
      : { maxSerializedBytes: input.max_serialized_bytes }),
  };
}

function visibleRevision(marker: NamedRevision, scenarioRef: string | undefined): boolean {
  return scenarioRef === undefined || marker.scenarioId === scenarioRef;
}

export class ProjectHistoryService {
  constructor(private readonly context: ServiceContext) {}

  async getProject(): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("projects");
    const snapshot = currentSnapshot(ledger);
    const state = currentState(ledger);
    const scenarioRef = this.context.scope.scenarioRef;
    const projected = scenarioRef === undefined ? undefined : projectScenario(state, scenarioRef);
    const visibleState =
      scenarioRef === undefined ? state : referencedScenarioState(state, scenarioRef);
    return {
      project: state.project,
      scenarios:
        scenarioRef === undefined
          ? state.scenarios
          : [summarizeScenario(state, scenarioRef).scenario],
      ...(projected === undefined
        ? {}
        : {
            base_scenario_ids: projected.baseScenarioIds,
            scenario_inheritance: "none",
          }),
      revision: snapshot.revision,
      checksum: projected === undefined ? snapshot.checksum : checksum(visibleState),
      entity_counts: entityCounts({
        ...visibleState,
        scenarios:
          scenarioRef === undefined
            ? visibleState.scenarios
            : visibleState.scenarios.filter(({ id }) => id === scenarioRef),
      }),
      scope: {
        read_only: this.context.scope.readOnly,
        scenario_ref: this.context.scope.scenarioRef ?? null,
        scenario_mode: this.context.scope.scenarioMode ?? null,
        features: [...this.context.scope.features].sort(),
      },
    };
  }

  async validateProject(): Promise<Record<string, unknown>> {
    return projectValidationResult(await this.context.load("projects"));
  }

  async listTransactions(input: {
    offset?: number | undefined;
    limit?: number | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("history");
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 100;
    const scenarioRef = this.context.scope.scenarioRef;
    if (scenarioRef === undefined) {
      return {
        transactions: [...ledger.transactions]
          .reverse()
          .slice(offset, offset + limit)
          .map((transaction) => cloneJson(transaction)),
        offset,
        limit,
        total: ledger.transactions.length,
        revision: currentSnapshot(ledger).revision,
      };
    }

    let total = 0;
    replayTransactionStates(ledger, (transaction, state) => {
      const scoped = scopeTransactionToScenario(
        analyzeTransactionScenarioImpact(state, transaction),
        scenarioRef,
      );
      if (scoped.view) total += 1;
      return undefined;
    });

    // Results are newest-first, while visibility must be evaluated against state replayed
    // oldest-first. A second replay collects only the requested forward-index window instead of
    // retaining a complete project state or projected transaction for every history entry.
    const forwardStart = Math.max(0, total - offset - limit);
    const forwardEnd = Math.max(0, total - offset);
    const transactions: ScenarioTransactionView[] = [];
    let visibleIndex = 0;
    if (forwardStart < forwardEnd) {
      replayTransactionStates(ledger, (transaction, state) => {
        const scoped = scopeTransactionToScenario(
          analyzeTransactionScenarioImpact(state, transaction),
          scenarioRef,
        );
        if (!scoped.view) return undefined;
        if (visibleIndex >= forwardStart && visibleIndex < forwardEnd) {
          transactions.push(scoped.view);
        }
        visibleIndex += 1;
        return undefined;
      });
      transactions.reverse();
    }
    return {
      transactions,
      offset,
      limit,
      total,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async getTransaction(input: { transaction_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("history");
    const transaction = ledger.transactions.find(
      (candidate) => candidate.id === input.transaction_id,
    );
    if (!transaction)
      throw new McpServiceError("not_found", `Transaction '${input.transaction_id}' was not found`);
    const scenarioRef = this.context.scope.scenarioRef;
    if (scenarioRef === undefined)
      return { transaction: cloneJson(transaction), revision: currentSnapshot(ledger).revision };
    let projected: ReturnType<typeof scopeTransactionToScenario>["view"];
    replayTransactionStates(ledger, (candidate, state) => {
      if (candidate.id !== transaction.id) return undefined;
      projected = scopeTransactionToScenario(
        analyzeTransactionScenarioImpact(state, candidate),
        scenarioRef,
      ).view;
      return false;
    });
    if (!projected)
      throw new McpServiceError(
        "not_found",
        `Transaction '${input.transaction_id}' was not found in this scope`,
      );
    return { transaction: projected, revision: currentSnapshot(ledger).revision };
  }

  async listNamedRevisions(input: {
    offset?: number | undefined;
    limit?: number | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("history");
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 100;
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new McpServiceError("validation_failed", "offset must be non-negative");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000)
      throw new McpServiceError("validation_failed", "limit must be between 1 and 1000");
    const visible = listRevisionMarkers(ledger).filter((marker) =>
      visibleRevision(marker, this.context.scope.scenarioRef),
    );
    return {
      named_revisions: visible
        .slice()
        .reverse()
        .slice(offset, offset + limit),
      offset,
      limit,
      total: visible.length,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async getNamedRevision(input: { revision_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("history");
    const marker = resolveNamedRevision(ledger, input.revision_id);
    if (!visibleRevision(marker, this.context.scope.scenarioRef))
      throw new McpServiceError(
        "not_found",
        `Named revision '${input.revision_id}' was not found in this scope`,
      );
    return { named_revision: marker, revision: currentSnapshot(ledger).revision };
  }

  async compareProjectRevisions(
    input: RevisionDiffInput & { left_revision: number; right_revision: number },
  ): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("history");
    const scenarioId = scopedScenario(this.context.scope, input.scenario_ref);
    return {
      diff: compareProjectRevisionStates(
        ledger,
        input.left_revision,
        input.right_revision,
        diffOptions(input, scenarioId),
      ),
      revision: currentSnapshot(ledger).revision,
      semantics: "bounded-structural-revision-diff",
    };
  }

  async compareNamedRevisions(
    input: RevisionDiffInput & { left_revision_id: string; right_revision_id: string },
  ): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("history");
    const scenarioRef = this.context.scope.scenarioRef;
    if (scenarioRef !== undefined) {
      const left = resolveNamedRevision(ledger, input.left_revision_id);
      const right = resolveNamedRevision(ledger, input.right_revision_id);
      if (!visibleRevision(left, scenarioRef) || !visibleRevision(right, scenarioRef)) {
        throw new McpServiceError(
          "not_found",
          "Both named revisions must belong to this scenario scope",
        );
      }
      return {
        diff: compareProjectRevisionStates(
          ledger,
          left.projectRevision,
          right.projectRevision,
          diffOptions(input, scenarioRef),
        ),
        revision: currentSnapshot(ledger).revision,
        semantics: "bounded-structural-named-revision-diff",
      };
    }
    if (input.scenario_ref !== undefined) {
      scopedScenario(this.context.scope, input.scenario_ref);
      const left = resolveNamedRevision(ledger, input.left_revision_id);
      const right = resolveNamedRevision(ledger, input.right_revision_id);
      return {
        diff: compareProjectRevisionStates(
          ledger,
          left.projectRevision,
          right.projectRevision,
          diffOptions(input, input.scenario_ref),
        ),
        revision: currentSnapshot(ledger).revision,
        semantics: "bounded-structural-named-revision-diff",
      };
    }
    return {
      diff: compareNamedRevisionStates(
        ledger,
        input.left_revision_id,
        input.right_revision_id,
        diffOptions(input, undefined),
      ),
      revision: currentSnapshot(ledger).revision,
      semantics: "bounded-structural-named-revision-diff",
    };
  }

  async createNamedRevision(
    input: WriteEnvelope & { revision: NamedRevisionInput },
  ): Promise<WriteResult> {
    const parsedRevision = namedRevisionInputSchema.parse(input.revision);
    const scenarioId = scopedScenario(this.context.scope, parsedRevision.scenarioId);
    const revision = {
      name: parsedRevision.name,
      ...(parsedRevision.description === undefined
        ? {}
        : { description: parsedRevision.description }),
      ...(scenarioId === undefined ? {} : { scenarioId }),
    };
    const semanticInput = { revision };
    return this.context.write(
      "history",
      "name_revision",
      input,
      semanticInput,
      (ledger, occurredAt) =>
        createNamedRevisionMarker(ledger, revision, {
          transactionId: this.context.transactionId(ledger, input, "name_revision", semanticInput),
          actorId: this.context.scope.actorId,
          actorType: this.context.actorType,
          occurredAt,
          expectedRevision: input.expected_revision,
          reason: input.reason,
        }),
    );
  }

  async revertTransaction(input: WriteEnvelope & { transaction_id: string }): Promise<WriteResult> {
    const semanticInput = { transaction_id: input.transaction_id };
    return this.context.write(
      "history",
      "revert_transaction",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const target = ledger.transactions.find(({ id }) => id === input.transaction_id);
        if (!target)
          throw new McpServiceError(
            "not_found",
            `Transaction '${input.transaction_id}' was not found`,
          );
        const state = currentState(ledger);
        const impact = analyzeTransactionScenarioImpact(state, target);
        assertTransactionMutationAuthorized(this.context, impact);
        assertArchivedReversalSafe(state, impact);
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "revert_transaction",
          semanticInput,
        );
        return revertLedgerTransaction(ledger, input.transaction_id, {
          transactionId,
          actorId: this.context.scope.actorId,
          actorType: this.context.actorType,
          occurredAt,
          expectedRevision: input.expected_revision,
          reason: input.reason,
        });
      },
    );
  }
}

function assertTransactionMutationAuthorized(
  context: ServiceContext,
  impact: TransactionScenarioImpact,
): void {
  for (const event of impact.transaction.events) {
    assertAuthorized(
      context.scope,
      event.type === "project.updated" || event.type === "revision.named"
        ? "projects"
        : featureForEntityType(event.entityType),
      true,
    );
  }
  const scenarioRef = context.scope.scenarioRef;
  if (scenarioRef === undefined) return;
  const scoped = scopeTransactionToScenario(impact, scenarioRef);
  if (!scoped.mutationBlock) return;
  throwMutationAuthorizationError(context, impact, scenarioRef, scoped.mutationBlock);
}

function throwMutationAuthorizationError(
  context: ServiceContext,
  impact: TransactionScenarioImpact,
  scenarioRef: string,
  block: ScenarioMutationBlock,
): never {
  if (block === "project-wide")
    throw new AuthorizationError(
      "Project-wide mutations cannot be reverted on a scenario-scoped connection",
      { authorizationScope: "scenario" },
    );
  if (block === "shared-equipment")
    throw new AuthorizationError(
      `Transaction '${impact.transaction.id}' affects shared equipment referenced outside this scenario`,
      { authorizationScope: "scenario" },
    );
  if (block === "unresolved")
    throw new AuthorizationError(
      `Transaction '${impact.transaction.id}' contains an entity whose scenario cannot be resolved`,
      { authorizationScope: "scenario" },
    );
  const outsideScenario = impact.affectedScenarioIds.find((id) => id !== scenarioRef);
  if (outsideScenario) scopedScenario(context.scope, outsideScenario);
  throw new AuthorizationError(
    `Transaction '${impact.transaction.id}' affects entities outside scenario '${scenarioRef}'`,
    { authorizationScope: "scenario" },
  );
}

function replayTransactionStates(
  ledger: {
    snapshots: { revision: number; state: ProjectState }[];
    transactions: Transaction[];
  },
  visit: (transaction: Transaction, state: ProjectState) => boolean | undefined,
): void {
  const genesis = ledger.snapshots.find(({ revision }) => revision === 0);
  if (!genesis) throw new Error("Project ledger does not contain its required genesis snapshot");
  let state = genesis.state;
  for (const transaction of ledger.transactions) {
    for (const event of transaction.events) state = applyRecordedEvent(state, event);
    if (visit(transaction, state) === false) return;
  }
}

function assertArchivedReversalSafe(state: ProjectState, impact: TransactionScenarioImpact): void {
  const transaction = impact.transaction;
  if (
    transaction.events.length === 1 &&
    transaction.events[0]?.type === "entity.upserted" &&
    transaction.events[0].entityType === "scenario" &&
    (transaction.events[0].before === undefined ||
      !("state" in transaction.events[0].before) ||
      transaction.events[0].before.state !== "archived") &&
    "state" in transaction.events[0].after &&
    transaction.events[0].after.state === "archived"
  ) {
    return;
  }
  for (const eventImpact of impact.events) {
    const event = transaction.events[eventImpact.eventIndex];
    if (!event) throw new Error("Transaction impact references a missing event");
    if (event.type === "project.updated" || event.type === "revision.named") continue;
    if (event.entityType === "equipment") {
      for (const equipmentId of eventImpact.entityIds)
        assertEquipmentNotReferencedByArchivedScenario(state, equipmentId);
      continue;
    }
    for (const scenarioId of eventImpact.scenarioIds) {
      if (
        state.scenarios.some(({ id, state: status }) => id === scenarioId && status === "archived")
      ) {
        throw new McpServiceError(
          "dependency_conflict",
          `Transaction '${transaction.id}' affects archived scenario '${scenarioId}' and cannot be reverted until that scenario is restored to draft`,
        );
      }
    }
  }
}
