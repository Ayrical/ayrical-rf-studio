import {
  type ScenarioCloneInput as CoreScenarioCloneInput,
  type ScenarioCreateInput as CoreScenarioCreateInput,
  commitTransaction,
  compareScenarioRecords,
  compareScenarioSummaries,
  currentSnapshot,
  currentState,
  type ProjectState,
  planArchiveScenario,
  planCloneScenario,
  planCloneScenarioFromState,
  planCreateScenario,
  planMergeScenario,
  planRestoreScenarioFromRevision,
  planUpdateScenario,
  previewScenarioMerge,
  projectScenario,
  resolveNamedRevision,
  type ScenarioUpdatePatch,
  stateAtRevision,
  summarizeScenario,
} from "@ayrical-rf/project-core";
import { AuthorizationError, scopedScenario } from "./policy.js";
import { referencedScenarioState } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type {
  ScenarioCloneInput,
  ScenarioCloneWriteResult,
  ScenarioCreateInput,
  ScenarioPatchInput,
  ScenarioRevisionRestoreInput,
  ScenarioRevisionRestoreWriteResult,
  WriteEnvelope,
  WriteResult,
} from "./service-types.js";
import { scenarioRevisionRestoreInputSchema } from "./tool-schemas.js";

const MAX_SCENARIO_STATE_RESPONSE_BYTES = 10 * 1024 * 1024;
/** Record entries may use at most half the response limit; the summary keeps the rest. */
const MAX_COMPARED_RECORD_BYTES = 5 * 1024 * 1024;

function agentProvenance(context: ServiceContext, occurredAt: string) {
  return {
    method: context.provenanceMethod,
    actorId: context.scope.actorId,
    recordedAt: occurredAt,
  };
}

function assertNoBaseSemantics(value: object): void {
  if ("baseScenarioId" in value || "base_scenario_id" in value) {
    throw new McpServiceError(
      "dependency_conflict",
      "baseScenarioId is immutable lineage; create an empty scenario or use materialized clone_scenario",
    );
  }
}

function assertBoundedScenarioState(value: object): void {
  const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (bytes > MAX_SCENARIO_STATE_RESPONSE_BYTES) {
    throw new McpServiceError(
      "validation_failed",
      `Scenario state exceeds the ${MAX_SCENARIO_STATE_RESPONSE_BYTES} byte MCP response limit; request the summary instead`,
    );
  }
}

function createValue(input: ScenarioCreateInput): CoreScenarioCreateInput {
  return {
    id: input.id,
    name: input.name,
    ...(input.description === undefined ? {} : { description: input.description }),
  };
}

function cloneValue(input: ScenarioCloneInput): CoreScenarioCloneInput {
  return { sourceScenarioId: input.sourceScenarioId, target: createValue(input.target) };
}

function patchValue(input: ScenarioPatchInput): ScenarioUpdatePatch {
  return {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.state === undefined ? {} : { state: input.state }),
  };
}

function scenarioSummary(state: ProjectState, scenarioId: string): Record<string, unknown> {
  const { sharedEquipmentCount: _sharedEquipmentCount, ...summary } = summarizeScenario(
    state,
    scenarioId,
  );
  return {
    ...summary,
    referencedEquipmentCount: referencedScenarioState(state, scenarioId).equipment.length,
  };
}

export class ScenarioService {
  constructor(private readonly context: ServiceContext) {}

