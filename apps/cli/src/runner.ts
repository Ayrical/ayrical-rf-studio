import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import type { ProjectExportOptions } from "@ayrical-rf/export-core";
import type { ImportFormat } from "@ayrical-rf/import-core";
import { MAP_DATASETS } from "@ayrical-rf/map-core";
import {
  AGENT_GUIDE_MARKDOWN,
  assertProjectScope,
  type ConnectionScope,
  type DatasetToolOperations,
  type DiagnosticsToolOperations,
  scopedScenario,
} from "@ayrical-rf/mcp-server";
import {
  createProjectFile,
  exportProjectArtifact,
  FEATURE_GROUPS,
  FileProjectRepository,
  getItmEngineCapability,
  InMemoryProjectRepository,
  mapServiceError,
  PlannerMcpService,
  parsePlannerServiceInput,
  parsePlannerServicePayload,
  parsePlannerServiceWriteIntent,
  projectValidationResult,
  transactionNamespace,
} from "@ayrical-rf/mcp-server/application";
import {
  parseStdioServerArguments,
  type StdioServerOptions,
  startStdioServer,
} from "@ayrical-rf/mcp-server/stdio";
import {
  currentSnapshot,
  currentState,
  exportProjectJson,
  importProjectJson,
  PORTABLE_FORMAT_VERSION,
  PROJECT_SCHEMA_VERSION,
  stateAtRevision,
} from "@ayrical-rf/project-core";
import {
  acquireTerrainProfile,
  createTerrainProfilePackage,
  createUsgsEpqsProvider,
  discoverUsgsTnmElevationProducts,
  planTerrainPath,
  serializeTerrainProfilePackage,
  USGS_EPQS_ENDPOINT,
} from "@ayrical-rf/terrain-core";
import { parseArguments } from "./arguments.js";
import { readClimateSource } from "./climate-source.js";
import {
  bindCloudProject,
  clearAllCloudCredentials,
  cloudCredentialStatus,
  cloudRequestTimeoutMs,
  cloudServer,
  cloudWhoAmI,
  configuredCloudServer,
  deviceLogin,
  FileHostedAuthTokenCapability,
  listCloudProjects,
  pullCloudProject,
  pushCloudProject,
  storeDefaultCloudServer,
} from "./cloud.js";
import { commandName, resolveCommand } from "./commands.js";
import {
  builtinAcceptsJsonInput,
  cliServiceInputFields,
  commandContract,
  datasetDiscoverInputSchema,
  type HelpContract,
  parseBuiltinInput,
  terrainAcquireInputSchema,
} from "./contracts.js";
import {
  type DatasetHelperInvoker,
  datasetHelperAvailable,
  datasetHelperPath,
  runDatasetDiscard,
  runDatasetInventory,
  runDatasetOperation,
} from "./dataset-native.js";
import {
  confirmDestructive,
  readBoundedBinary,
  readBoundedText,
  readJsonObject,
  writeNewArtifact,
} from "./io.js";
import { completion, EXIT, usage, verbose, writeError, writeSuccess } from "./output.js";
import { runSplat, SplatEngineError } from "./splat.js";
import { terrainExtract } from "./terrain-extract.js";
import {
  CliError,
  type CliOptions,
  type CommandDefinition,
  type ServiceCommand,
  type ServiceMethod,
} from "./types.js";
import { startWorkspace } from "./workspace.js";

export const CLI_VERSION = "0.1.5";

interface ExecutionResult {
  data?: unknown;
  outputWritten?: boolean;
  /** Non-success status for handlers that already wrote their own output (e.g. a served MCP transport). */
  exitCode?: number;
}

function assertKnownServiceFields(method: ServiceMethod, payload: Record<string, unknown>): void {
  const fields = cliServiceInputFields(method);
  const allowed = new Set(fields);
  const unknown = Object.keys(payload).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new CliError(
      "validation_failed",
      `Unsupported input field${unknown.length === 1 ? "" : "s"} for ${method}: ${unknown.join(", ")}`,
      EXIT.validation,
    );
  }
}

function required(value: string | undefined, option: string): string {
  if (value === undefined || !value.trim()) {
    throw new CliError("usage_error", `${option} is required`, EXIT.usage);
  }
  return value;
}

function projectPath(options: CliOptions): string {
  return required(options.project, "--project");
}

function rejectTrailing(trailing: readonly string[]): void {
  if (trailing.length > 0) {
    throw new CliError(
      "usage_error",
      `Unexpected positional argument${trailing.length === 1 ? "" : "s"}: ${trailing.join(" ")}`,
      EXIT.usage,
    );
  }
}

/** Import methods whose `source` envelope may be filled from a local file. */
const IMPORT_SOURCE_METHODS = new Set(["inspectImport", "previewImport", "applyImport"]);

/** Import formats that are byte containers rather than text documents. */
const BINARY_IMPORT_FORMATS = new Set(["kmz", "lpp"]);
const SUPPORTED_IMPORT_FORMATS = [
  "csv",
  "geojson",
  "kml",
  "kmz",
  "lpp",
] as const satisfies readonly ImportFormat[];

function assertSupportedImportFormat(format: string): void {
  if ((SUPPORTED_IMPORT_FORMATS as readonly string[]).includes(format)) return;
  throw new CliError(
    "validation_failed",
    `Unsupported import format '${format}'. Supported formats: ${SUPPORTED_IMPORT_FORMATS.join(", ")}.`,
    EXIT.validation,
  );
}

/**
 * Builds the service `source` envelope from a path so operators never have to
 * hand-assemble base64 JSON. Binary containers keep their exact bytes; text
 * formats keep the existing utf8 envelope.
 */
async function readImportSource(
  format: string,
  path: string,
): Promise<{ encoding: "utf8" | "base64"; content: string; file_name?: string }> {
  const fileName = path === "-" ? {} : { file_name: basename(path) };
  if (BINARY_IMPORT_FORMATS.has(format)) {
    const bytes = await readBoundedBinary(path);
    return { encoding: "base64", content: bytes.toString("base64"), ...fileName };
  }
  return { encoding: "utf8", content: await readBoundedText(path), ...fileName };
}

function rejectJsonInput(options: CliOptions, command: string): void {
  if (options.input !== undefined || options.inputJson !== undefined) {
    throw new CliError("usage_error", `${command} does not accept JSON input`, EXIT.usage);
  }
}

function serviceOptions(
  options: CliOptions,
  repository: FileProjectRepository | InMemoryProjectRepository,
) {
  return {
    repository,
    scope: {
      actorId: options.actorId ?? "rfstudio-cli-read",
      readOnly: options.readOnly,
      features: new Set(FEATURE_GROUPS),
      ...(options.scenario === undefined ? {} : { scenarioRef: options.scenario }),
    },
    actorType: options.actorType,
    provenanceMethod: options.actorType === "human" ? ("manual" as const) : ("agent" as const),
    provenanceSource: `Ayrical RF Studio CLI ${options.actorType} workflow`,
  };
}

