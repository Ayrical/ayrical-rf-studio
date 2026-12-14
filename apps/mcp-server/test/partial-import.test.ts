import { previewImport, utf8Source } from "@ayrical-rf/import-core";
import {
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { applyProjectImport } from "../../web/src/studio/domain/importWorkflow.js";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";

const NOW = "2026-07-14T12:00:00.000Z";
const CSV = "id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\nc,Charlie,42,-107\n";
const SOURCE = { encoding: "utf8" as const, file_name: "survey.csv", content: CSV };
const MAPPING = {
  kind: "site" as const,
  externalKey: "id",
  name: "name",
  latitude: "lat",
  longitude: "lon",
};

function ledger() {
  return createProjectLedger(
    createEmptyProject({
      projectId: "partial-import-project",
      name: "Partial import",
      createdAt: NOW,
      actorId: "owner",
    }),
  );
}

function scope(): ConnectionScope {
  return {
    actorId: "agent-7",
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "partial-import-project",
  };
}

function structured(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  if (typeof result.structuredContent !== "object" || result.structuredContent === null) {
    throw new Error("Expected structured MCP content");
  }
  return result.structuredContent as Record<string, unknown>;
}

describe("partial import application contract", () => {
  it("keeps browser and MCP transaction reasons byte-identical for the same exclusion", async () => {
    const preview = previewImport(utf8Source(CSV, "survey.csv"), "csv", { mapping: MAPPING });
    const browserLedger = ledger();
    const browser = applyProjectImport(browserLedger, preview, {
      actorId: "user:local",
      expectedRevision: currentSnapshot(browserLedger).revision,
      occurredAt: NOW,
      reason: "Import surveyed sites",
      scenarioId: "baseline",
      transactionId: "transaction:browser-partial-import",
      application: { kind: "site", exclusions: [{ recordIndex: 1 }] },
    });

    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const mcp = await service.applyImport({
      format: "csv",
      source: SOURCE,
      mapping: MAPPING,
      application: { kind: "site", exclusions: [{ recordIndex: 1 }] },
      expected_revision: 0,
      idempotency_key: "mcp-partial-import",
      reason: "Import surveyed sites",
    });

    const expected = "Import surveyed sites — excluded 1 row: line 3 (REQUIRED_VALUE_MISSING)";
    expect(browser.transaction.reason).toBe(expected);
    expect(mcp.transaction.reason).toBe(expected);
    expect(browser.transaction.reason).toBe(mcp.transaction.reason);
  });

  it("round-trips preview-derived recordIndex through MCP and rejects unknown shapes", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const server = createPlannerMcpServer({ repository, scope: scope(), now: () => NOW });
    const client = new Client({ name: "partial-import-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const previewResult = await client.callTool({
        name: "preview_import",
        arguments: { format: "csv", source: SOURCE, mapping: MAPPING },
      });
      expect(previewResult.isError).not.toBe(true);
      const preview = structured(previewResult);
      const diagnostic = (preview.diagnostics as Array<Record<string, unknown>>).find(
        ({ code }) => code === "REQUIRED_VALUE_MISSING",
      );
      expect(diagnostic?.recordIndex).toBe(1);

      const malformed = await client.callTool({
        name: "apply_import",
        arguments: {
          format: "csv",
          source: SOURCE,
          mapping: MAPPING,
          application: {
            kind: "site",
            exclusions: [{ recordIndex: diagnostic?.recordIndex, reasonCode: "invented" }],
          },
          expected_revision: 0,
          idempotency_key: "malformed-exclusion",
          reason: "Must fail schema validation",
        },
      });
      expect(malformed.isError).toBe(true);
      expect(currentSnapshot(await repository.load()).revision).toBe(0);

      const appliedResult = await client.callTool({
        name: "apply_import",
        arguments: {
          format: "csv",
          source: SOURCE,
          mapping: MAPPING,
          application: {
            kind: "site",
            exclusions: [{ recordIndex: diagnostic?.recordIndex }],
          },
          expected_revision: 0,
          idempotency_key: "preview-derived-exclusion",
          reason: "Import surveyed sites",
        },
      });
      expect(appliedResult.isError, JSON.stringify(appliedResult.content)).not.toBe(true);
      expect(structured(appliedResult)).toMatchObject({
        applied_import: { record_count: 2, scenario_ref: "baseline" },
        transaction: {
          reason: "Import surveyed sites — excluded 1 row: line 3 (REQUIRED_VALUE_MISSING)",
        },
      });
      expect(currentState(await repository.load()).sites.map(({ name }) => name)).toEqual(
        expect.arrayContaining(["Alpha", "Charlie"]),
      );
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("still blocks when any error row is not excluded and composes into the target scenario", async () => {
    const repository = new InMemoryProjectRepository(ledger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await service.createScenario({
      expected_revision: 0,
      idempotency_key: "create-experiment",
      reason: "Create import target",
      scenario: { id: "experiment", name: "Experiment" },
    });
    await expect(
      service.applyImport({
        format: "csv",
        source: SOURCE,
        mapping: MAPPING,
        application: { kind: "site", exclusions: [{ recordIndex: 0 }] },
        scenario_ref: "experiment",
        expected_revision: 1,
        idempotency_key: "leave-error-unexcluded",
        reason: "Must remain atomic",
      }),
    ).rejects.toThrow("error diagnostics");
    expect(currentSnapshot(await repository.load()).revision).toBe(1);

    await service.applyImport({
      format: "csv",
      source: SOURCE,
      mapping: MAPPING,
      application: { kind: "site", exclusions: [{ recordIndex: 1 }] },
      scenario_ref: "experiment",
      expected_revision: 1,
      idempotency_key: "partial-into-experiment",
      reason: "Import into experiment",
    });
    expect(currentState(await repository.load()).sites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Alpha", scenarioId: "experiment" }),
        expect.objectContaining({ name: "Charlie", scenarioId: "experiment" }),
      ]),
    );
  });
});
