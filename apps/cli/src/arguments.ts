import { CliError, type CliOptionName, type CliOptions, type ParsedArguments } from "./types.js";

export interface CliOptionSpec {
  readonly flags: readonly string[];
  readonly valueName?: string;
  readonly description: string;
}

/**
 * Canonical spellings and descriptions for options consumed by the parser.
 * Command metadata selects from this registry, so human and JSON help cannot
 * invent a flag that the runtime does not accept.
 */
export const CLI_OPTION_SPECS: Record<CliOptionName, CliOptionSpec> = {
  project: { flags: ["-p", "--project"], valueName: "path", description: "Portable project file." },
  "actor-id": { flags: ["--actor-id"], valueName: "id", description: "Stable audit identity." },
  "project-ref": {
    flags: ["--project-ref"],
    valueName: "id",
    description: "Required project identity.",
  },
  "scenario-ref": {
    flags: ["--scenario-ref"],
    valueName: "id",
    description: "MCP scenario scope.",
  },
  "scenario-mode": {
    flags: ["--scenario-mode"],
    valueName: "branch",
    description: "MCP branch-owned scenario mode.",
  },
  features: {
    flags: ["--features"],
    valueName: "groups",
    description: "Comma-separated MCP feature groups.",
  },
  "actor-type": {
    flags: ["--actor-type"],
    valueName: "human|agent",
    description: "Audit actor type (default: human).",
  },
  scenario: {
    flags: ["--scenario"],
    valueName: "id",
    description: "Restrict the operation to one scenario.",
  },
  input: {
    flags: ["--input", "--input-json"],
    valueName: "path|-|json",
    description: "JSON command input from a file, stdin, or inline value.",
  },
  source: {
    flags: ["--source"],
    valueName: "path",
    description: "Local source file (10 MiB maximum) read into the command payload.",
  },
  output: {
    flags: ["-o", "--output"],
    valueName: "path|-",
    description: "New artifact path or raw standard output.",
  },
  format: { flags: ["--format"], valueName: "format", description: "Input or output format." },
  profile: {
    flags: ["--profile"],
    valueName: "customer|internal",
    description: "Export security profile (default: customer).",
  },
  "validation-mode": {
    flags: ["--validation-mode"],
    valueName: "strict|best-effort",
    description: "Export validation policy (default: strict).",
  },
  "expected-revision": {
    flags: ["--expected-revision"],
    valueName: "n",
    description: "Optimistic write precondition (default: current head).",
  },
  "idempotency-key": {
    flags: ["--idempotency-key"],
    valueName: "key",
    description: "Stable retry key.",
  },
  reason: { flags: ["--reason"], valueName: "text", description: "Audit reason." },
  "generated-at": {
    flags: ["--generated-at"],
    valueName: "timestamp",
    description: "Explicit ISO-8601 generation time.",
  },
  revision: { flags: ["--revision"], valueName: "n", description: "Project revision." },
  from: { flags: ["--from"], valueName: "n", description: "Left project revision." },
  to: { flags: ["--to"], valueName: "n", description: "Right project revision." },
  "max-changes": { flags: ["--max-changes"], valueName: "n", description: "Maximum diff changes." },
  "max-paths-per-change": {
    flags: ["--max-paths-per-change"],
    valueName: "n",
    description: "Maximum paths reported per diff change.",
  },
  "max-serialized-bytes": {
    flags: ["--max-serialized-bytes"],
    valueName: "n",
    description: "Maximum serialized diff bytes.",
  },
  offset: { flags: ["--offset"], valueName: "n", description: "Result offset." },
  limit: { flags: ["--limit"], valueName: "n", description: "Maximum results." },
  id: { flags: ["--id"], valueName: "id", description: "Project ID." },
  name: { flags: ["--name"], valueName: "name", description: "Project or revision name." },
  description: { flags: ["--description"], valueName: "text", description: "Description." },
  "scenario-id": { flags: ["--scenario-id"], valueName: "id", description: "Scenario ID." },
  "splat-terrain": {
    flags: ["--splat-terrain"],
    valueName: "dir",
    description: "Directory of uncompressed SPLAT! SDF elevation tiles.",
  },
  "splat-bin": {
    flags: ["--splat-bin"],
    valueName: "path",
    description: "Local SPLAT! executable (default: splat on PATH).",
  },
  "cache-dir": {
    flags: ["--cache-dir"],
    valueName: "path",
    description: "Managed dataset cache directory.",
  },
  "policy-path": {
    flags: ["--policy-path"],
    valueName: "path",
    description: "Dataset download policy file.",
  },
  server: {
    flags: ["--server"],
    valueName: "url",
    description:
      "Ayrical RF Studio server URL. Default: RF_STUDIO_CLOUD_URL, then the default saved by login --set-default. Cloud commands fail when none is configured.",
  },
  timeout: {
    flags: ["--timeout"],
    valueName: "seconds",
    description: "Per-request cloud deadline in seconds (default: 30).",
  },
  org: {
    flags: ["--org"],
    valueName: "id-or-slug",
    description: "Organization ID or slug for a new cloud project.",
  },
  "set-default": {
    flags: ["--set-default"],
    description: "Save this server as the default for future cloud commands.",
  },
  "read-only": {
    flags: ["--read-only"],
    description: "Reject this mutation before input or project I/O.",
  },
  "dry-run": { flags: ["--dry-run"], description: "Run the mutation without persisting it." },
  yes: { flags: ["-y", "--yes"], description: "Confirm a destructive noninteractive operation." },
  json: { flags: ["--json"], description: "Emit one stable JSON document on stdout." },
  quiet: { flags: ["--quiet"], description: "Suppress human success output." },
  verbose: { flags: ["-v", "--verbose"], description: "Send diagnostics to stderr." },
  help: { flags: ["-h", "--help"], description: "Show help." },
};

