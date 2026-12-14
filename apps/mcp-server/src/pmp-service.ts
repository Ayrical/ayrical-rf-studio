import {
  assertPmpEvaluationInput,
  cloneJson,
  currentSnapshot,
  currentState,
  type PmpEvaluationInput,
  pmpEvaluationIsCurrent,
} from "@ayrical-rf/project-core";
import { recordPmpEvaluation } from "@ayrical-rf/rf-project";
import { scopedScenario } from "./policy.js";
import { assertScenarioWritable } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type { WriteEnvelope } from "./service-types.js";

export class PmpService {
  constructor(private readonly context: ServiceContext) {}

  async listPmpEvaluations(input: { scenario_ref?: string | undefined }) {
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const scenarioId = scopedScenario(this.context.scope, input.scenario_ref);
    return {
      evaluations: (state.pmpEvaluations ?? [])
        .filter((r) => scenarioId === undefined || r.scenarioId === scenarioId)
        .map((r) => ({
          id: r.id,
          scenarioId: r.scenarioId,
          sectorId: r.inputs.sector.id,
          status: r.status,
          current: pmpEvaluationIsCurrent(state, r),
          inputChecksum: r.inputChecksum,
          aggregate: r.outputs.aggregate,
        })),
      revision: currentSnapshot(ledger).revision,
    };
  }
  async getPmpEvaluation(input: { evaluation_id: string }) {
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const evaluation = state.pmpEvaluations?.find(({ id }) => id === input.evaluation_id);
    if (!evaluation) throw new McpServiceError("not_found", "PMP evaluation was not found");
    scopedScenario(this.context.scope, evaluation.scenarioId);
    return {
      evaluation: cloneJson(evaluation),
      current: pmpEvaluationIsCurrent(state, evaluation),
      revision: currentSnapshot(ledger).revision,
    };
  }
  async evaluatePmpSector(
    input: WriteEnvelope & {
      evaluation_id: string;
      scenario_ref: string;
      inputs: PmpEvaluationInput;
    },
  ) {
    // Validate before repository writes, even when the service is called without an adapter.
    try {
      assertPmpEvaluationInput(input.inputs);
    } catch (error) {
      throw new McpServiceError(
        "validation_failed",
        error instanceof Error ? error.message : "Invalid PMP snapshot",
      );
    }
    const scenarioId = scopedScenario(this.context.scope, input.scenario_ref)!;
    const semantic = {
      evaluation_id: input.evaluation_id,
      scenario_ref: scenarioId,
      inputs: input.inputs,
    };
    return this.context.write(
      "rf",
      "evaluate_pmp_sector",
      input,
      semantic,
      (ledger, occurredAt) => {
        assertScenarioWritable(currentState(ledger), scenarioId);
        try {
          return recordPmpEvaluation(
            ledger,
            { id: input.evaluation_id, scenarioId, inputs: input.inputs },
            {
              transactionId: this.context.transactionId(
                ledger,
                input,
                "evaluate_pmp_sector",
                semantic,
              ),
              expectedRevision: input.expected_revision,
              actorId: this.context.scope.actorId,
              actorType: this.context.actorType,
              occurredAt,
              reason: input.reason,
              provenanceSource: this.context.provenanceSource,
            },
          ).ledger;
        } catch (error) {
          throw new McpServiceError(
            "validation_failed",
            error instanceof Error ? error.message : "PMP evaluation failed",
          );
        }
      },
      { scenarioWrite: { scenarioRef: scenarioId } },
    );
  }
}
