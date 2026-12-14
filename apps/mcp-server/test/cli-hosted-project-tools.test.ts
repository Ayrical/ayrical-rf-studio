import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEmptyProject,
  createProjectLedger,
  exportProjectJson,
  type ProjectState,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArguments } from "../../cli/src/arguments.js";
import { createDiagnosticsToolOperations, runCli } from "../../cli/src/runner.js";
import { MUTATING_TOOL_EFFECT_FEATURES } from "../src/policy.js";
import { FileProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-08-25T12:00:00.000Z";
const directories: string[] = [];
let stdout: string[];

function fixtureState(): ProjectState {
  const state = createEmptyProject({
    projectId: "cli-mcp-project",
    name: "CLI MCP parity",
    createdAt: NOW,
    actorId: "fixture-owner",
  });
  const provenance = { method: "manual" as const, actorId: "fixture-owner", recordedAt: NOW };
  state.scenarios.push({
    id: "google-earth",
    name: "Google Earth",
    state: "draft",
    provenance,
  });
  state.sites.push(
    {
      id: "north",
      scenarioId: "google-earth",
      name: "North & Ridge",
      location: { latitude: 41.9, longitude: -87.6 },
      groundElevationM: 180,
      tags: [],
      provenance,
    },
    {
      id: "south",
      scenarioId: "google-earth",
      name: "South",
      location: { latitude: 41.8, longitude: -87.7 },
      groundElevationM: 170,
      tags: [],
      provenance,
    },
  );
  state.rfLinks.push({
    id: "north-south",
    scenarioId: "google-earth",
    name: "North to South",
    kind: "ptp",
    endpointA: { siteId: "north", antennaHeightM: 30 },
    endpointB: { siteId: "south", antennaHeightM: 28 },
    frequencyMHz: 11_000,
    channelWidthMHz: 40,
    state: "proposed",
    provenance,
  });
  return state;
}

function structured(result: unknown): Record<string, unknown> {
  const structuredContent =
    typeof result === "object" && result !== null && "structuredContent" in result
      ? result.structuredContent
      : undefined;
  if (typeof structuredContent !== "object" || structuredContent === null) {
    throw new Error(`Tool returned no structured content: ${JSON.stringify(result)}`);
  }
  return structuredContent as Record<string, unknown>;
}

describe("CLI-hosted MCP project parity", () => {
  const cleanup: Array<() => Promise<void>> = [];

  beforeEach(() => {
    stdout = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(
      (() => true) as typeof process.stderr.write,
    );
  });

  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
    );
    vi.restoreAllMocks();
  });

  async function connectedReadOnlyServer() {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-cli-mcp-project-"));
    directories.push(directory);
    const projectPath = join(directory, "parity.rfstudio");
    await writeFile(
      projectPath,
      exportProjectJson(createProjectLedger(fixtureState()), true),
      "utf8",
    );
    const cliOptions = {
      ...parseArguments([]).options,
      project: projectPath,
      readOnly: true,
    };
    const server = createPlannerMcpServer({
      repository: new FileProjectRepository(projectPath),
      scope: {
        actorId: "parity-agent",
        readOnly: true,
        features: new Set(["projects"]),
        scenarioRef: "google-earth",
        projectRef: "cli-mcp-project",
      },
      diagnosticsOperations: createDiagnosticsToolOperations(cliOptions),
    });
    const client = new Client({ name: "cli-mcp-project-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return { client, projectPath };
  }

  it.each([
    "geojson",
    "kml",
  ] as const)("returns byte-identical %s for the CLI verb and scenario-scoped MCP export", async (format) => {
    const { client, projectPath } = await connectedReadOnlyServer();
    expect(
      await runCli([
        "export",
        format,
        "--project",
        projectPath,
        "--scenario",
        "google-earth",
        "--output",
        "-",
      ]),
    ).toBe(0);
    const cliContent = stdout.join("");
    stdout.length = 0;

    const result = await client.callTool({
      name: "export_project_package",
      arguments: { format, scenario_ref: "google-earth" },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(structured(result)).toMatchObject({
      content: cliContent,
      content_included: true,
      export_scope: "scenario-snapshot",
      scenario_ref: "google-earth",
      history_included: false,
    });

    const manifest = await client.callTool({
      name: "export_project_package",
      arguments: { format, response_mode: "validated-manifest" },
    });
    expect(manifest.isError, JSON.stringify(manifest)).not.toBe(true);
    expect(structured(manifest)).toMatchObject({ content_included: false });
    expect(structured(manifest)).not.toHaveProperty("content");
  });

  it("mirrors CLI diagnostics and validation under read-only scope", async () => {
    const { client, projectPath } = await connectedReadOnlyServer();
    const tools = (await client.listTools()).tools;
    for (const name of ["get_diagnostics", "validate_project"] as const) {
      expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
      expect(name in MUTATING_TOOL_EFFECT_FEATURES).toBe(false);
    }

    expect(await runCli(["diagnostics", "--project", projectPath, "--json"])).toBe(0);
    const cliDiagnostics = (JSON.parse(stdout.join("")) as { data: unknown }).data;
    stdout.length = 0;
    const diagnostics = await client.callTool({ name: "get_diagnostics", arguments: {} });
    expect(diagnostics.isError, JSON.stringify(diagnostics)).not.toBe(true);
    expect(structured(diagnostics)).toEqual(cliDiagnostics);

    expect(await runCli(["project", "validate", "--project", projectPath, "--json"])).toBe(0);
    const cliValidation = (JSON.parse(stdout.join("")) as { data: unknown }).data;
    stdout.length = 0;
    const validation = await client.callTool({ name: "validate_project", arguments: {} });
    expect(validation.isError, JSON.stringify(validation)).not.toBe(true);
    expect(structured(validation)).toEqual(cliValidation);
  });

  it("rejects unknown export formats at the strict MCP schema boundary", async () => {
    const { client } = await connectedReadOnlyServer();
    const result = await client.callTool({
      name: "export_project_package",
      arguments: { format: "shapefile" },
    });
    expect(result.isError).toBe(true);
  });
});
