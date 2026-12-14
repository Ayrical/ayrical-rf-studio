import {
  assertPmpEvaluationInput,
  createEmptyProject,
  createProjectLedger,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { recordPmpEvaluation } from "@ayrical-rf/rf-project";
import fixture from "../../../../../packages/rf-project/test/fixtures/pmp-reference-v1.json";
export const pmpNow = "2026-09-04T00:00:00.000Z";
export const pmpOptions = (id: string, revision: number) => ({
  transactionId: id,
  expectedRevision: revision,
  actorId: "reviewer",
  actorType: "human" as const,
  reason: "Review sourced PMP results",
  occurredAt: pmpNow,
});
export function pmpInput() {
  const input: unknown = structuredClone(fixture);
  assertPmpEvaluationInput(input);
  return input;
}
export function pmpLedger() {
  const input = pmpInput();
  const state = createEmptyProject({
    projectId: "pmp-review",
    name: "Network",
    actorId: "reviewer",
    createdAt: pmpNow,
  });
  state.scenarios[0]!.name = "Valley plan";
  state.sites = [input.sector.ap, ...input.subscribers.map((s) => s.terminal)].map((t, index) => ({
    id: t.siteId,
    scenarioId: "baseline",
    name: ["Hill tower", "Farm", "School"][index]!,
    location: { latitude: t.latitude, longitude: t.longitude },
    groundElevationM: t.groundElevationM,
    tags: [],
    provenance: { method: "manual" as const, actorId: "reviewer", recordedAt: pmpNow },
  }));
  return createProjectLedger(state);
}
export function addPmp(
  ledger: ProjectLedger = pmpLedger(),
  id = "evaluation-private-id",
  limit = 1000,
  occurredAt = pmpNow,
) {
  const input = pmpInput();
  input.capacity.upstreamLimitMbps = limit;
  return recordPmpEvaluation(
    ledger,
    { id, scenarioId: "baseline", inputs: input },
    { ...pmpOptions(id, ledger.transactions.length), occurredAt },
  ).ledger;
}
