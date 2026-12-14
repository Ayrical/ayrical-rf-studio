import { readFileSync } from "node:fs";
import {
  assertPmpEvaluationInput,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  type PmpEvaluationInput,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";
import { plannerServicePayloadJsonSchema } from "../src/service-input-contracts.js";

const NOW = "2026-09-04T00:00:00.000Z";
function setup() {
  const inputs: PmpEvaluationInput = JSON.parse(
    readFileSync(
      new URL("../../../packages/rf-project/test/fixtures/pmp-reference-v1.json", import.meta.url),
      "utf8",
    ),
  );
  assertPmpEvaluationInput(inputs);
  const state = createEmptyProject({
    projectId: "pmp-project",
    name: "PMP",
    actorId: "owner",
    createdAt: NOW,
  });
  state.sites = [inputs.sector.ap, ...inputs.subscribers.map((s) => s.terminal)].map((t) => ({
    id: t.siteId,
    scenarioId: "baseline",
    name: t.siteId,
    location: { latitude: t.latitude, longitude: t.longitude },
    tags: [],
    provenance: { method: "manual", actorId: "owner", recordedAt: NOW },
  }));
  const repository = new InMemoryProjectRepository(createProjectLedger(state));
  const scope = { actorId: "agent-pmp", readOnly: false, features: new Set(FEATURE_GROUPS) };
  const service = new PlannerMcpService({ repository, scope, now: () => NOW });
  const input = {
    expected_revision: 0,
    idempotency_key: "pmp-1",
    reason: "Evaluate explicit PMP assumptions for human review",
    evaluation_id: "pmp-1",
    scenario_ref: "baseline",
    inputs,
  };
  return { repository, scope, service, input };
}

describe("PMP CLI/MCP application boundary", () => {
  it("records an audited idempotent run and reads exact evidence over real MCP", async () => {
    const { repository, scope, input } = setup();
    const server = createPlannerMcpServer({ repository, scope, now: () => NOW });
    const client = new Client({ name: "pmp-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    try {
      const result = await client.callTool({ name: "evaluate_pmp_sector", arguments: input });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const first = await repository.load();
      expect(currentSnapshot(first).revision).toBe(1);
      expect(first.transactions[0]!.actorId).toBe("agent-pmp");
      expect(first.transactions[0]!.reason).toContain("human review");
      expect(currentState(first).pmpEvaluations![0]!.outputs.aggregate.throughputMbps).toBe(60);
      const retry = await client.callTool({ name: "evaluate_pmp_sector", arguments: input });
      expect(retry.isError).not.toBe(true);
      expect(await repository.load()).toEqual(first);
      const read = await client.callTool({
        name: "get_pmp_evaluation",
        arguments: { evaluation_id: "pmp-1" },
      });
      expect(read.structuredContent).toMatchObject({
        current: true,
        evaluation: {
          inputChecksum: currentState(first).pmpEvaluations![0]!.inputChecksum,
          outputs: { aggregate: { throughputMbps: 60 } },
        },
      });
      const invalid = await client.callTool({
        name: "evaluate_pmp_sector",
        arguments: { ...input, inputs: { ...input.inputs, source_path: "/private/source" } },
      });
      expect(invalid.isError).toBe(true);
      expect(await repository.load()).toEqual(first);
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("rejects incomplete emitter coverage without writing a misleading result", async () => {
    const { service, input, repository } = setup();
    input.inputs.interference.emitters[0]!.receivedPowerDbmBySubscriber.pop();
    await expect(service.evaluatePmpSector(input)).rejects.toThrow(/each receiver/);
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });
  it("keeps RF feature, read-only and scenario permissions at the ordinary boundaries", async () => {
    const { service, input, repository, scope } = setup();
    await service.evaluatePmpSector(input);
    const reader = new PlannerMcpService({ repository, scope: { ...scope, readOnly: true } });
    await expect(
      reader.evaluatePmpSector({
        ...input,
        idempotency_key: "second",
        evaluation_id: "second",
        expected_revision: 1,
      }),
    ).rejects.toThrow(/read-only/);
    const other = new PlannerMcpService({ repository, scope: { ...scope, scenarioRef: "other" } });
    await expect(other.getPmpEvaluation({ evaluation_id: "pmp-1" })).rejects.toThrow(/scoped/);
    expect((await other.listPmpEvaluations({})).evaluations).toEqual([]);
    const noRf = new PlannerMcpService({
      repository,
      scope: { ...scope, features: new Set(["projects"] as const) },
    });
    await expect(noRf.getPmpEvaluation({ evaluation_id: "pmp-1" })).rejects.toThrow(/disabled/);
  });
  it("advertises the complete bounded input contract for agent discovery", () => {
    const schema = plannerServicePayloadJsonSchema("evaluatePmpSector");
    const input = (schema.properties as Record<string, Record<string, unknown>>).inputs!;
    expect(input.additionalProperties).toBe(false);
    expect(input.required).toEqual([
      "sector",
      "subscribers",
      "associations",
      "interference",
      "capacity",
    ]);
    expect(
      (input.properties as Record<string, Record<string, unknown>>).subscribers!.maxItems,
    ).toBe(256);
  });
});