async function projectService(
  options: CliOptions,
  mutation = false,
  projectRequired = true,
): Promise<{
  service: PlannerMcpService;
  repository: FileProjectRepository | InMemoryProjectRepository;
  sourceRepository: FileProjectRepository;
}> {
  const sourceRepository = new FileProjectRepository(
    projectRequired ? projectPath(options) : (options.project ?? "<projectless-service>"),
  );
  const repository =
    options.dryRun && mutation
      ? new InMemoryProjectRepository(await sourceRepository.load())
      : sourceRepository;
  return {
    service: new PlannerMcpService(serviceOptions(options, repository)),
    repository,
    sourceRepository,
  };
}

function attachPositionalId(
  payload: Record<string, unknown>,
  definition: CommandDefinition,
  trailing: readonly string[],
): void {
  if (!definition.idField) {
    if (trailing.length > 0) {
      throw new CliError(
        "usage_error",
        `Unexpected positional argument${trailing.length === 1 ? "" : "s"}: ${trailing.join(" ")}`,
        EXIT.usage,
      );
    }
    return;
  }
  if (trailing.length > 1) {
    throw new CliError("usage_error", "Only one positional identifier is accepted", EXIT.usage);
  }
  if (trailing[0] !== undefined) {
    if (payload[definition.idField] !== undefined) {
      throw new CliError(
        "usage_error",
        `Identifier was supplied both positionally and as '${definition.idField}'`,
        EXIT.usage,
      );
    }
    payload[definition.idField] = trailing[0];
  }
  if (payload[definition.idField] === undefined) {
    throw new CliError(
      "usage_error",
      `A positional identifier or '${definition.idField}' input field is required`,
      EXIT.usage,
    );
  }
}

async function servicePayload(
  definition: ServiceCommand,
  options: CliOptions,
  trailing: readonly string[],
): Promise<{ raw: Record<string, unknown>; validated: Record<string, unknown> }> {
  const payload = await readJsonObject(options);
  attachPositionalId(payload, definition, trailing);
  if (definition.method === "listTransactions") {
    if (options.offset !== undefined) payload.offset = options.offset;
    if (options.limit !== undefined) payload.limit = options.limit;
  }
  if (definition.method === "listNamedRevisions") {
    if (options.offset !== undefined) payload.offset = options.offset;
    if (options.limit !== undefined) payload.limit = options.limit;
  }
  if (definition.method === "createNamedRevision" && payload.revision === undefined) {
    payload.revision = {
      name: required(options.name, "--name or input.revision.name"),
      ...(options.description === undefined ? {} : { description: options.description }),
      ...(options.scenarioId === undefined ? {} : { scenarioId: options.scenarioId }),
    };
  }
  if (definition.generatedAt) {
    payload.generated_at = required(
      options.generatedAt ??
        (typeof payload.generated_at === "string" ? payload.generated_at : undefined),
      "--generated-at or input.generated_at",
    );
  }
  if (definition.method === "lookupClimateGrid" && options.source !== undefined) {
    payload.source = await readClimateSource(payload, options.source);
  }
  if (IMPORT_SOURCE_METHODS.has(definition.method) && options.source !== undefined) {
    if (payload.source !== undefined) {
      throw new CliError(
        "usage_error",
        "An import source was supplied both in JSON and --source",
        EXIT.usage,
      );
    }
    const jsonFormat = typeof payload.format === "string" ? payload.format : undefined;
    if (options.format !== undefined && jsonFormat !== undefined && options.format !== jsonFormat) {
      throw new CliError(
        "usage_error",
        `--format '${options.format}' conflicts with input.format '${jsonFormat}'`,
        EXIT.usage,
      );
    }
    const format = required(options.format ?? jsonFormat, "--format or input.format");
    assertSupportedImportFormat(format);
    payload.format = format;
    payload.source = await readImportSource(format, options.source);
  }
  if (
    (definition.method === "importProjectPackage" ||
      definition.method === "analyzeTerrainPackage" ||
      definition.method === "sweepTerrainHeights" ||
      definition.method === "previewAntennaPattern" ||
      definition.method === "importAntennaPattern") &&
    options.source !== undefined
  ) {
    if (payload.content !== undefined) {
      throw new CliError(
        "usage_error",
        "Content was supplied both in JSON and --source",
        EXIT.usage,
      );
    }
    payload.content = await readBoundedText(options.source);
  }
  assertKnownServiceFields(definition.method, payload);
  return {
    raw: payload,
    validated: parsePlannerServicePayload(definition.method, payload),
  };
}

async function writeReportArtifact(
  command: string,
  result: unknown,
  options: CliOptions,
): Promise<ExecutionResult> {
  if (options.output === undefined) return { data: result };
  if (typeof result !== "object" || result === null) return { data: result };
  const record = result as Record<string, unknown>;
  const csv = record.csv as { content?: unknown; media_type?: unknown } | undefined;
  const markdown = record.markdown as { content?: unknown; media_type?: string } | undefined;
  const content =
    typeof markdown?.content === "string"
      ? markdown.content
      : typeof csv?.content === "string"
        ? csv.content
        : `${JSON.stringify(record.report ?? result, null, 2)}\n`;
  if (options.output === "-") {
    if (options.json) {
      throw new CliError(
        "usage_error",
        "--json cannot be combined with raw artifact output to standard output",
        EXIT.usage,
      );
    }
    process.stdout.write(content);
    return { outputWritten: true };
  }
  const outputPath = await writeNewArtifact(options.output, content);
  return {
    data: {
      command,
      output_path: outputPath,
      byte_length: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex"),
      media_type: markdown?.media_type ?? csv?.media_type ?? "application/json",
    },
  };
}

