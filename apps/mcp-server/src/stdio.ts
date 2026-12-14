import { stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { currentState } from "@ayrical-rf/project-core";
import { BoundedStdioServerTransport } from "./bounded-stdio-transport.js";
import type { DatasetToolOperations } from "./dataset-tools.js";
import type { DiagnosticsToolOperations } from "./diagnostics-tools.js";
import {
  assertProjectScope,
  type ConnectionScope,
  FEATURE_GROUPS,
  type FeatureGroup,
} from "./policy.js";
import { FileProjectRepository } from "./repository.js";
import { createPlannerMcpServer } from "./server.js";
import { McpServiceError } from "./service-errors.js";

export interface StdioServerOptions {
  project: string;
  actorId: string;
  projectRef?: string;
  scenarioRef?: string;
  scenarioMode?: "branch";
  readOnly: boolean;
  features: Set<FeatureGroup>;
}

export class StdioServerHelpRequested extends Error {
  constructor() {
    super("stdio server help requested");
    this.name = "StdioServerHelpRequested";
  }
}

export function stdioServerUsage(): string {
  return `Usage: rf-studio mcp --project <portable-project.json> --actor-id <stable-agent-id> [options]

Options:
  --project-ref <id>      Require the file to contain this project ID
  --scenario-ref <id>     Restrict scenario-aware tools, reports, and history to one scenario
  --scenario-mode branch  Read everything; write only to scenarios created by --actor-id
  --read-only             Omit writes and reject them in handlers
  --features <groups>     Comma-separated: ${FEATURE_GROUPS.join(",")}
  --help                  Show this help

The server reads and atomically writes only the explicit --project file. Tool inputs never
accept filesystem paths, URLs, SQL, or shell commands.`;
}

export function parseStdioServerArguments(argv: readonly string[]): StdioServerOptions {
  let project: string | undefined;
  let actorId: string | undefined;
  let projectRef: string | undefined;
  let scenarioRef: string | undefined;
  let scenarioMode: "branch" | undefined;
  let readOnly = false;
  let features = new Set<FeatureGroup>(FEATURE_GROUPS);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(`${argument} requires a value`);
      index += 1;
      return next;
    };
    switch (argument) {
      case "--project":
        project = value();
        break;
      case "--actor-id":
        actorId = value();
        break;
      case "--project-ref":
        projectRef = value();
        break;
      case "--scenario-ref":
        scenarioRef = value();
        break;
      case "--scenario-mode": {
        const mode = value();
        if (mode !== "branch") throw new Error("--scenario-mode must be 'branch'");
        scenarioMode = mode;
        break;
      }
      case "--read-only":
        readOnly = true;
        break;
      case "--features": {
        const requested = value().split(",");
        const invalid = requested.filter(
          (feature): feature is string => !FEATURE_GROUPS.includes(feature as FeatureGroup),
        );
        if (invalid.length > 0) throw new Error(`Unknown feature groups: ${invalid.join(", ")}`);
        features = new Set(requested as FeatureGroup[]);
        break;
      }
      case "--help":
        throw new StdioServerHelpRequested();
      default:
        throw new Error(`Unknown argument '${String(argument)}'`);
    }
  }
  if (!project) throw new Error("--project is required");
  if (!actorId) throw new Error("--actor-id is required for audit attribution");
  if (scenarioMode !== undefined && scenarioRef !== undefined) {
    throw new Error("--scenario-mode branch and --scenario-ref are mutually exclusive");
  }
  return {
    project,
    actorId,
    readOnly,
    features,
    ...(projectRef === undefined ? {} : { projectRef }),
    ...(scenarioRef === undefined ? {} : { scenarioRef }),
    ...(scenarioMode === undefined ? {} : { scenarioMode }),
  };
}

export interface StdioServerOutcome {
  /** 0 when the transport closed cleanly; 1 after a protocol error or an unclean close. */
  exitCode: 0 | 1;
}

export interface StdioServerDependencies {
  datasetOperations?: DatasetToolOperations;
  diagnosticsOperations?: DiagnosticsToolOperations;
}

function isMissingProject(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String(error.code) === "ENOENT"
  );
}

/**
 * Serves one project over stdio until the transport closes. The outcome is returned rather than
 * only written to `process.exitCode`, so the hosting CLI can report it without sharing that
 * mutable global; the isolated conformance harness mirrors it into the process exit code.
 */
export async function startStdioServer(
  options: StdioServerOptions,
  dependencies: StdioServerDependencies = {},
): Promise<StdioServerOutcome> {
  if (!isAbsolute(options.project)) {
    throw new McpServiceError(
      "validation_failed",
      "--project must be an absolute path so consumer working-directory changes cannot retarget it",
    );
  }
  const repository = new FileProjectRepository(options.project);
  const scope: ConnectionScope = {
    actorId: options.actorId,
    readOnly: options.readOnly,
    features: options.features,
    ...(options.scenarioMode === undefined ? {} : { scenarioMode: options.scenarioMode }),
    ...(options.projectRef === undefined ? {} : { projectRef: options.projectRef }),
    ...(options.scenarioRef === undefined ? {} : { scenarioRef: options.scenarioRef }),
  };
  let projectBound = true;
  try {
    const initialState = currentState(await repository.load());
    assertProjectScope(scope, initialState.project.id);
    if (
      options.scenarioRef !== undefined &&
      !initialState.scenarios.some(({ id }) => id === options.scenarioRef)
    ) {
      throw new McpServiceError(
        "not_found",
        `Scenario '${options.scenarioRef}' was not found in the configured project`,
      );
    }
  } catch (error) {
    if (!isMissingProject(error)) throw error;
    await assertPendingParent(options.project);
    projectBound = false;
  }
  const server = createPlannerMcpServer({
    repository,
    scope,
    projectBound,
    ...(dependencies.datasetOperations === undefined
      ? {}
      : { datasetOperations: dependencies.datasetOperations }),
    ...(dependencies.diagnosticsOperations === undefined
      ? {}
      : { diagnosticsOperations: dependencies.diagnosticsOperations }),
  });
  const transport = new BoundedStdioServerTransport();
  const transportClosed = new Promise<void>((resolve) => {
    transport.onclose = resolve;
  });
  const outcome: StdioServerOutcome = { exitCode: 0 };
  let closePromise: Promise<void> | undefined;
  const close = () => {
    closePromise ??= server.close();
    return closePromise;
  };
  const handleSignal = () => {
    void close().catch((error: unknown) => {
      process.stderr.write(
        `Failed to close Ayrical RF Studio MCP cleanly: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      outcome.exitCode = 1;
    });
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
  server.server.onerror = (error) => {
    process.stderr.write(`Ayrical RF Studio MCP protocol error: ${error.message}\n`);
    outcome.exitCode = 1;
  };
  try {
    await server.connect(transport);
    process.stderr.write(
      projectBound
        ? `Ayrical RF Studio MCP serving ${repository.description} (${options.readOnly ? "read-only" : "read-write"})\n`
        : `Ayrical RF Studio MCP pending project creation at ${repository.description} (${options.readOnly ? "read-only" : "read-write"})\n`,
    );
    await transportClosed;
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
  }
  return outcome;
}

async function assertPendingParent(projectPath: string): Promise<void> {
  const parent = dirname(projectPath);
  try {
    const metadata = await stat(parent);
    if (metadata.isDirectory()) return;
  } catch (error) {
    if (!isMissingProject(error)) throw error;
  }
  throw new McpServiceError(
    "validation_failed",
    `Parent directory '${parent}' does not exist. Create that directory or configure --project with a path whose parent exists.`,
  );
}
