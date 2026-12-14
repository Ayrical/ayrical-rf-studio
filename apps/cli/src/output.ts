import { COMMANDS, commandName } from "./commands.js";
import type { HelpContract } from "./contracts.js";
import {
  type CliOptions,
  type ErrorEnvelope,
  JSON_SCHEMA_VERSION,
  type SuccessEnvelope,
} from "./types.js";

export const EXIT = {
  success: 0,
  usage: 2,
  validation: 3,
  notFound: 4,
  conflict: 5,
  authorization: 6,
  confirmation: 7,
  io: 8,
  network: 9,
  internal: 10,
} as const;

function childCommands(parent: string): string {
  const prefix = parent.split(" ");
  return COMMANDS.filter(
    (definition) =>
      definition.path.length === prefix.length + 1 &&
      prefix.every((part, index) => definition.path[index] === part),
  )
    .map((definition) => `  ${(definition.path.at(-1) ?? "").padEnd(12)} ${definition.description}`)
    .join("\n");
}

function commandOptions(contract: HelpContract): string {
  const labels = contract.options.map((option) => {
    const flags = option.flags.join(", ");
    return `${flags}${option.value_name === null ? "" : ` <${option.value_name}>`}`;
  });
  const width = Math.max(...labels.map((label) => label.length));
  return contract.options
    .map((option, index) => {
      const requirement =
        option.requirement === "required-or-inferred" ? "required or inferred" : option.requirement;
      return `  ${(labels[index] ?? "").padEnd(width)}  [${requirement}] ${option.description}`;
    })
    .join("\n");
}

export function usage(command?: string, contract?: HelpContract | null): string {
  if (command === "mcp") {
    return `Usage: rf-studio mcp --project <absolute-project-path> --actor-id <stable-agent-id> [options]

Start the local stdio MCP server for one project file. Standard output is reserved exclusively for
the MCP JSON-RPC transport. The server stays open until the client disconnects or you press Ctrl-C.

Options:
  -p, --project <path>     [required] Absolute portable project file
      --actor-id <id>      [required] Stable audit identity
      --project-ref <id>   [optional] Require the file to contain this project ID
      --scenario-ref <id>  [optional] Restrict scenario-aware tools, reports, and history
      --scenario-mode branch [optional] Read all scenarios; write only to branches created by actor
      --read-only          [optional] Omit writes and reject them in MCP handlers
      --features <groups>  [optional] Comma-separated MCP feature groups
  -h, --help               [optional] Show help
      --json               [optional] Emit machine-readable help or usage errors before startup`;
  }
  const positional =
    command === "project create" || command === "serve"
      ? (contract?.positional_fields.map((field) => ` <${field}>`).join("") ?? "")
      : "";
  const heading = command
    ? `Usage: rf-studio ${command}${positional || (command === "open" ? " <file>" : "")} [options]`
    : "Usage: rf-studio <command> [options]";
  const commands = COMMANDS.map(
    (definition) => `  ${commandName(definition).padEnd(29)} ${definition.description}`,
  ).join("\n");
  const children = command ? childCommands(command) : "";
  const commandList = command
    ? children
      ? `Subcommands:\n${children}`
      : ""
    : `Commands:\n${commands}`;
  const startHere = command
    ? ""
    : "Start here: rf-studio project create <path> → rf-studio import inspect → import preview → import apply → project validate → rf-studio cloud push <path>";
  const options = contract
    ? `Command options:\n${commandOptions(contract)}`
    : `Global options:
  -p, --project <path>          Explicit portable project file
      --actor-id <id>           Stable audit identity (required for writes)
      --actor-type human|agent  Audit actor type (default: human)
      --scenario <id>           Restrict reads and writes to one scenario
      --input <path|->          JSON command input file or standard input
      --input-json <json>       Inline JSON command input
  -o, --output <path|->         New artifact path or raw standard output
      --expected-revision <n>   Optimistic write precondition (defaults to current head)
      --idempotency-key <key>   Stable retry key (required for agent writes)
      --reason <text>           Audit reason (required for writes)
      --read-only               Reject every mutation
      --dry-run                 Run a mutation against an in-memory copy
  -y, --yes                     Confirm destructive noninteractive operations
      --json                    Emit one stable JSON document on stdout
      --quiet                   Suppress human success output
  -v, --verbose                 Send diagnostics to stderr
  -h, --help                    Show help
      --version                 Print version`;
  const inputGuidance =
    contract?.input_fields.length === 0
      ? ""
      : "Use --input-json for small requests or --input - for safe JSON pipelines. Diagnostics never share stdout with --json or raw artifact output.";
  return `${heading}${startHere ? `\n\n${startHere}` : ""}

Ayrical RF Studio's local, scriptable interface. Project-bound commands use one explicit portable
project file and never maintain hidden session state.

${commandList ? `${commandList}\n\n` : ""}${options}${inputGuidance ? `\n\n${inputGuidance}` : ""}`;
}