async function invokeService(
  definition: ServiceCommand,
  trailing: readonly string[],
  options: CliOptions,
): Promise<ExecutionResult> {
  let writeIntent: ReturnType<typeof parsePlannerServiceWriteIntent> | undefined;
  let rawReason: string | undefined;
  if (definition.mutation) {
    required(options.actorId, "--actor-id");
    rawReason = required(options.reason, "--reason");
    const rawIdempotencyKey =
      options.actorType === "agent"
        ? required(options.idempotencyKey, "--idempotency-key for agent writes")
        : options.idempotencyKey;
    writeIntent = parsePlannerServiceWriteIntent({
      reason: rawReason,
      ...(rawIdempotencyKey === undefined ? {} : { idempotency_key: rawIdempotencyKey }),
      ...(options.expectedRevision === undefined
        ? {}
        : { expected_revision: options.expectedRevision }),
    });
  }
  const { raw: rawPayload, validated: payload } = await servicePayload(
    definition,
    options,
    trailing,
  );
  if (definition.mutation) {
    if (writeIntent === undefined || rawReason === undefined) {
      throw new CliError("internal_error", "Validated write intent is unavailable", 10);
    }
    payload.reason = writeIntent.reason;
    rawPayload.reason = rawReason;
  }
  const { service, repository } = await projectService(
    options,
    definition.mutation === true,
    definition.projectRequired !== false,
  );
  let legacyPayload: Record<string, unknown> | undefined;
  let preferLegacyPayload = false;
  let allowLegacyFallback = false;
  if (definition.mutation) {
    const ledger = await repository.load();
    const currentRevision = currentSnapshot(ledger).revision;
    const generatedIdempotencyKey = `cli:${randomUUID()}`;
    const idempotencyKey =
      writeIntent?.idempotency_key ??
      (options.actorType === "human" ? generatedIdempotencyKey : undefined);
    if (idempotencyKey === undefined) {
      throw new CliError("internal_error", "Validated write intent has no idempotency key", 10);
    }
    payload.expected_revision = writeIntent?.expected_revision ?? currentRevision;
    payload.idempotency_key = idempotencyKey;
    rawPayload.expected_revision = options.expectedRevision ?? currentRevision;
    rawPayload.idempotency_key = options.idempotencyKey ?? generatedIdempotencyKey;
    legacyPayload = rawPayload;
    const rawIdempotencyKey = String(rawPayload.idempotency_key);
    const legacyNamespace = transactionNamespace(
      currentState(ledger).project.id,
      rawIdempotencyKey,
    );
    const legacyNamespaceExists = ledger.transactions.some((transaction) =>
      transaction.id.startsWith(legacyNamespace),
    );
    preferLegacyPayload = rawIdempotencyKey !== idempotencyKey && legacyNamespaceExists;
    allowLegacyFallback = rawIdempotencyKey === idempotencyKey || legacyNamespaceExists;
    verbose(options, `using expected project revision ${String(payload.expected_revision)}`);
  }
  const validatedPayload = parsePlannerServiceInput(definition.method, payload);
  if (definition.destructive && !options.dryRun) {
    await confirmDestructive(commandName(definition), options.yes);
  }
  const candidate = service[definition.method] as unknown;
  if (typeof candidate !== "function") {
    throw new CliError(
      "internal_error",
      `Service method '${definition.method}' is unavailable`,
      10,
    );
  }
  const invoke = (input: Record<string, unknown>) => Reflect.apply(candidate, service, [input]);
  let result: unknown;
  if (preferLegacyPayload && legacyPayload !== undefined) {
    result = await invoke(legacyPayload);
  } else {
    try {
      result = await invoke(validatedPayload);
    } catch (error) {
      const normalizedDiffersFromLegacy =
        legacyPayload !== undefined &&
        JSON.stringify(legacyPayload) !== JSON.stringify(validatedPayload);
      if (
        !allowLegacyFallback ||
        !normalizedDiffersFromLegacy ||
        mapServiceError(error).code !== "idempotency_conflict"
      ) {
        throw error;
      }
      if (legacyPayload === undefined) throw error;
      result = await invoke(legacyPayload);
    }
  }
  const data =
    options.dryRun && definition.mutation && typeof result === "object" && result !== null
      ? { dry_run: true, persisted: false, ...(result as Record<string, unknown>) }
      : result;
  if (definition.path[0] === "report") {
    return writeReportArtifact(commandName(definition), data, options);
  }
  return { data };
}

async function createProject(
  options: CliOptions,
  trailing: readonly string[],
): Promise<ExecutionResult> {
  if (trailing.length > 1) {
    throw new CliError("usage_error", "project create accepts only one project path", EXIT.usage);
  }
  if (trailing[0] !== undefined && options.project !== undefined) {
    throw new CliError(
      "usage_error",
      "Project path was supplied both positionally and with --project",
      EXIT.usage,
    );
  }
  const destination = required(trailing[0] ?? options.project, "<path> or --project");
  const actorId = required(options.actorId, "--actor-id");
  const repository = new FileProjectRepository(destination);
  if (options.dryRun) {
    const { state } = await createProjectFile(
      {
        destination,
        actorId,
        actorType: options.actorType,
        ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.generatedAt === undefined ? {} : { createdAt: options.generatedAt }),
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.scenarioId === undefined ? {} : { scenarioId: options.scenarioId }),
      },
      { repository, persist: false, requireValue: required },
    );
    return { data: { dry_run: true, persisted: false, project: state.project, revision: 0 } };
  }
  const created = await createProjectFile(
    {
      destination,
      actorId,
      actorType: options.actorType,
      ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.generatedAt === undefined ? {} : { createdAt: options.generatedAt }),
      ...(options.description === undefined ? {} : { description: options.description }),
      ...(options.scenarioId === undefined ? {} : { scenarioId: options.scenarioId }),
    },
    { repository, requireValue: required },
  );
  return { data: created.data };
}

async function loadLedgerFromOptions(options: CliOptions) {
  if (options.input !== undefined || options.inputJson !== undefined) {
    const content =
      options.inputJson === undefined
        ? await readBoundedText(options.input as string)
        : options.inputJson;
    return importProjectJson(content);
  }
  return new FileProjectRepository(projectPath(options)).load();
}

async function validateProject(options: CliOptions): Promise<ExecutionResult> {
  return { data: projectValidationResult(await loadLedgerFromOptions(options)) };
}

export async function diagnosticsData(
  options: CliOptions,
  now: () => number = Date.now,
): Promise<Record<string, unknown>> {
  let project: unknown = null;
  if (options.project !== undefined) project = (await validateProject(options)).data;
  // Diagnostics is local: an unconfigured server is reported as null, never an error.
  const server = (await configuredCloudServer(options.server)) ?? null;
  return {
    ok: true,
    cli_version: CLI_VERSION,
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    cwd: process.cwd(),
    fetch_available: typeof fetch === "function",
    native_itm: getItmEngineCapability(),
    dataset_helper_available: datasetHelperAvailable(),
    dataset_helper_path: datasetHelperPath(),
    cloud: {
      server,
      ...(await cloudCredentialStatus(server ?? undefined, now)),
    },
    project,
  };
}

async function projectInfo(options: CliOptions): Promise<ExecutionResult> {
  const { service } = await projectService(options);
  parsePlannerServiceInput("getProject", {});
  return { data: await service.getProject() };
}

type TerrainAcquirePayload = ReturnType<typeof terrainAcquireInputSchema.parse>;

export async function terrainAcquire(
  options: CliOptions,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
): Promise<ExecutionResult> {
  const acquired = await acquireTerrainProfileContent(
    await readJsonObject(options),
    options,
    fetchImplementation,
  );
  const outputPath = await writeNewArtifact(required(options.output, "--output"), acquired.content);
  const { content: _content, sha256: _sha256, ...metadata } = acquired;
  return { data: { output_path: outputPath, ...metadata } };
}

