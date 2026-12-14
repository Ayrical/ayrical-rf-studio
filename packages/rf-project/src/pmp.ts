import {
  assertPmpEvaluationInput,
  cloneJson,
  commitTransaction,
  currentState,
  type PmpEvaluationInput,
  type PmpEvaluationRecord,
  type ProjectLedger,
  pmpDependencyFingerprint,
  pmpEvaluationSchema,
  retainedPmpIdentities,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import type { RfRecordTransactionOptions } from "./index.js";
import { evaluatePmp } from "./pmp-engine.js";

export interface RecordPmpEvaluationInput {
  id: string;
  scenarioId: string;
  inputs: PmpEvaluationInput;
}
export function recordPmpEvaluation(
  ledger: ProjectLedger,
  input: RecordPmpEvaluationInput,
  options: RfRecordTransactionOptions,
): { ledger: ProjectLedger; evaluation: PmpEvaluationRecord; transactionId: string } {
  assertPmpEvaluationInput(input.inputs);
  const state = currentState(ledger);
  if (retainedPmpIdentities(ledger).has(input.id))
    throw new Error(
      `PMP evaluation '${input.id}' already exists; use a new ID for each immutable run`,
    );
  const fingerprint = pmpDependencyFingerprint(state, input.scenarioId, input.inputs);
  if (!fingerprint)
    throw new Error("PMP evaluation references missing or out-of-scenario topology");
  for (const terminal of [
    input.inputs.sector.ap,
    ...input.inputs.subscribers.map((s) => s.terminal),
  ]) {
    const site = state.sites.find(({ id }) => id === terminal.siteId)!;
    if (
      terminal.latitude !== site.location.latitude ||
      terminal.longitude !== site.location.longitude ||
      (site.groundElevationM !== undefined && terminal.groundElevationM !== site.groundElevationM)
    )
      throw new Error(
        `PMP terminal '${terminal.siteId}' coordinates/elevation differ from the stored site`,
      );
  }
  if (!options.reason.trim() || !options.actorId.trim())
    throw new Error("PMP recording requires an actor and review reason");
  const inputs = cloneJson(input.inputs);
  const outputs = evaluatePmp(inputs);
  const evaluation = pmpEvaluationSchema.parse({
    id: input.id,
    recordVersion: 1,
    scenarioId: input.scenarioId,
    model: {
      id: "pmp-explicit-downlink",
      version: "1.0.0",
      implementation: "@ayrical-rf/rf-project/pmp@1.0.0",
    },
    dependencyFingerprint: fingerprint,
    inputChecksum: sha256Checksum(inputs),
    outputChecksum: sha256Checksum(outputs),
    status: "complete",
    inputs,
    outputs,
    provenance: {
      method: "derived",
      actorId: options.actorId,
      recordedAt: options.occurredAt,
      source: options.provenanceSource ?? "@ayrical-rf/rf-project/pmp-explicit-downlink@1.0.0",
    },
  });
  const next = commitTransaction(
    ledger,
    [{ type: "put-entity", entityType: "pmpEvaluation", entity: evaluation }],
    options,
  );
  return { ledger: next, evaluation, transactionId: options.transactionId };
}
