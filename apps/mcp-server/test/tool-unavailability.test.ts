import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-08-25T12:00:00.000Z";

function scope(options: {
  features?: ConnectionScope["features"];
  readOnly?: boolean;
  scenarioRef?: string;
}): ConnectionScope {
  return {
    actorId: "gating-agent",
    readOnly: options.readOnly ?? false,
    features: options.features ?? new Set(FEATURE_GROUPS),
    projectRef: "gating-project",
    ...(options.scenarioRef === undefined ? {} : { scenarioRef: options.scenarioRef }),
  };
}

function repository() {
  return new InMemoryProjectRepository(
    createProjectLedger(
      createEmptyProject({
        projectId: "gating-project",
        name: "Structured gating fixture",
        createdAt: NOW,
        actorId: "fixture-owner",
      }),
    ),
  );
}

function structured(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null || !("structuredContent" in result)) {
    throw new Error(`Tool returned no structured content: ${JSON.stringify(result)}`);
  }
  return result.structuredContent as Record<string, unknown>;
}

describe("structured tool unavailability", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => Promise.all(cleanup.splice(0).map((close) => close())));

  async function connect(connectionScope: ConnectionScope, projectBound = true) {
    const server = createPlannerMcpServer({
      repository: repository(),
      scope: connectionScope,
      now: () => NOW,
      projectBound,
    });
    const client = new Client({ name: "gating-contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it.each([
    {
      label: "imports-only read-only",
      connectionScope: scope({ features: new Set(["imports"]), readOnly: true }),
      reasons: [
        { kind: "read_write_required" },
        { kind: "missing_feature_groups", missing: ["topology", "history"] },
      ],
      message:
        "This connection is read-only. Reconnect without --read-only to import data. Start rf-studio mcp with --features imports,topology,history to enable apply_import.",
    },
    {
      label: "imports+history read-only",
      connectionScope: scope({ features: new Set(["imports", "history"]), readOnly: true }),
      reasons: [{ kind: "read_write_required" }],
      message: "This connection is read-only. Reconnect without --read-only to import data.",
    },
  ])("returns the full apply_import gate for $label", async ({
    connectionScope,
    reasons,
    message,
  }) => {
    const client = await connect(connectionScope);
    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain("apply_import");

    const result = await client.callTool({ name: "apply_import", arguments: {} });
    expect(result.isError).toBe(true);
    expect(structured(result)).toEqual({
      code: "tool_unavailable",
      message,
      retryable: false,
      reasons,
    });
  });

  it("reports the pending project gate before every project-backed declaration gate", async () => {
    const client = await connect(scope({ features: new Set(["topology"]), readOnly: true }), false);
    expect((await client.listTools()).tools).toEqual([]);

    const result = await client.callTool({ name: "get_project", arguments: {} });
    expect(result.isError).toBe(true);
    expect(structured(result)).toEqual({
      code: "tool_unavailable",
      message:
        "Create the project first with create_project, or point the connection at an existing project file.",
      retryable: false,
      reasons: [{ kind: "project_not_yet_created" }],
    });
  });

  it("keeps apply_import successful with imports+topology+history on a writable connection", async () => {
    const client = await connect(scope({ features: new Set(["imports", "topology", "history"]) }));
    expect((await client.listTools()).tools.map(({ name }) => name)).toContain("apply_import");

    const result = await client.callTool({
      name: "apply_import",
      arguments: {
        expected_revision: 0,
        idempotency_key: "structured-gating-success",
        reason: "Prove the fully enabled matrix row still succeeds",
        format: "csv",
        source: {
          encoding: "utf8",
          content: "id,name,latitude,longitude\nimported,Imported site,41.5,-104.5\n",
        },
        mapping: {
          kind: "site",
          externalKey: "id",
          name: "name",
          latitude: "latitude",
          longitude: "longitude",
        },
      },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      committed_revision: 1,
      applied_import: { format: "csv", record_count: 1 },
    });
  });

  it.each([
    "download_dataset",
    "get_diagnostics",
  ])("reports that library-only %s lacks its injected adapter", async (name) => {
    const client = await connect(scope({}));
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(name);

    const result = await client.callTool({ name, arguments: {} });
    expect(result.isError).toBe(true);
    expect(structured(result)).toEqual({
      code: "tool_unavailable",
      message: `Run the server through rf-studio mcp to enable ${name}.`,
      retryable: false,
      reasons: [{ kind: "not_supported_by_server" }],
    });
  });

  it("reports when a scenario tool is outside the connection scope", async () => {
    const client = await connect(scope({ scenarioRef: "baseline" }));
    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain(
      "compare_scenarios",
    );

    const result = await client.callTool({ name: "compare_scenarios", arguments: {} });
    expect(result.isError).toBe(true);
    expect(structured(result)).toEqual({
      code: "tool_unavailable",
      message: "Reconnect without --scenario-ref to enable compare_scenarios.",
      retryable: false,
      reasons: [{ kind: "out_of_connection_scope" }],
    });
  });

  it("preserves protocol -32602 for names outside TOOL_INVENTORY", async () => {
    const client = await connect(scope({}));
    await expect(
      client.callTool({ name: "definitely_not_an_rfstudio_tool", arguments: {} }),
    ).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
  });
});
