import type { PlannerMcpService } from "@ayrical-rf/mcp-server/application";

export const JSON_SCHEMA_VERSION = 1 as const;

export type ActorType = "human" | "agent";

export type CliOptionName =
  | "project"
  | "actor-id"
  | "project-ref"
  | "scenario-ref"
  | "scenario-mode"
  | "features"
  | "actor-type"
  | "scenario"
  | "input"
  | "source"
  | "output"
  | "format"
  | "profile"
  | "validation-mode"
  | "expected-revision"
  | "idempotency-key"
  | "reason"
  | "generated-at"
  | "revision"
  | "from"
  | "to"
  | "max-changes"
  | "max-paths-per-change"
  | "max-serialized-bytes"
  | "offset"
  | "limit"
  | "id"
  | "name"
  | "description"
  | "scenario-id"
  | "splat-terrain"
  | "splat-bin"
  | "cache-dir"
  | "policy-path"
  | "server"
  | "timeout"
  | "org"
  | "set-default"
  | "read-only"
  | "dry-run"
  | "yes"
  | "json"
  | "quiet"
  | "verbose"
  | "help";

export interface CliOptions {
  project?: string;
  actorId?: string;
  projectRef?: string;
  scenarioRef?: string;
  scenarioMode?: "branch";
  features?: string;
  actorType: ActorType;
  scenario?: string;
  input?: string;
  inputJson?: string;
  source?: string;
  output?: string;
  format?: string;
  profile?: string;
  validationMode?: string;
  expectedRevision?: number;
  idempotencyKey?: string;
  reason?: string;
  generatedAt?: string;
  revision?: number;
  fromRevision?: number;
  toRevision?: number;
  maxChanges?: number;
  maxPathsPerChange?: number;
  maxSerializedBytes?: number;
  offset?: number;
  limit?: number;
  projectId?: string;
  name?: string;
  description?: string;
  scenarioId?: string;
  splatTerrain?: string;
  splatBin?: string;
  cacheDirectory?: string;
  policyPath?: string;
  server?: string;
  timeoutSeconds?: number;
  organization?: string;
  setDefault: boolean;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  readOnly: boolean;
  dryRun: boolean;
  yes: boolean;
  help: boolean;
}

export interface ParsedArguments {
  options: CliOptions;
  positionals: string[];
}

export type ServiceMethod = Exclude<
  {
    [K in keyof PlannerMcpService]: PlannerMcpService[K] extends (...args: never[]) => unknown
      ? K
      : never;
  }[keyof PlannerMcpService],
  undefined
>;

export interface ServiceCommand {
  kind: "service";
  path: readonly string[];
  method: ServiceMethod;
  description: string;
  mutation?: boolean;
  destructive?: boolean;
  idField?: string;
  generatedAt?: boolean;
  projectRequired?: boolean;
  cliOptions?: readonly CliOptionName[];
}

/**
 * `mutation` means the command creates or modifies durable planner-managed
 * state: the project ledger or the shared dataset cache. Emitting a
 * caller-named, create-only artifact (`export …`, `terrain acquire --output`)
 * is not a mutation. The declaration is authoritative: it drives both the
 * published contract and the `--read-only` gate.
 */
export interface BuiltinCommand {
  kind: "builtin";
  path: readonly string[];
  handler:
    | "version"
    | "diagnostics"
    | "guide"
    | "completion"
    | "mcp"
    | "serve"
    | "splat"
    | "open"
    | "project-create"
    | "project-validate"
    | "project-info"
    | "export"
    | "dataset-list"
    | "dataset-discover"
    | "dataset-download"
    | "dataset-status"
    | "dataset-discard"
    | "dataset-inventory"
    | "terrain-acquire"
    | "terrain-extract"
    | "history-state"
    | "history-status"
    | "history-diff"
    | "history-revision-diff"
    | "login"
    | "logout"
    | "whoami"
    | "cloud-projects"
    | "cloud-push"
    | "cloud-pull"
    | "cloud-bind";
  description: string;
  mutation?: boolean;
  destructive?: boolean;
  idField?: string;
  positionalFields?: readonly string[];
  cliOptions?: readonly CliOptionName[];
}

export type CommandDefinition = ServiceCommand | BuiltinCommand;

export interface SuccessEnvelope {
  schema_version: typeof JSON_SCHEMA_VERSION;
  ok: true;
  command: string;
  data: unknown;
}

export interface ErrorEnvelope {
  schema_version: typeof JSON_SCHEMA_VERSION;
  ok: false;
  command: string;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    details?: unknown;
    help?: string;
  };
}

export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exitCode: number,
    readonly details?: unknown,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "CliError";
  }
}