const valueOptions: Record<
  string,
  { key: keyof CliOptions; numeric?: boolean; values?: readonly string[] }
> = {
  "--project": { key: "project" },
  "-p": { key: "project" },
  "--actor-id": { key: "actorId" },
  "--project-ref": { key: "projectRef" },
  "--scenario-ref": { key: "scenarioRef" },
  "--scenario-mode": { key: "scenarioMode", values: ["branch"] },
  "--features": { key: "features" },
  "--actor-type": { key: "actorType", values: ["human", "agent"] },
  "--scenario": { key: "scenario" },
  "--input": { key: "input" },
  "--input-json": { key: "inputJson" },
  "--source": { key: "source" },
  "--output": { key: "output" },
  "-o": { key: "output" },
  "--format": { key: "format" },
  "--profile": { key: "profile", values: ["customer", "internal"] },
  "--validation-mode": { key: "validationMode", values: ["strict", "best-effort"] },
  "--expected-revision": { key: "expectedRevision", numeric: true },
  "--idempotency-key": { key: "idempotencyKey" },
  "--reason": { key: "reason" },
  "--generated-at": { key: "generatedAt" },
  "--revision": { key: "revision", numeric: true },
  "--from": { key: "fromRevision", numeric: true },
  "--to": { key: "toRevision", numeric: true },
  "--max-changes": { key: "maxChanges", numeric: true },
  "--max-paths-per-change": { key: "maxPathsPerChange", numeric: true },
  "--max-serialized-bytes": { key: "maxSerializedBytes", numeric: true },
  "--offset": { key: "offset", numeric: true },
  "--limit": { key: "limit", numeric: true },
  "--id": { key: "projectId" },
  "--name": { key: "name" },
  "--description": { key: "description" },
  "--scenario-id": { key: "scenarioId" },
  "--splat-terrain": { key: "splatTerrain" },
  "--splat-bin": { key: "splatBin" },
  "--cache-dir": { key: "cacheDirectory" },
  "--policy-path": { key: "policyPath" },
  "--server": { key: "server" },
  "--timeout": { key: "timeoutSeconds", numeric: true },
  "--org": { key: "organization" },
};

const booleanOptions: Record<string, keyof CliOptions> = {
  "--json": "json",
  "--quiet": "quiet",
  "--verbose": "verbose",
  "-v": "verbose",
  "--read-only": "readOnly",
  "--dry-run": "dryRun",
  "--yes": "yes",
  "-y": "yes",
  "--set-default": "setDefault",
  "--help": "help",
  "-h": "help",
};

function assignOption(options: CliOptions, key: keyof CliOptions, value: string | number): void {
  (options as unknown as Record<string, unknown>)[key] = value;
}

function numericOption(name: string, raw: string): number {
  if (!/^\d+$/u.test(raw)) {
    throw new CliError("usage_error", `${name} must be a non-negative integer`, 2);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new CliError("usage_error", `${name} is outside the supported integer range`, 2);
  }
  return value;
}

function initialOptions(): CliOptions {
  return {
    actorType: "human",
    json: false,
    quiet: false,
    verbose: false,
    readOnly: false,
    dryRun: false,
    yes: false,
    setDefault: false,
    help: false,
  };
}

export function parseArguments(argv: readonly string[]): ParsedArguments {
  const options = initialOptions();
  const positionals: string[] = [];
  let optionsEnded = false;

  for (let index = 0; index < argv.length; index += 1) {
    const original = argv[index];
    if (original === undefined) continue;
    if (optionsEnded) {
      positionals.push(original);
      continue;
    }
    if (original === "--") {
      optionsEnded = true;
      continue;
    }
    if (original === "--version") {
      positionals.push("version");
      continue;
    }
    const equalsIndex = original.startsWith("--") ? original.indexOf("=") : -1;
    const name = equalsIndex > 0 ? original.slice(0, equalsIndex) : original;
    const inlineValue = equalsIndex > 0 ? original.slice(equalsIndex + 1) : undefined;
    const booleanKey = booleanOptions[name];
    if (booleanKey !== undefined) {
      if (inlineValue !== undefined) {
        throw new CliError("usage_error", `${name} does not accept a value`, 2);
      }
      (options as unknown as Record<string, unknown>)[booleanKey] = true;
      continue;
    }
    const valueOption = valueOptions[name];
    if (valueOption !== undefined) {
      const value = inlineValue ?? argv[index + 1];
      if (value === undefined || value === "") {
        throw new CliError("usage_error", `${name} requires a value`, 2);
      }
      if (inlineValue === undefined) index += 1;
      if (valueOption.values && !valueOption.values.includes(value)) {
        throw new CliError(
          "usage_error",
          `${name} must be one of: ${valueOption.values.join(", ")}`,
          2,
        );
      }
      assignOption(
        options,
        valueOption.key,
        valueOption.numeric ? numericOption(name, value) : value,
      );
      continue;
    }
    if (original.startsWith("-")) {
      throw new CliError("usage_error", `Unknown option '${original}'`, 2);
    }
    positionals.push(original);
  }

  if (options.input !== undefined && options.inputJson !== undefined) {
    throw new CliError("usage_error", "--input and --input-json are mutually exclusive", 2);
  }
  if (options.quiet && options.verbose) {
    throw new CliError("usage_error", "--quiet and --verbose are mutually exclusive", 2);
  }
  if (options.dryRun && options.readOnly) {
    throw new CliError("usage_error", "--dry-run and --read-only are mutually exclusive", 2);
  }
  if (options.timeoutSeconds === 0) {
    throw new CliError("usage_error", "--timeout must be a positive integer", 2);
  }
  return { options, positionals };
}