/** Shared by the CLI verb and the CLI-hosted MCP adapter so package bytes cannot drift. */
export async function acquireTerrainProfileContent(
  rawInput: unknown,
  options: CliOptions,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
  now?: () => string,
  scope?: ConnectionScope,
): Promise<Record<string, unknown> & { content: string; sha256: string }> {
  const payload = parseBuiltinInput(terrainAcquireInputSchema, rawInput);
  const fromChoices =
    Number(payload.from_site_id !== undefined) + Number(payload.from !== undefined);
  const toChoices = Number(payload.to_site_id !== undefined) + Number(payload.to !== undefined);
  if (fromChoices !== 1 || toChoices !== 1)
    throw new CliError(
      "validation_failed",
      "Exactly one of from_site_id/from and one of to_site_id/to is required",
      EXIT.validation,
    );
  let state: ReturnType<typeof currentState> | undefined;
  if (payload.from_site_id !== undefined || payload.to_site_id !== undefined) {
    state = currentState(await new FileProjectRepository(projectPath(options)).load());
    if (scope !== undefined) assertProjectScope(scope, state.project.id);
  }
  const scenarioRef = scope === undefined ? undefined : scopedScenario(scope);
  const resolve = (
    siteId: string | undefined,
    coordinate: TerrainAcquirePayload["from"],
    label: string,
  ) => {
    if (coordinate !== undefined)
      return { latitude: coordinate.latitude, longitude: coordinate.longitude };
    const site = state?.sites.find(
      ({ id, scenarioId }) =>
        id === siteId && (scenarioRef === undefined || scenarioId === scenarioRef),
    );
    if (!site)
      throw new CliError("not_found", `${label} site '${siteId}' was not found`, EXIT.notFound);
    return { latitude: site.location.latitude, longitude: site.location.longitude };
  };
  const start = resolve(payload.from_site_id, payload.from, "From");
  const end = resolve(payload.to_site_id, payload.to, "To");
  const plan = planTerrainPath({
    start,
    end,
    targetSpacingMeters: payload.target_spacing_m ?? 100,
    maxSamples: payload.max_samples ?? 512,
  });
  const id = `terrain-${createHash("sha256")
    .update(JSON.stringify([start, end, plan.spacingMeters]))
    .digest("hex")
    .slice(0, 24)}`;
  const started = Date.now();
  const profile = await acquireTerrainProfile(
    { id, linkId: payload.link_id ?? "adhoc", plan },
    createUsgsEpqsProvider({
      fetch: fetchImplementation,
      ...(now === undefined ? {} : { now }),
    }),
    { retries: 0, ...(now === undefined ? {} : { now }) },
  );
  if (!profile.diagnostics.complete)
    throw new CliError(
      "dependency_conflict",
      `USGS EPQS returned ${profile.diagnostics.missingSampleCount} missing terrain samples; no package was written`,
      EXIT.conflict,
      profile.diagnostics,
    );
  const content = serializeTerrainProfilePackage(createTerrainProfilePackage(profile));
  return {
    content,
    profile_id: id,
    link_id: profile.linkId,
    sample_count: profile.samples.length,
    missing_sample_count: 0,
    endpoint: USGS_EPQS_ENDPOINT,
    duration_ms: Date.now() - started,
    byte_length: Buffer.byteLength(content),
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}

async function exportState(options: CliOptions) {
  const repository = new FileProjectRepository(projectPath(options));
  const ledger = await repository.load();
  if (options.scenario === undefined) return currentState(ledger);
  const service = new PlannerMcpService(serviceOptions(options, repository));
  const input = parsePlannerServiceInput("getScenario", {
    scenario_id: options.scenario,
    include_state: true,
  }) as Parameters<PlannerMcpService["getScenario"]>[0];
  const response = (await service.getScenario(input)) as { state?: unknown };
  if (typeof response.state !== "object" || response.state === null) {
    throw new CliError("internal_error", "Scenario export did not return materialized state", 10);
  }
  return response.state as ReturnType<typeof currentState>;
}

async function emitExport(
  definition: CommandDefinition,
  options: CliOptions,
): Promise<ExecutionResult> {
  if (options.json && options.output === "-") {
    throw new CliError(
      "usage_error",
      "--json cannot be combined with raw artifact output to standard output",
      EXIT.usage,
    );
  }
  const explicit = definition.path.at(-1);
  const format = definition.path[0] === "project" ? (options.format ?? "package") : explicit;
  let content: string | Uint8Array;
  let metadata: Record<string, unknown>;
  if (format === "package" || format === "export") {
    const repository = new FileProjectRepository(projectPath(options));
    if (options.scenario === undefined) {
      const ledger = await repository.load();
      content = exportProjectJson(ledger, true);
      metadata = {
        media_type: "application/vnd.rfstudio.project+json",
        export_scope: "complete-project",
        history_included: true,
      };
    } else {
      const service = new PlannerMcpService(serviceOptions(options, repository));
      const input = parsePlannerServiceInput("exportProjectPackage", {
        scenario_ref: options.scenario,
      }) as Parameters<PlannerMcpService["exportProjectPackage"]>[0];
      const exported = (await service.exportProjectPackage(input)) as Record<string, unknown>;
      if (typeof exported.content !== "string") {
        throw new CliError("internal_error", "Scenario export returned no content", 10);
      }
      content = exported.content;
      const { content: _content, ...rest } = exported;
      metadata = rest;
    }
  } else if (format === "geojson" || format === "kml" || format === "lpp") {
    const state = await exportState(options);
    const exportOptions: ProjectExportOptions = {
      ...(options.profile === undefined
        ? {}
        : { securityProfile: options.profile as "customer" | "internal" }),
      ...(options.validationMode === undefined
        ? {}
        : { validationMode: options.validationMode as "strict" | "best-effort" }),
    };
    const artifact = await exportProjectArtifact(state, format, exportOptions);
    content = artifact.content;
    const { content: _content, ...rest } = artifact;
    metadata = rest;
  } else {
    throw new CliError("usage_error", "Export format must be package, geojson, kml, or lpp", 2);
  }
  const artifactMetadata = {
    ...metadata,
    byte_length: typeof content === "string" ? Buffer.byteLength(content) : content.byteLength,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
  if (options.output === "-" || (options.output === undefined && !options.json)) {
    process.stdout.write(content);
    return { outputWritten: true };
  }
  if (options.output !== undefined) {
    const outputPath = await writeNewArtifact(options.output, content);
    return { data: { ...artifactMetadata, output_path: outputPath } };
  }
  return { data: { ...artifactMetadata, content } };
}

export async function discoverDatasets(
  rawInput: unknown,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
  now?: () => string,
): Promise<Record<string, unknown>> {
  const { maximumResults, ...bounds } = parseBuiltinInput(datasetDiscoverInputSchema, rawInput);
  // Typed against terrain-core so the published schema cannot drift from the
  // discovery call it feeds.
  const input: Parameters<typeof discoverUsgsTnmElevationProducts>[0] = {
    ...bounds,
    ...(maximumResults === undefined ? {} : { maximumResults }),
  };
  try {
    const discovery = await discoverUsgsTnmElevationProducts(input, {
      fetch: fetchImplementation,
      signal: AbortSignal.timeout(30_000),
      ...(now === undefined ? {} : { now }),
    });
    return discovery as unknown as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) ||
      /fetch|network|HTTP|ENOTFOUND|ECONN|timed? ?out/iu.test(message)
    ) {
      throw new CliError("network_error", message, EXIT.network);
    }
    throw error;
  }
}

async function datasetDiscover(options: CliOptions): Promise<ExecutionResult> {
  return { data: await discoverDatasets(await readJsonObject(options)) };
}

async function historyState(options: CliOptions): Promise<ExecutionResult> {
  const revision = options.revision;
  if (revision === undefined) throw new CliError("usage_error", "--revision is required", 2);
  const ledger = await new FileProjectRepository(projectPath(options)).load();
  return { data: { revision, state: stateAtRevision(ledger, revision) } };
}

async function historyStatus(options: CliOptions): Promise<ExecutionResult> {
  const ledger = await new FileProjectRepository(projectPath(options)).load();
  const snapshot = currentSnapshot(ledger);
  return {
    data: {
      project_id: snapshot.state.project.id,
      revision: snapshot.revision,
      checksum: snapshot.checksum,
      transaction_count: ledger.transactions.length,
      named_revision_count: ledger.transactions.filter((transaction) =>
        transaction.events.some((event) => event.type === "revision.named"),
      ).length,
      working_tree: "not-applicable",
      limitation:
        "Ayrical RF Studio history is an append-only project ledger, not a Git working tree.",
    },
  };
}