  async listScenarios(): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("projects");
    const state = currentState(ledger);
    const visible = this.context.scope.scenarioRef
      ? [scopedScenario(this.context.scope, this.context.scope.scenarioRef) as string]
      : state.scenarios.map(({ id }) => id);
    const scenarios = visible.map((scenarioId) => scenarioSummary(state, scenarioId));
    return { scenarios, count: scenarios.length, revision: currentSnapshot(ledger).revision };
  }

  async getScenario(input: {
    scenario_id: string;
    include_state?: boolean | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("projects");
    const scenarioId = scopedScenario(this.context.scope, input.scenario_id) as string;
    const state = currentState(ledger);
    const summary = scenarioSummary(state, scenarioId);
    if (!input.include_state) {
      return { summary, revision: currentSnapshot(ledger).revision };
    }
    const projection = projectScenario(state, scenarioId);
    const response = {
      summary,
      state: referencedScenarioState(state, scenarioId),
      scenario_id: projection.scenarioId,
      base_scenario_ids: projection.baseScenarioIds,
      inheritance: "none",
      revision: currentSnapshot(ledger).revision,
    };
    assertBoundedScenarioState(response);
    return response;
  }

  async compareScenarios(input: {
    left_scenario_id: string;
    right_scenario_id: string;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("projects");
    const left = scopedScenario(this.context.scope, input.left_scenario_id) as string;
    const right = scopedScenario(this.context.scope, input.right_scenario_id) as string;
    const state = currentState(ledger);
    return {
      comparison: compareScenarioSummaries(state, left, right),
      // Additive record-level section. Counts alone cannot tell an agent whether two scenarios
      // describe the same sites, and records that cannot be identified are reported as ambiguous
      // rather than guessed at. The entry list is bounded so a very large pair still answers;
      // `counts` and `totalRecordCount` always describe every record.
      records: compareScenarioRecords(state, left, right, {
        maxSerializedBytes: MAX_COMPARED_RECORD_BYTES,
      }),
      revision: currentSnapshot(ledger).revision,
      limitation: "Count deltas are factual record differences, not engineering rankings.",
    };
  }

  async previewScenarioMerge(input: {
    source_scenario_id: string;
    target_scenario_id: string;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("projects");
    scopedScenario(this.context.scope, input.source_scenario_id);
    scopedScenario(this.context.scope, input.target_scenario_id);
    const preview = previewScenarioMerge(
      ledger,
      input.source_scenario_id,
      input.target_scenario_id,
    );
    assertBoundedScenarioState(preview);
    return { preview, revision: currentSnapshot(ledger).revision };
  }

  async mergeScenario(
    input: WriteEnvelope & {
      source_scenario_id: string;
      target_scenario_id: string;
      preview_token: string;
      confirm_reviewed: true;
    },
  ): Promise<WriteResult> {
    if (input.confirm_reviewed !== true)
      throw new McpServiceError(
        "validation_failed",
        "Explicit confirmation of the reviewed preview is required.",
      );
    if (this.context.scope.scenarioRef || this.context.scope.scenarioMode === "branch") {
      throw new AuthorizationError(
        "Merging requires an unscoped connection explicitly authorized to write the destination.",
        { authorizationScope: "scenario" },
      );
    }
    const semanticInput = {
      source_scenario_id: input.source_scenario_id,
      target_scenario_id: input.target_scenario_id,
      preview_token: input.preview_token,
      confirm_reviewed: input.confirm_reviewed,
    };
    return this.context.write(
      "projects",
      "merge_scenario",
      input,
      semanticInput,
      (ledger, occurredAt) =>
        commitTransaction(
          ledger,
          planMergeScenario(
            ledger,
            {
              sourceScenarioId: input.source_scenario_id,
              targetScenarioId: input.target_scenario_id,
              previewToken: input.preview_token,
            },
            agentProvenance(this.context, occurredAt),
          ),
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "merge_scenario",
              semanticInput,
            ),
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        ),
    );
  }

  async createScenario(
    input: WriteEnvelope & { scenario: ScenarioCreateInput },
  ): Promise<WriteResult> {
    assertNoBaseSemantics(input.scenario);
    scopedScenario(this.context.scope, input.scenario.id);
    const semanticInput = { scenario: input.scenario };
    return this.context.write(
      "projects",
      "create_scenario",
      input,
      semanticInput,
      (ledger, occurredAt) =>
        commitTransaction(
          ledger,
          planCreateScenario(
            currentState(ledger),
            createValue(input.scenario),
            agentProvenance(this.context, occurredAt),
          ),
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "create_scenario",
              semanticInput,
            ),
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        ),
    );
  }

  async cloneScenario(
    input: WriteEnvelope & { clone: ScenarioCloneInput },
  ): Promise<ScenarioCloneWriteResult> {
    assertNoBaseSemantics(input.clone.target);
    scopedScenario(this.context.scope, input.clone.sourceScenarioId);
    scopedScenario(this.context.scope, input.clone.target.id);
    const semanticInput = { clone: input.clone };
    const result = await this.context.write(
      "projects",
      "clone_scenario",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const plan = planCloneScenario(
          currentState(ledger),
          cloneValue(input.clone),
          agentProvenance(this.context, occurredAt),
        );
        return commitTransaction(ledger, plan.commands, {
          transactionId: this.context.transactionId(ledger, input, "clone_scenario", semanticInput),
          actorId: this.context.scope.actorId,
          actorType: this.context.actorType,
          occurredAt,
          expectedRevision: input.expected_revision,
          reason: input.reason,
        });
      },
    );
    const saved = await this.context.load("projects");
    const committed = saved.transactions.find(({ id }) => id === result.transaction.id);
    if (!committed)
      throw new McpServiceError("not_found", "Committed scenario clone transaction was not found");
    const sourceOnly = projectScenario(
      stateAtRevision(saved, committed.baseRevision),
      input.clone.sourceScenarioId,
    ).state;
    const plan = planCloneScenario(
      sourceOnly,
      cloneValue(input.clone),
      agentProvenance(this.context, committed.occurredAt),
    );
    return {
      ...result,
      materialized_clone: {
        id_map: plan.idMap,
        omitted_evidence: plan.omittedEvidence,
        inheritance: "none",
      },
    };
  }

  async restoreScenarioFromRevision(
    input: WriteEnvelope & ScenarioRevisionRestoreInput,
  ): Promise<ScenarioRevisionRestoreWriteResult> {
    if (this.context.scope.scenarioRef !== undefined) {
      throw new AuthorizationError(
        "Restoring historical work creates a new scenario and is unavailable in scenario scope",
        { authorizationScope: "scenario" },
      );
    }
    const restore = scenarioRevisionRestoreInputSchema.parse({
      revision_id: input.revision_id,
      ...(input.source_scenario_id === undefined
        ? {}
        : { source_scenario_id: input.source_scenario_id }),
      target: input.target,
    });
    assertNoBaseSemantics(restore.target);
    const semanticInput = {
      revision_id: restore.revision_id,
      ...(restore.source_scenario_id === undefined
        ? {}
        : { source_scenario_id: restore.source_scenario_id }),
      target: restore.target,
    };
    const result = await this.context.write(
      "projects",
      "restore_scenario_from_revision",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const plan = planRestoreScenarioFromRevision(
          ledger,
          {
            revisionId: restore.revision_id,
            ...(restore.source_scenario_id === undefined
              ? {}
              : { sourceScenarioId: restore.source_scenario_id }),
            target: createValue(restore.target),
          },
          agentProvenance(this.context, occurredAt),
        );
        return commitTransaction(ledger, plan.commands, {
          transactionId: this.context.transactionId(
            ledger,
            input,
            "restore_scenario_from_revision",
            semanticInput,
          ),
          actorId: this.context.scope.actorId,
          actorType: this.context.actorType,
          occurredAt,
          expectedRevision: input.expected_revision,
          reason: input.reason,
        });
      },
    );
    const saved = await this.context.load("projects");
    const committed = saved.transactions.find(({ id }) => id === result.transaction.id);
    if (!committed) throw new Error("Committed scenario restore transaction was not found");
    const marker = resolveNamedRevision(saved, input.revision_id);
    const sourceScenarioId = input.source_scenario_id ?? marker.scenarioId;
    if (!sourceScenarioId) throw new Error("A source scenario is required for this named revision");
    const plan = planCloneScenarioFromState(
      stateAtRevision(saved, committed.baseRevision),
      stateAtRevision(saved, marker.projectRevision),
      { sourceScenarioId, target: createValue(input.target) },
      agentProvenance(this.context, committed.occurredAt),
    );
    return {
      ...result,
      restored_from: {
        named_revision: marker,
        source_scenario_id: sourceScenarioId,
        id_map: plan.idMap,
        omitted_evidence: plan.omittedEvidence,
        inheritance: "none",
        head_reset: false,
      },
    };
  }

  async updateScenario(
    input: WriteEnvelope & { scenario_id: string; patch: ScenarioPatchInput },
  ): Promise<WriteResult> {
    assertNoBaseSemantics(input.patch);
    scopedScenario(this.context.scope, input.scenario_id);
    const semanticInput = { scenario_id: input.scenario_id, patch: input.patch };
    return this.context.write(
      "projects",
      "update_scenario",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = state.scenarios.find(({ id }) => id === input.scenario_id);
        if (!before)
          throw new McpServiceError("not_found", `Scenario '${input.scenario_id}' was not found`);
        if (
          before.state === "archived" &&
          (input.patch.state !== "draft" || Object.keys(input.patch).some((key) => key !== "state"))
        ) {
          throw new McpServiceError(
            "dependency_conflict",
            `Scenario '${input.scenario_id}' is archived and read-only; restore it with a state-only transition to draft before editing metadata`,
          );
        }
        return commitTransaction(
          ledger,
          planUpdateScenario(
            state,
            input.scenario_id,
            patchValue(input.patch),
            agentProvenance(this.context, occurredAt),
          ),
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "update_scenario",
              semanticInput,
            ),
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
  }

  async archiveScenario(input: WriteEnvelope & { scenario_id: string }): Promise<WriteResult> {
    scopedScenario(this.context.scope, input.scenario_id);
    const semanticInput = { scenario_id: input.scenario_id };
    return this.context.write(
      "projects",
      "archive_scenario",
      input,
      semanticInput,
      (ledger, occurredAt) =>
        commitTransaction(
          ledger,
          planArchiveScenario(
            currentState(ledger),
            input.scenario_id,
            agentProvenance(this.context, occurredAt),
          ),
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "archive_scenario",
              semanticInput,
            ),
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        ),
    );
  }
}
