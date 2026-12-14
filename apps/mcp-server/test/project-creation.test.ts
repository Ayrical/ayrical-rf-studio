import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { currentState } from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { createProjectFile } from "../src/project-creation.js";
import { FileProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { featureForTool, TOOL_INVENTORY } from "../src/tool-contracts.js";

const NOW = "2026-08-25T12:00:00.000Z";

function scope(readOnly = false, projectRef = "customer-backbone"): ConnectionScope {
  return {
    actorId: "creation-agent",
    readOnly,
    features: new Set(FEATURE_GROUPS),
    projectRef,
  };
}

function diagnostics() {
  return {
    ok: true as const,
    cli_version: "test",
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    cwd: process.cwd(),
    fetch_available: true,
    dataset_helper_available: false,
    dataset_helper_path: "unavailable",
    project: null,
  };
}

function structured(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null || !("structuredContent" in result)) {
    throw new Error(`Tool returned no structured content: ${JSON.stringify(result)}`);
  }
  return result.structuredContent as Record<string, unknown>;
}

describe("pending-bind project creation", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  async function connect(
    readOnly = false,
    projectRef = "customer-backbone",
    fileName = "Customer Backbone.rfstudio",
  ) {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-mcp-create-"));
    const projectPath = join(directory, fileName);
    const repository = new FileProjectRepository(projectPath);
    const server = createPlannerMcpServer({
      repository,
      scope: scope(readOnly, projectRef),
      now: () => NOW,
      projectBound: false,
      diagnosticsOperations: { getDiagnostics: diagnostics },
    });
    const client = new Client({ name: "project-creation-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    });
    return { client, projectPath, repository, server };
  }

  it("exposes only bootstrap tools, creates with CLI genesis defaults, and enables the same connection", async () => {
    const { client, projectPath, repository } = await connect();
    expect((await client.listTools()).tools.map(({ name }) => name).sort()).toEqual([
      "create_project",
      "get_diagnostics",
    ]);

    const unavailable = await client.callTool({ name: "get_project", arguments: {} });
    expect(unavailable.isError).toBe(true);
    expect(structured(unavailable)).toEqual({
      code: "tool_unavailable",
      message:
        "Create the project first with create_project, or point the connection at an existing project file.",
      retryable: false,
      reasons: [{ kind: "project_not_yet_created" }],
    });

    const created = await client.callTool({ name: "create_project", arguments: {} });
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    expect(structured(created)).toMatchObject({
      project: {
        id: "customer-backbone",
        name: "Customer Backbone",
        createdAt: NOW,
      },
      revision: 0,
    });
    expect(structured(created)).not.toHaveProperty("path");

    const persisted = currentState(await repository.load());
    expect(persisted.project).toMatchObject({
      id: "customer-backbone",
      name: "Customer Backbone",
      createdAt: NOW,
    });
    expect(persisted.scenarios[0]?.provenance).toEqual({
      method: "agent",
      actorId: "creation-agent",
      recordedAt: NOW,
    });

    const cliSharedRepository = new FileProjectRepository(`${projectPath}.cli-parity`);
    await createProjectFile(
      {
        destination: cliSharedRepository.path,
        actorId: "creation-agent",
        actorType: "agent",
        projectId: "customer-backbone",
        name: "Customer Backbone",
        createdAt: NOW,
      },
      { repository: cliSharedRepository },
    );
    expect(await readFile(cliSharedRepository.path, "utf8")).toBe(
      await readFile(projectPath, "utf8"),
    );
    expect((await client.listTools()).tools.map(({ name }) => name).sort()).toEqual(
      TOOL_INVENTORY.filter(
        (name) => featureForTool(name) !== "datasets" || name === "lookup_climate_grid",
      ).sort(),
    );

    const write = await client.callTool({
      name: "create_site",
      arguments: {
        expected_revision: 0,
        idempotency_key: "create-first-site",
        reason: "Prove the pending connection became writable",
        site: {
          id: "site:first",
          name: "First site",
          location: { latitude: 41.5, longitude: -104.5 },
          tags: [],
        },
      },
    });
    expect(write.isError, JSON.stringify(write)).not.toBe(true);
    const read = await client.callTool({ name: "list_sites", arguments: {} });
    expect(structured(read)).toMatchObject({
      count: 1,
      revision: 1,
      sites: [{ id: "site:first" }],
    });

    const second = await client.callTool({ name: "create_project", arguments: {} });
    expect(second.isError).toBe(true);
    expect(structured(second)).toEqual({
      code: "dependency_conflict",
      message:
        "Project 'Customer Backbone' already exists at the configured path; this connection is now bound to it.",
      retryable: false,
    });
  });

  it("binds to a valid project that appears externally while pending", async () => {
    const { client, repository } = await connect();
    await createProjectFile(
      {
        destination: repository.path,
        actorId: "external-creator",
        actorType: "agent",
        projectId: "customer-backbone",
        name: "Externally created project",
        createdAt: NOW,
      },
      { repository },
    );

    const raced = await client.callTool({ name: "create_project", arguments: {} });
    expect(raced.isError).toBe(true);
    expect(structured(raced)).toEqual({
      code: "dependency_conflict",
      message:
        "Project 'Externally created project' already exists at the configured path; this connection is now bound to it.",
      retryable: false,
    });
    expect(
      (await client.callTool({ name: "get_project", arguments: {} })).structuredContent,
    ).toMatchObject({ project: { id: "customer-backbone" }, revision: 0 });
  });

  it("keeps a pending connection unbound when an external project violates project scope", async () => {
    const { client, repository } = await connect(false, "expected-project");
    await createProjectFile(
      {
        destination: repository.path,
        actorId: "external-creator",
        actorType: "agent",
        projectId: "other-project",
        name: "Wrong project",
        createdAt: NOW,
      },
      { repository },
    );

    const raced = await client.callTool({ name: "create_project", arguments: {} });
    expect(structured(raced)).toEqual({
      code: "authorization_denied",
      message: "Connection is scoped to project 'expected-project', not 'other-project'",
      retryable: false,
      authorization_scope: "project",
    });
    expect(structured(await client.callTool({ name: "get_project", arguments: {} }))).toMatchObject(
      {
        code: "tool_unavailable",
        reasons: [{ kind: "project_not_yet_created" }],
      },
    );
  });

  it("maps a vanished parent during creation to a field-native validation error", async () => {
    const { client, projectPath } = await connect();
    const parent = dirname(projectPath);
    await rm(parent, { recursive: true, force: true });

    const result = await client.callTool({ name: "create_project", arguments: {} });
    expect(structured(result)).toEqual({
      code: "validation_failed",
      message: `Parent directory '${parent}' does not exist. Create that directory, then retry create_project.`,
      retryable: false,
    });
  });

  it("uses MCP field names rather than CLI flags in shared genesis validation", async () => {
    const { client } = await connect(false, "irrelevant", "💥");
    const result = await client.callTool({ name: "create_project", arguments: {} });
    expect(structured(result)).toMatchObject({
      code: "validation_failed",
      message: "id (the configured project filename produced no usable slug) is required",
    });
    expect(structured(result).message).not.toContain("--id");
  });

  it("makes a read-only pending connection's bootstrap dead end explicit", async () => {
    const { client, server } = await connect(true);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["get_diagnostics"]);

    const result = await client.callTool({ name: "create_project", arguments: {} });
    expect(result.isError).toBe(true);
    expect(structured(result)).toEqual({
      code: "tool_unavailable",
      message:
        "This read-only connection cannot create its configured project. Reconnect without --read-only, or point the connection at an existing project file.",
      retryable: false,
      reasons: [{ kind: "read_write_required" }],
    });

    const registeredTools = (
      server as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (
              input: Record<string, never>,
              extra: { signal: AbortSignal },
            ) => Promise<unknown>;
          }
        >;
      }
    )._registeredTools;
    const direct = await registeredTools.create_project?.handler(
      {},
      { signal: new AbortController().signal },
    );
    expect(structured(direct)).toEqual({
      code: "authorization_denied",
      message: "This connection is read-only",
      retryable: false,
      authorization_scope: "read_only",
    });
  });
});