async function historyDiff(
  definition: CommandDefinition,
  trailing: readonly string[],
  options: CliOptions,
): Promise<ExecutionResult> {
  const payload = await readJsonObject(options);
  const hasLeft = options.fromRevision !== undefined;
  const hasRight = options.toRevision !== undefined;
  const hasJsonLeft = payload.left_revision !== undefined;
  const hasJsonRight = payload.right_revision !== undefined;
  if (hasLeft || hasRight || hasJsonLeft || hasJsonRight) {
    if (!hasLeft || !hasRight) {
      if (hasLeft || hasRight) {
        throw new CliError("usage_error", "--from and --to must be supplied together", EXIT.usage);
      }
    }
    if (!hasJsonLeft || !hasJsonRight) {
      if (hasJsonLeft || hasJsonRight) {
        throw new CliError(
          "usage_error",
          "left_revision and right_revision must be supplied together",
          EXIT.usage,
        );
      }
    }
    if ((hasLeft || hasRight) && (hasJsonLeft || hasJsonRight)) {
      throw new CliError(
        "usage_error",
        "Revision endpoints cannot be supplied in both options and JSON input",
        EXIT.usage,
      );
    }
    rejectTrailing(trailing);
    if (payload.transaction_id !== undefined) {
      throw new CliError(
        "usage_error",
        "transaction_id cannot be combined with revision diff endpoints",
        EXIT.usage,
      );
    }
    if (hasLeft && hasRight) {
      payload.left_revision = options.fromRevision;
      payload.right_revision = options.toRevision;
    }
    attachDiffLimits(payload, options);
    assertKnownServiceFields("compareProjectRevisions", payload);
    const validatedPayload = parsePlannerServiceInput("compareProjectRevisions", payload);
    const { service } = await projectService(options);
    return {
      data: await service.compareProjectRevisions(
        validatedPayload as unknown as Parameters<PlannerMcpService["compareProjectRevisions"]>[0],
      ),
    };
  }
  if (
    options.maxChanges !== undefined ||
    options.maxPathsPerChange !== undefined ||
    options.maxSerializedBytes !== undefined
  ) {
    throw new CliError(
      "usage_error",
      "Diff bounds apply only with --from/--to or history revision diff",
      EXIT.usage,
    );
  }
  attachPositionalId(payload, definition, trailing);
  assertKnownServiceFields("getTransaction", payload);
  const validatedPayload = parsePlannerServiceInput("getTransaction", payload);
  const { service } = await projectService(options);
  const response = (await service.getTransaction(
    validatedPayload as Parameters<PlannerMcpService["getTransaction"]>[0],
  )) as {
    transaction?: { events?: unknown[] } & Record<string, unknown>;
    revision?: number;
  };
  return {
    data: {
      transaction_id: response.transaction?.id,
      events: response.transaction?.events ?? [],
      revision: response.revision,
      semantics: "exact-transaction-events",
      limitation:
        "This is one audited transaction's before/after event set, not an arbitrary Git-style revision diff.",
    },
  };
}

function attachDiffLimits(payload: Record<string, unknown>, options: CliOptions): void {
  for (const [field, value] of [
    ["max_changes", options.maxChanges],
    ["max_paths_per_change", options.maxPathsPerChange],
    ["max_serialized_bytes", options.maxSerializedBytes],
  ] as const) {
    if (value === undefined) continue;
    if (payload[field] !== undefined) {
      throw new CliError(
        "usage_error",
        `${field} was supplied in both an option and JSON input`,
        EXIT.usage,
      );
    }
    payload[field] = value;
  }
}

async function historyNamedRevisionDiff(
  trailing: readonly string[],
  options: CliOptions,
): Promise<ExecutionResult> {
  if (trailing.length !== 0 && trailing.length !== 2) {
    throw new CliError(
      "usage_error",
      "history revision diff requires both LEFT_REVISION_ID and RIGHT_REVISION_ID",
      EXIT.usage,
    );
  }
  const payload = await readJsonObject(options);
  const hasJsonLeft = payload.left_revision_id !== undefined;
  const hasJsonRight = payload.right_revision_id !== undefined;
  if (trailing.length === 2 && (hasJsonLeft || hasJsonRight)) {
    throw new CliError(
      "usage_error",
      "Named revision endpoints cannot be supplied both positionally and in JSON input",
      EXIT.usage,
    );
  }
  if (trailing.length === 2) {
    payload.left_revision_id = trailing[0];
    payload.right_revision_id = trailing[1];
  } else if (!hasJsonLeft || !hasJsonRight) {
    throw new CliError(
      "usage_error",
      "history revision diff requires both named revision IDs",
      EXIT.usage,
    );
  }
  attachDiffLimits(payload, options);
  assertKnownServiceFields("compareNamedRevisions", payload);
  const validatedPayload = parsePlannerServiceInput("compareNamedRevisions", payload);
  const { service } = await projectService(options);
  return {
    data: await service.compareNamedRevisions(
      validatedPayload as unknown as Parameters<PlannerMcpService["compareNamedRevisions"]>[0],
    ),
  };
}

function completionShell(trailing: readonly string[]): string {
  if (trailing.length !== 1) {
    throw new CliError("usage_error", "completion requires bash, zsh, fish, or powershell", 2);
  }
  return trailing[0] as string;
}

