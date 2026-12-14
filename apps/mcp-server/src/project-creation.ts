import { basename, dirname, extname } from "node:path";
import {
  createEmptyProject,
  createProjectLedger,
  PORTABLE_FORMAT_VERSION,
  PROJECT_SCHEMA_VERSION,
  type ProjectLedger,
  type ProjectState,
} from "@ayrical-rf/project-core";
import type { ProjectRepository } from "./repository.js";
import { McpServiceError } from "./service-errors.js";

export interface ProjectCreationRepository extends ProjectRepository {
  readonly path: string;
  create(ledger: ProjectLedger): Promise<void>;
}

export interface ProjectCreationInput {
  destination: string;
  actorId: string;
  actorType?: "human" | "agent" | "system";
  projectId?: string;
  name?: string;
  createdAt?: string;
  description?: string;
  scenarioId?: string;
}

export interface ProjectCreationDependencies {
  repository: ProjectCreationRepository;
  /** CLI dry-run validates and materializes genesis in memory without creating the file. */
  persist?: boolean;
  /** CLI injects its usage-error boundary; MCP uses the transport-free validation default. */
  requireValue?: (value: string | undefined, label: string) => string;
  /** Surface-specific field labels keep shared validation native to CLI or MCP terminology. */
  validationLabels?: { name: string; id: string };
  /** Connection-scope assertions run before the exclusive file creation becomes durable. */
  validateGenesis?: (state: ProjectState) => void | Promise<void>;
}

export interface ProjectCreationResult {
  state: ProjectState;
  ledger: ProjectLedger;
  data: {
    project: ProjectState["project"];
    revision: 0;
    path: string;
    format_version: number;
    schema_version: number;
  };
}

function requireProjectValue(value: string | undefined, label: string): string {
  if (value === undefined || !value.trim()) {
    throw new McpServiceError("validation_failed", `${label} is required`);
  }
  return value;
}

export interface ProjectGenesisInput {
  projectId: string;
  name: string;
  createdAt: string;
  actorId: string;
  actorType?: "human" | "agent" | "system";
  description?: string;
  scenarioId?: string;
}

/**
 * Revision-zero state and ledger shared by every creation surface: the file-backed CLI/MCP path
 * below and the hosted account MCP `create_project`, so genesis provenance cannot diverge.
 */
export function createProjectGenesis(input: ProjectGenesisInput): {
  state: ProjectState;
  ledger: ProjectLedger;
} {
  const state = createEmptyProject({
    projectId: input.projectId,
    name: input.name,
    createdAt: input.createdAt,
    actorId: input.actorId,
    provenanceMethod: input.actorType === "human" ? "manual" : "agent",
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.scenarioId === undefined ? {} : { scenarioId: input.scenarioId }),
  });
  return { state, ledger: createProjectLedger(state) };
}

/**
 * Shared CLI/MCP genesis path. Creation deliberately has no transaction write envelope: revision
 * zero contains no transactions, and the repository's exclusive new-file promotion supplies retry
 * safety without allowing an existing destination to be replaced.
 */
export async function createProjectFile(
  input: ProjectCreationInput,
  dependencies: ProjectCreationDependencies,
): Promise<ProjectCreationResult> {
  const requireValue = dependencies.requireValue ?? requireProjectValue;
  const labels =
    dependencies.validationLabels ??
    ({
      name: "--name (the project filename has no usable stem)",
      id: "--id (the filename produced no usable slug)",
    } as const);
  const fileName = basename(input.destination);
  const extension = extname(fileName);
  const inferredName = requireValue(
    (extension ? fileName.slice(0, -extension.length) : fileName).trim(),
    labels.name,
  );
  const inferredId = inferredName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 256);
  const { state, ledger } = createProjectGenesis({
    projectId: requireValue(input.projectId ?? inferredId, labels.id),
    name: input.name ?? inferredName,
    createdAt: input.createdAt ?? new Date().toISOString(),
    actorId: requireValue(input.actorId, "--actor-id"),
    ...(input.actorType === undefined ? {} : { actorType: input.actorType }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.scenarioId === undefined ? {} : { scenarioId: input.scenarioId }),
  });
  await dependencies.validateGenesis?.(state);
  if (dependencies.persist ?? true) {
    try {
      await dependencies.repository.create(ledger);
    } catch (error) {
      if (!isErrorCode(error, "ENOENT")) throw error;
      const parent = dirname(input.destination);
      throw new McpServiceError(
        "validation_failed",
        `Parent directory '${parent}' does not exist. Create that directory, then retry create_project.`,
      );
    }
  }
  return {
    state,
    ledger,
    data: {
      project: state.project,
      revision: 0,
      path: dependencies.repository.path,
      format_version: PORTABLE_FORMAT_VERSION,
      schema_version: PROJECT_SCHEMA_VERSION,
    },
  };
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" && error !== null && "code" in error && String(error.code) === code
  );
}