export function successEnvelope(command: string, data: unknown): SuccessEnvelope {
  return { schema_version: JSON_SCHEMA_VERSION, ok: true, command, data };
}

export function errorEnvelope(
  command: string,
  code: string,
  message: string,
  retryable: boolean,
  details?: unknown,
): ErrorEnvelope {
  // Agents recover from contract mistakes fastest when the error names the
  // discovery mechanism instead of leaving them to guess flag spellings.
  const help =
    (code === "usage_error" || code === "validation_failed") && command !== "help"
      ? `Run 'rf-studio ${command} --help --json' for the exact input contract, or see docs/agent-guide.md for task recipes.`
      : undefined;
  return {
    schema_version: JSON_SCHEMA_VERSION,
    ok: false,
    command,
    error: {
      code,
      message,
      retryable,
      ...(details === undefined ? {} : { details }),
      ...(help === undefined ? {} : { help }),
    },
  };
}

export function writeSuccess(command: string, data: unknown, options: CliOptions): void {
  if (options.json) {
    process.stdout.write(`${JSON.stringify(successEnvelope(command, data))}\n`);
    return;
  }
  if (!options.quiet) process.stdout.write(`${humanSuccess(command, data)}\n`);
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function yesNo(value: unknown): string {
  return value === true ? "yes" : "no";
}

function diagnosticCounts(data: JsonObject): { errors: number; warnings: number } {
  const diagnostics = Array.isArray(data.diagnostics) ? data.diagnostics : [];
  return diagnostics.reduce(
    (counts, diagnostic) => {
      const severity = object(diagnostic)?.severity;
      if (severity === "error") counts.errors += 1;
      if (severity === "warning") counts.warnings += 1;
      return counts;
    },
    { errors: 0, warnings: 0 },
  );
}

function details(data: unknown): string {
  return `\n\nDetails:\n${JSON.stringify(data, null, 2)}`;
}

function importInspectionSummary(data: JsonObject): string {
  const diagnostics = diagnosticCounts(data);
  return [
    `Import inspection: ${data.accepted === true ? "accepted" : "not accepted"}.`,
    `Records: ${number(data.recordCount)}`,
    `Diagnostics: ${diagnostics.errors} errors, ${diagnostics.warnings} warnings`,
    `OK: ${yesNo(data.accepted === true && diagnostics.errors === 0)}`,
    "Next: Run 'rf-studio import preview' with an explicit mapping.",
  ].join("\n");
}

function importPreviewSummary(data: JsonObject): string {
  const statistics = object(data.statistics) ?? {};
  const diagnostics = diagnosticCounts(data);
  const applicationIssues = Array.isArray(data.application_issues)
    ? data.application_issues.length
    : 0;
  const applicable = data.applicable === true;
  const blockingErrors =
    diagnostics.errors > 0 ? diagnostics.errors : applicable ? 0 : Math.max(applicationIssues, 1);
  return [
    blockingErrors > 0
      ? `Cannot apply: ${blockingErrors} blocking ${blockingErrors === 1 ? "error" : "errors"}.`
      : "Ready to apply.",
    `Records: ${number(statistics.candidateRecords)} candidates, ${number(statistics.acceptedRecords)} accepted, ${number(statistics.rejectedRecords)} rejected, ${number(statistics.duplicateRecords)} duplicates`,
    `Diagnostics: ${diagnostics.errors} errors, ${diagnostics.warnings} warnings`,
    `Accepted: ${yesNo(data.accepted)} | Applicable: ${yesNo(applicable)} | OK: ${yesNo(blockingErrors === 0)}`,
    `Revision: ${number(data.base_revision)}`,
    blockingErrors > 0
      ? "Next: Resolve the blocking errors, then run 'rf-studio import preview' again."
      : "Next: Run 'rf-studio import apply' with the reviewed mapping.",
  ].join("\n");
}

function importApplySummary(data: JsonObject): string {
  const applied = object(data.applied_import) ?? {};
  return [
    "Import applied.",
    `Records: ${number(applied.record_count)}`,
    `Revision: ${number(data.committed_revision)}`,
    "OK: yes",
    "Next: Run 'rf-studio project validate' to verify the project.",
  ].join("\n");
}

function projectValidationSummary(data: JsonObject): string {
  return [
    data.valid === true ? "Project is valid." : "Project is not valid.",
    `Valid: ${yesNo(data.valid)} | OK: ${yesNo(data.valid)}`,
    `Revision: ${number(data.revision)} | Transactions: ${number(data.transactions)}`,
    "Next: Run 'rf-studio project info' to inspect the project.",
  ].join("\n");
}

function projectInfoSummary(data: JsonObject): string {
  const project = object(data.project);
  const counts = object(data.entity_counts) ?? {};
  const entities = Object.values(counts).reduce<number>((total, value) => total + number(value), 0);
  return [
    `Project: ${typeof project?.name === "string" ? project.name : "unknown"}`,
    `Records: ${entities} entities`,
    `Revision: ${number(data.revision)}`,
    "OK: yes",
    "Next: Run 'rf-studio project validate' after making changes.",
  ].join("\n");
}

function humanSuccess(command: string, data: unknown): string {
  const value = object(data);
  if (value === undefined) return JSON.stringify(data, null, 2);
  if (command === "serve" && value.url)
    return `Editing ${value.project} locally. Keep this link private. Press Ctrl-C to stop.\n${value.url}`;
  const summary =
    command === "import inspect"
      ? importInspectionSummary(value)
      : command === "import preview"
        ? importPreviewSummary(value)
        : command === "import apply"
          ? importApplySummary(value)
          : command === "project validate"
            ? projectValidationSummary(value)
            : command === "project info"
              ? projectInfoSummary(value)
              : undefined;
  return summary === undefined ? JSON.stringify(data, null, 2) : summary + details(data);
}

export function writeError(
  command: string,
  code: string,
  message: string,
  retryable: boolean,
  details: unknown,
  json: boolean,
): void {
  const envelope = errorEnvelope(command, code, message, retryable, details);
  if (json) process.stdout.write(`${JSON.stringify(envelope)}\n`);
  else process.stderr.write(`rf-studio: ${message}\n`);
}

export function verbose(options: CliOptions, message: string): void {
  if (options.verbose) process.stderr.write(`rf-studio: ${message}\n`);
}

export function completion(shell: string): string {
  const commands = COMMANDS.map(commandName);
  const roots = [...new Set(commands.map((command) => command.split(" ")[0]))].join(" ");
  switch (shell) {
    case "bash":
      return `_rf_studio_complete() { COMPREPLY=( $(compgen -W '${roots}' -- "$${"{"}COMP_WORDS[COMP_CWORD]}") ); }\ncomplete -F _rf_studio_complete rf-studio\n`;
    case "zsh":
      return `#compdef rf-studio\n_arguments '1:command:(${roots})' '*::arg:->args'\n`;
    case "fish":
      return roots
        .split(" ")
        .map((root) => `complete -c rf-studio -f -n '__fish_use_subcommand' -a '${root}'`)
        .join("\n")
        .concat("\n");
    case "powershell":
      return `Register-ArgumentCompleter -Native -CommandName rf-studio -ScriptBlock { param($wordToComplete) '${roots.replaceAll(" ", "','")}' | Where-Object { $_ -like "$wordToComplete*" } }\n`;
    default:
      throw new Error("Completion shell must be bash, zsh, fish, or powershell");
  }
}