async function openDesktopProject(trailing: readonly string[]): Promise<ExecutionResult> {
  if (trailing.length !== 1) {
    throw new CliError("usage_error", "open requires one .rfstudio file path", EXIT.usage);
  }
  const absolutePath = resolve(trailing[0] as string);
  if (extname(absolutePath).toLowerCase() !== ".rfstudio") {
    throw new CliError(
      "validation_failed",
      `Project file must have the final extension .rfstudio: ${absolutePath}`,
      EXIT.validation,
    );
  }
  let metadata: Awaited<ReturnType<typeof stat>>;
  try {
    metadata = await stat(absolutePath);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      String(error.code) === "ENOENT"
    ) {
      throw new CliError(
        "not_found",
        `Project file does not exist: ${absolutePath}`,
        EXIT.notFound,
      );
    }
    throw error;
  }
  if (!metadata.isFile()) {
    throw new CliError(
      "validation_failed",
      `Project path is not a file: ${absolutePath}`,
      EXIT.validation,
    );
  }

  const [command, args] =
    process.platform === "darwin"
      ? ["open", [absolutePath]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", absolutePath]]
        : ["xdg-open", [absolutePath]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  await new Promise<void>((resolvePromise, rejectPromise) => {
    child.once("spawn", () => resolvePromise());
    child.once("error", (error) =>
      rejectPromise(
        new CliError(
          "io_error",
          `Could not start the system opener ${command}: ${error.message}`,
          EXIT.io,
        ),
      ),
    );
  });
  child.unref();
  return { data: { opened: absolutePath } };
}

export function openBrowserDetached(
  url: string,
  spawnImplementation: typeof spawn = spawn,
  platform = process.platform,
): void {
  // The Windows opener goes through cmd.exe, which expands metacharacters
  // (& | ^ % ! < > ") inside arguments even without a shell string — a
  // server-controlled verification URL must never reach it unvetted. The
  // printed URL stays authoritative, so skipping the auto-open is safe.
  if (platform === "win32" && !/^https?:\/\/[A-Za-z0-9.:/?=#\-_~+@,;]*$/u.test(url)) return;
  const [command, args] =
    platform === "darwin"
      ? ["open", [url]]
      : platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawnImplementation(command, args, { detached: true, stdio: "ignore" });
    child.once("error", () => {});
    child.unref();
  } catch {
    // The printed verification URL is authoritative; opening a browser is best-effort only.
  }
}

function mcpServerOptions(options: CliOptions): StdioServerOptions {
  const argv: string[] = [];
  if (options.project !== undefined) argv.push("--project", options.project);
  if (options.actorId !== undefined) argv.push("--actor-id", options.actorId);
  if (options.projectRef !== undefined) argv.push("--project-ref", options.projectRef);
  if (options.scenarioRef !== undefined) argv.push("--scenario-ref", options.scenarioRef);
  if (options.scenarioMode !== undefined) argv.push("--scenario-mode", options.scenarioMode);
  if (options.readOnly) argv.push("--read-only");
  if (options.features !== undefined) argv.push("--features", options.features);
  try {
    return parseStdioServerArguments(argv);
  } catch (error) {
    throw new CliError(
      "usage_error",
      error instanceof Error ? error.message : String(error),
      EXIT.usage,
    );
  }
}

export function listDatasets(helperAvailable = datasetHelperAvailable()): Record<string, unknown> {
  return {
    datasets: MAP_DATASETS,
    count: MAP_DATASETS.length,
    download_status: helperAvailable ? "available" : "native-helper-missing",
    cache_operations: ["download", "status", "discard"],
    // Native cancellation flags an in-process download; nothing durable records "cancel this"
    // for another process to observe.
    limitation:
      "Cancellation is process-local: interrupt the running dataset download to stop it, then resume or discard the retained partial data.",
  };
}

/** The app-owned implementation injected into the app-free MCP contract library. */
export function createDatasetToolOperations(
  options: CliOptions,
  dependencies: {
    fetch?: typeof globalThis.fetch;
    helper?: DatasetHelperInvoker;
    helperAvailable?: boolean;
    now?: () => string;
  } = {},
): DatasetToolOperations {
  const helper = dependencies.helper;
  const nativeOptions = { ...options, dryRun: false };
  return {
    listDatasets: () => listDatasets(dependencies.helperAvailable),
    acquireTerrainProfile: (input, scope) =>
      acquireTerrainProfileContent(
        input,
        nativeOptions,
        dependencies.fetch,
        dependencies.now,
        scope,
      ),
    discoverDatasets: (input) => discoverDatasets(input, dependencies.fetch, dependencies.now),
    downloadDataset: (input) =>
      runDatasetOperation(
        "download",
        input,
        nativeOptions,
        ...(helper === undefined ? [] : [helper]),
      ),
    datasetStatus: (input) =>
      runDatasetOperation(
        "status",
        input,
        nativeOptions,
        ...(helper === undefined ? [] : [helper]),
      ),
    datasetInventory: () =>
      runDatasetInventory(nativeOptions, ...(helper === undefined ? [] : [helper])),
    discardDataset: (input) =>
      runDatasetDiscard(input, nativeOptions, ...(helper === undefined ? [] : [helper])),
  };
}

/** The CLI-process diagnostics implementation injected into the app-free MCP contract library. */
export function createDiagnosticsToolOperations(options: CliOptions): DiagnosticsToolOperations {
  return {
    getDiagnostics: async () => {
      try {
        return await diagnosticsData(options);
      } catch (error) {
        if (
          typeof error !== "object" ||
          error === null ||
          !("code" in error) ||
          String(error.code) !== "ENOENT"
        ) {
          throw error;
        }
        const { project: _pendingProject, ...projectlessOptions } = options;
        return diagnosticsData(projectlessOptions);
      }
    },
  };
}

async function mcp(options: CliOptions, trailing: readonly string[]): Promise<ExecutionResult> {
  rejectTrailing(trailing);
  const stdioOptions = mcpServerOptions(options);
  const outcome = await startStdioServer(stdioOptions, {
    datasetOperations: createDatasetToolOperations(options),
    diagnosticsOperations: createDiagnosticsToolOperations(options),
  });
  return { outputWritten: true, exitCode: outcome.exitCode };
}

async function invokeBuiltin(
  definition: Extract<CommandDefinition, { kind: "builtin" }>,
  trailing: readonly string[],
  options: CliOptions,
  dependencies: RunCliDependencies,
): Promise<ExecutionResult> {
  // One central gate, driven by the published contract: a builtin that declares
  // no input fields cannot silently read a payload.
  if (!builtinAcceptsJsonInput(definition.handler)) {
    rejectJsonInput(options, commandName(definition));
  }
  // Confirmation is likewise driven by the published `destructive` flag rather
  // than by each handler remembering to ask, so a builtin that destroys durable
  // state cannot ship without the same prompt destructive services get. A dry
  // run destroys nothing, so it is not gated.
  if (definition.destructive === true && !options.dryRun) {
    await confirmDestructive(commandName(definition), options.yes);
  }
  switch (definition.handler) {
    case "version":
      rejectTrailing(trailing);
      return {
        data: {
          cli_version: CLI_VERSION,
          portable_format_version: PORTABLE_FORMAT_VERSION,
          project_schema_version: PROJECT_SCHEMA_VERSION,
        },
      };
    case "diagnostics": {
      rejectTrailing(trailing);
      return { data: await diagnosticsData(options, dependencies.now ?? Date.now) };
    }
    case "completion": {
      const shell = completionShell(trailing);
      const content = completion(shell);
      if (options.json) return { data: { shell, content } };
      process.stdout.write(content);
      return { outputWritten: true };
    }
    case "guide":
      rejectTrailing(trailing);
      if (options.json) {
        return { data: { format: "markdown", content: AGENT_GUIDE_MARKDOWN } };
      }
      process.stdout.write(AGENT_GUIDE_MARKDOWN);
      return { outputWritten: true };
    case "login": {
      rejectTrailing(trailing);
      const server = await cloudServer(options.server);
      const requestTimeoutMs = cloudRequestTimeoutMs(options.timeoutSeconds);
      const auth = new FileHostedAuthTokenCapability(server, { requestTimeoutMs });
      let instructions: { verificationUri: string; userCode: string } | undefined;
      await (dependencies.deviceLogin ?? deviceLogin)(
        server,
        auth,
        (value) => {
          instructions = value;
          if (options.json) {
            process.stderr.write(
              `${JSON.stringify({
                type: "device_authorization",
                verification_uri: value.verificationUri,
                user_code: value.userCode,
              })}\n`,
            );
          } else {
            process.stderr.write(
              `Open ${value.verificationUri} and enter code ${value.userCode}.\nWaiting for approval...\n`,
            );
            if (dependencies.stdoutIsTTY ?? process.stdout.isTTY === true) {
              try {
                (dependencies.openBrowser ?? openBrowserDetached)(value.verificationUri);
              } catch {
                // The printed verification URL remains usable if an injected opener fails.
              }
            }
          }
        },
        fetch,
        requestTimeoutMs,
      );
      if (options.setDefault) await storeDefaultCloudServer(server);
      return {
        data: {
          authenticated: true,
          server,
          default_server_set: options.setDefault,
          ...instructions,
        },
      };
    }
    case "logout": {
      rejectTrailing(trailing);
      // With no server configured, sign out of every server with stored credentials, so
      // tokens for a server that is no longer configured do not stay on disk.
      const server = await configuredCloudServer(options.server);
      if (server === undefined) {
        const servers = await clearAllCloudCredentials();
        return { data: { logged_out: true, had_credentials: servers.length > 0, servers } };
      }
      const hadCredentials = await new FileHostedAuthTokenCapability(server).clearWithStatus();
      return { data: { logged_out: true, had_credentials: hadCredentials, servers: [server] } };
    }
    case "whoami": {
      rejectTrailing(trailing);
      const server = await cloudServer(options.server);
      const requestTimeoutMs = cloudRequestTimeoutMs(options.timeoutSeconds);
      return {
        data: await cloudWhoAmI(
          server,
          new FileHostedAuthTokenCapability(server, { requestTimeoutMs }),
          requestTimeoutMs,
          dependencies.now ?? Date.now,
        ),
      };
    }
    case "cloud-projects": {
      rejectTrailing(trailing);
      const server = await cloudServer(options.server);
      const requestTimeoutMs = cloudRequestTimeoutMs(options.timeoutSeconds);
      return {
        data: await listCloudProjects(
          server,
          new FileHostedAuthTokenCapability(server, { requestTimeoutMs }),
          requestTimeoutMs,
        ),
      };
    }
    case "cloud-push": {
      if (trailing.length !== 1 || !trailing[0])
        throw new CliError("usage_error", "cloud push requires <file>", EXIT.usage);
      const server = await cloudServer(options.server);
      const requestTimeoutMs = cloudRequestTimeoutMs(options.timeoutSeconds);
      const ledger = importProjectJson(await readBoundedText(trailing[0]));
      return {
        data: await pushCloudProject(
          server,
          new FileHostedAuthTokenCapability(server, { requestTimeoutMs }),
          ledger,
          requestTimeoutMs,
          options.organization,
        ),
      };
    }
    case "cloud-pull": {
      if (trailing.length !== 2 || !trailing[0] || !trailing[1])
        throw new CliError("usage_error", "cloud pull requires <projectId> <file>", EXIT.usage);
      const server = await cloudServer(options.server);
      const requestTimeoutMs = cloudRequestTimeoutMs(options.timeoutSeconds);
      const ledger = await pullCloudProject(
        server,
        new FileHostedAuthTokenCapability(server, { requestTimeoutMs }),
        trailing[0],
        requestTimeoutMs,
      );
      await writeNewArtifact(trailing[1], exportProjectJson(ledger, true));
      return {
        data: {
          project_id: trailing[0],
          file: resolve(trailing[1]),
          revision: currentSnapshot(ledger).revision,
        },
      };
    }
    case "cloud-bind": {
      if (trailing.length !== 2 || !trailing[0] || !trailing[1])
        throw new CliError("usage_error", "cloud bind requires <file> <projectId>", EXIT.usage);
      const server = await cloudServer(options.server);
      const requestTimeoutMs = cloudRequestTimeoutMs(options.timeoutSeconds);
      const ledger = importProjectJson(await readBoundedText(trailing[0]));
      return {
        data: await bindCloudProject(
          server,
          new FileHostedAuthTokenCapability(server, { requestTimeoutMs }),
          ledger,
          trailing[1],
          requestTimeoutMs,
        ),
      };
    }
    case "mcp":
      return mcp(options, trailing);
    case "serve": {
      if (
        trailing.length !== 1 ||
        !trailing[0] ||
        extname(trailing[0]).toLowerCase() !== ".rfstudio" ||
        options.project
      ) {
        throw new CliError(
          "usage_error",
          "serve requires one positional .rfstudio file",
          EXIT.usage,
        );
      }
      if (options.splatBin && !options.splatTerrain)
        throw new CliError("usage_error", "--splat-bin requires --splat-terrain", EXIT.usage);
      if (options.quiet && !options.json && !(dependencies.stdoutIsTTY ?? process.stdout.isTTY))
        throw new CliError(
          "usage_error",
          "Use --json to receive the private workspace URL noninteractively.",
          EXIT.usage,
        );
      const file = trailing[0];
      if (options.dryRun) {
        const ledger = await new FileProjectRepository(file).load();
        return { data: { dryRun: true, revision: currentSnapshot(ledger).revision } };
      }
      const splat = options.splatTerrain
        ? {
            terrainDir: options.splatTerrain,
            ...(options.splatBin ? { executable: options.splatBin } : {}),
          }
        : undefined;
      const { url } = await startWorkspace(file, splat ? { splat } : {});
      if (!options.json && (dependencies.stdoutIsTTY ?? process.stdout.isTTY)) {
        (dependencies.openBrowser ?? openBrowserDetached)(url);
      }
      return { data: { url, project: basename(file), splat: !!splat } };
    }
    case "splat": {
      rejectTrailing(trailing);
      const terrainDir = required(options.splatTerrain, "--splat-terrain");
      const input = await readJsonObject(options);
      const ledger = await new FileProjectRepository(projectPath(options)).load();
      try {
        return {
          data: await runSplat(ledger, input, {
            terrainDir,
            ...(options.splatBin ? { executable: options.splatBin } : {}),
          }),
        };
      } catch (error) {
        if (error instanceof SplatEngineError)
          throw new CliError("io_error", error.message, EXIT.io);
        if (ioError(error)) throw error;
        throw new CliError(
          "validation_failed",
          error instanceof Error ? error.message : "SPLAT! analysis failed",
          EXIT.validation,
        );
      }
    }
    case "open":
      return openDesktopProject(trailing);
    case "project-create":
      return createProject(options, trailing);
    case "project-validate":
      rejectTrailing(trailing);
      return validateProject(options);
    case "project-info":
      rejectTrailing(trailing);
      return projectInfo(options);
    case "export":
      rejectTrailing(trailing);
      return emitExport(definition, options);
    case "dataset-list":
      rejectTrailing(trailing);
      return { data: listDatasets() };
    case "dataset-discover":
      rejectTrailing(trailing);
      return datasetDiscover(options);
    case "dataset-download":
      rejectTrailing(trailing);
      return {
        data: await runDatasetOperation("download", await readJsonObject(options), options),
      };
    case "dataset-status":
      rejectTrailing(trailing);
      return { data: await runDatasetOperation("status", await readJsonObject(options), options) };
    case "dataset-discard":
      rejectTrailing(trailing);
      return { data: await runDatasetDiscard(await readJsonObject(options), options) };
    case "dataset-inventory":
      rejectTrailing(trailing);
      return { data: await runDatasetInventory(options) };
    case "terrain-extract":
      rejectTrailing(trailing);
      return terrainExtract(options);
    case "terrain-acquire":
      rejectTrailing(trailing);
      return terrainAcquire(options);
    case "history-state":
      rejectTrailing(trailing);
      return historyState(options);
    case "history-status":
      rejectTrailing(trailing);
      return historyStatus(options);
    case "history-diff":
      return historyDiff(definition, trailing, options);
    case "history-revision-diff":
      return historyNamedRevisionDiff(trailing, options);
  }
}

function errorExit(code: string): number {
  switch (code) {
    case "usage_error":
      return EXIT.usage;
    case "validation_failed":
      return EXIT.validation;
    case "not_found":
      return EXIT.notFound;
    case "dependency_conflict":
    case "scenario_required":
    case "revision_conflict":
    case "idempotency_conflict":
    case "lock_contention":
    case "conflict":
      return EXIT.conflict;
    case "access_denied":
    case "authorization_denied":
    case "device_authorization_failed":
    case "expired_token":
    case "forbidden":
    case "quota_exceeded":
    case "refresh_failed":
    case "registration_failed":
    case "unauthorized":
      return EXIT.authorization;
    case "network_error":
    case "invalid_response":
    case "rate_limited":
      return EXIT.network;
    case "io_error":
      return EXIT.io;
    default:
      return EXIT.internal;
  }
}

function ioError(
  error: unknown,
): { code: string; message: string; retryable: boolean; exit: number } | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = String(error.code);
  if (!["ENOENT", "EACCES", "EPERM", "ENOSPC", "EROFS", "EISDIR"].includes(code)) return undefined;
  return {
    code: "io_error",
    message:
      code === "EACCES" || code === "EPERM"
        ? mapServiceError(error).message
        : error instanceof Error
          ? error.message
          : `Filesystem error ${code}`,
    retryable: code === "ENOSPC",
    exit: EXIT.io,
  };
}

function humanHelpContract(contract: HelpContract): string {
  const requiredOptions = contract.options
    .filter(({ requirement }) => requirement === "required")
    .map(({ flags }) => flags.at(-1))
    .filter((flag): flag is string => flag !== undefined);
  const inferredOptions = contract.options
    .filter(({ requirement }) => requirement === "required-or-inferred")
    .map(({ flags }) => flags.at(-1))
    .filter((flag): flag is string => flag !== undefined);
  const lines = [
    `Command contract:
  Description: ${contract.description}
  Mutation: ${contract.mutation ? "yes" : "no"}
  Destructive: ${contract.destructive ? "yes" : "no"}`,
  ];
  if (contract.positional_id_field !== null) {
    lines.push(`  Positional ID field: ${contract.positional_id_field}`);
  }
  if (contract.positional_fields.length > 0) {
    lines.push(`  Positional fields: ${contract.positional_fields.join(", ")}`);
  }
  if (requiredOptions.length > 0)
    lines.push(`  Required CLI inputs: ${requiredOptions.join(", ")}`);
  if (inferredOptions.length > 0) {
    lines.push(`  Required or inferred CLI inputs: ${inferredOptions.join(", ")}`);
  }
  if (contract.input_fields.length === 0) {
    lines.push("  Input JSON: not accepted");
  } else {
    lines.push(`  Input JSON fields: ${contract.input_fields.join(", ")}`);
    if (contract.required_input_fields.length > 0) {
      lines.push(`  Required JSON fields: ${contract.required_input_fields.join(", ")}`);
    }
  }
  lines.push(
    contract.input_fields.length === 0
      ? `
This command does not accept --input or --input-json. Run it with --help --json for the complete
CLI option_schema; write-envelope fields remain command options.`
      : `
Use these exact field names with --input-json or --input. A positional ID supplies the named
positional field when one is listed. Run this command with --help --json for the complete nested
caller-authored input_schema and CLI option_schema; write-envelope fields remain command options.`,
  );
  return lines.join("\n");
}

export interface RunCliDependencies {
  deviceLogin?: typeof deviceLogin;
  now?: () => number;
  openBrowser?: (url: string) => void;
  stdoutIsTTY?: boolean;
}

export async function runCli(
  argv: readonly string[],
  dependencies: RunCliDependencies = {},
): Promise<number> {
  let json = argv.includes("--json");
  let activeCommand = "help";
  try {
    const parsed = parseArguments(argv);
    json = parsed.options.json;
    if (parsed.positionals.length === 0 || parsed.options.help) {
      const requestedCommand = parsed.positionals.join(" ") || undefined;
      const resolved = requestedCommand ? resolveCommand(parsed.positionals) : undefined;
      const resolvedHelpTarget =
        resolved &&
        (resolved.trailing.length === 0 ||
          (resolved.definition.idField !== undefined && resolved.trailing.length === 1) ||
          (resolved.definition.kind === "builtin" &&
            resolved.definition.positionalFields?.length === resolved.trailing.length))
          ? resolved
          : undefined;
      const contract: HelpContract | null = resolvedHelpTarget
        ? commandContract(resolvedHelpTarget.definition)
        : null;
      const help = usage(
        resolvedHelpTarget ? commandName(resolvedHelpTarget.definition) : requestedCommand,
        contract,
      );
      if (parsed.options.json) writeSuccess("help", { usage: help, contract }, parsed.options);
      else process.stdout.write(`${help}${contract ? `\n\n${humanHelpContract(contract)}` : ""}\n`);
      return EXIT.success;
    }
    const resolved = resolveCommand(parsed.positionals);
    if (!resolved) {
      throw new CliError(
        "usage_error",
        `Unknown command '${parsed.positionals.join(" ")}'`,
        EXIT.usage,
      );
    }
    activeCommand = commandName(resolved.definition);
    // Authorization comes from the command's declared and published `mutation`
    // flag, before any input, project, or network I/O. A command declared
    // read-only therefore cannot hide an unguarded write path behind ad-hoc
    // per-handler checks.
    if (parsed.options.readOnly && resolved.definition.mutation === true) {
      throw new CliError(
        "authorization_denied",
        `${activeCommand} is disabled by --read-only`,
        EXIT.authorization,
      );
    }
    verbose(parsed.options, `running ${activeCommand}`);
    const result =
      resolved.definition.kind === "service"
        ? await invokeService(resolved.definition, resolved.trailing, parsed.options)
        : await invokeBuiltin(resolved.definition, resolved.trailing, parsed.options, dependencies);
    if (!result.outputWritten) writeSuccess(activeCommand, result.data, parsed.options);
    return result.exitCode ?? EXIT.success;
  } catch (error) {
    if (error instanceof CliError) {
      writeError(activeCommand, error.code, error.message, error.retryable, error.details, json);
      return error.exitCode;
    }
    const filesystem = ioError(error);
    if (filesystem) {
      writeError(
        activeCommand,
        filesystem.code,
        filesystem.message,
        filesystem.retryable,
        undefined,
        json,
      );
      return filesystem.exit;
    }
    if (error instanceof TypeError && /fetch|network|HTTP|ENOTFOUND|ECONN/u.test(error.message)) {
      writeError(activeCommand, "network_error", error.message, true, undefined, json);
      return EXIT.network;
    }
    const mapped = mapServiceError(error);
    writeError(
      activeCommand,
      mapped.code,
      mapped.message,
      mapped.retryable,
      mapped.field_issues,
      json,
    );
    return errorExit(mapped.code);
  }
}
