import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { smokeNativeItm } from "./itm-platform-smoke.mjs";

const cli = resolve(process.argv[2] ?? "apps/cli/dist/cli.js");
const expectedCliVersion = JSON.parse(
  readFileSync(resolve("apps/cli/package.json"), "utf8"),
).version;
const directory = mkdtempSync(join(tmpdir(), "Ayrical RF Studio CLI smoke Ω "));
const project = join(directory, "Customer Backhaul Ω.rfstudio");
const exported = join(directory, "Round Trip Ω.rfstudio");
const missingCache = join(directory, "Missing Dataset Cache Ω");
const missingPolicy = join(directory, "Missing Config Ω", "policy.json");
const datasetProduct = {
  sourceId: "USGS_smoke_tile",
  title: "Synthetic metadata for read-only cache status",
  format: "GeoTIFF",
  downloadUrl: "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/smoke.tif",
  sizeBytes: 16,
  lastUpdated: "2026-07-22T12:00:00.000Z",
  boundingBox: {
    minimumLongitude: -88,
    minimumLatitude: 41,
    maximumLongitude: -87,
    maximumLatitude: 42,
  },
};

function invoke(args, options = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    input: options.input,
    env: { ...process.env, NO_COLOR: "1" },
  });
  const expected = options.exitCode ?? 0;
  if (result.status !== expected) {
    throw new Error(
      `rf-studio ${args.join(" ")} exited ${String(result.status)}, expected ${expected}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  if (options.stderrEmpty !== false && result.stderr !== "") {
    throw new Error(`Expected clean stderr, received:\n${result.stderr}`);
  }
  return result;
}

function json(args, options = {}) {
  const result = invoke([...args, "--json"], options);
  const lines = result.stdout.trimEnd().split(/\r?\n/u);
  if (lines.length !== 1) throw new Error(`Expected one JSON line, received ${lines.length}`);
  return JSON.parse(lines[0]);
}

try {
  const version = json(["version"]);
  if (version.data?.cli_version !== expectedCliVersion) throw new Error("Unexpected CLI version");
  if (json(["--help"]).command !== "help") throw new Error("JSON help was not enveloped");
  const mcpHelp = invoke(["mcp", "--help"]);
  if (!mcpHelp.stdout.includes("Standard output is reserved exclusively")) {
    throw new Error("MCP human help did not describe the stdio transport");
  }
  const equipmentHelp = json(["equipment", "create", "--help"]);
  if (
    equipmentHelp.data?.contract?.name !== "equipment create" ||
    equipmentHelp.data?.contract?.mutation !== true ||
    equipmentHelp.data?.contract?.destructive !== false ||
    JSON.stringify(equipmentHelp.data?.contract?.input_fields) !== JSON.stringify(["equipment"]) ||
    equipmentHelp.data?.contract?.input_schema?.properties?.equipment?.properties?.sources?.items
      ?.additionalProperties !== false ||
    equipmentHelp.data?.contract?.input_schema?.properties?.expected_revision !== undefined ||
    equipmentHelp.data?.contract?.input_schema?.properties?.idempotency_key !== undefined ||
    equipmentHelp.data?.contract?.input_schema?.properties?.reason !== undefined
  ) {
    throw new Error("Command-specific JSON help omitted or weakened the equipment input schema");
  }
  if (!invoke(["equipment", "create", "--help"]).stdout.includes("--help --json")) {
    throw new Error("Human command help did not point to the complete JSON input schema");
  }
  const namedDiffHelp = json(["history", "revision", "diff", "left", "right", "--help"]);
  if (
    JSON.stringify(namedDiffHelp.data?.contract?.positional_fields) !==
      JSON.stringify(["left_revision_id", "right_revision_id"]) ||
    !namedDiffHelp.data?.contract?.input_fields?.includes("left_revision_id")
  ) {
    throw new Error("Named revision diff help omitted its positional and JSON contracts");
  }
  if (json(["completion", "powershell"]).data?.shell !== "powershell") {
    throw new Error("JSON completion was not enveloped");
  }
  const datasetStatus = json([
    "dataset",
    "status",
    "--cache-dir",
    missingCache,
    "--policy-path",
    missingPolicy,
    "--input-json",
    JSON.stringify({ product: datasetProduct }),
  ]);
  if (datasetStatus.data?.snapshot?.status !== "missing") {
    throw new Error("Read-only native dataset status was not missing");
  }
  if (existsSync(missingCache) || existsSync(missingPolicy)) {
    throw new Error("Read-only native dataset status changed disk");
  }
  const datasetDryRun = json([
    "dataset",
    "download",
    "--cache-dir",
    missingCache,
    "--policy-path",
    missingPolicy,
    "--input-json",
    JSON.stringify({ product: datasetProduct }),
    "--dry-run",
  ]);
  if (datasetDryRun.data?.network_requested !== false || existsSync(missingCache)) {
    throw new Error("Dataset download dry-run started native I/O");
  }

  const refusedCreate = json(
    [
      "project",
      "create",
      "--project",
      join(directory, "Read Only Ω.rfstudio"),
      "--id",
      "read-only",
      "--name",
      "Read only",
      "--actor-id",
      "platform-smoke-human",
      "--read-only",
    ],
    { exitCode: 6 },
  );
  if (refusedCreate.error?.code !== "authorization_denied") {
    throw new Error("Read-only project creation was not denied");
  }
  if (existsSync(join(directory, "Read Only Ω.rfstudio"))) {
    throw new Error("Read-only project creation wrote a file");
  }

  const missingProject = join(directory, "Missing Project Ω.rfstudio");
  const malformedDelete = json(
    [
      "site",
      "delete",
      "--project",
      missingProject,
      "--actor-id",
      "platform-smoke-agent",
      "--reason",
      "Verify validation before project I/O",
      "--input-json",
      '{"site_id":" "}',
    ],
    { exitCode: 3 },
  );
  if (malformedDelete.error?.code !== "validation_failed") {
    throw new Error("Malformed destructive input did not fail before project I/O");
  }
  const refusedReadOnlyDelete = json(
    [
      "site",
      "delete",
      "missing-site",
      "--project",
      missingProject,
      "--actor-id",
      "platform-smoke-agent",
      "--reason",
      "Verify read-only authorization before confirmation",
      "--read-only",
    ],
    { exitCode: 6 },
  );
  if (refusedReadOnlyDelete.error?.code !== "authorization_denied") {
    throw new Error("Read-only destructive input did not fail before confirmation");
  }
  const missingInput = join(directory, "Missing Input Ω.json");
  const refusedInputRead = json(
    [
      "site",
      "create",
      "--project",
      missingProject,
      "--actor-id",
      "platform-smoke-agent",
      "--reason",
      "Verify authorization before caller input I/O",
      "--input",
      missingInput,
      "--read-only",
    ],
    { exitCode: 6 },
  );
  if (refusedInputRead.error?.code !== "authorization_denied") {
    throw new Error("Read-only write opened caller input before authorization");
  }
  const rawJsonExport = json(["export", "package", "--project", missingProject, "--output", "-"], {
    exitCode: 2,
  });
  if (rawJsonExport.error?.code !== "usage_error") {
    throw new Error("JSON export permitted raw artifact output on stdout");
  }

  json([
    "project",
    "create",
    "--project",
    project,
    "--id",
    "platform-smoke",
    "--name",
    "Customer Backhaul Ω",
    "--actor-id",
    "platform-smoke-human",
    "--generated-at",
    "2026-07-22T12:00:00.000Z",
  ]);

  const created = json([
    "site",
    "create",
    "--project",
    project,
    "--actor-id",
    "platform-smoke-agent",
    "--actor-type",
    "agent",
    "--idempotency-key",
    "platform-smoke-site-north",
    "--reason",
    "Create the smoke-test endpoint",
    "--input-json",
    JSON.stringify({
      site: {
        id: "north",
        name: "North Ω",
        location: { latitude: 41.9, longitude: -87.6 },
        tags: [],
      },
    }),
  ]);
  if (created.data?.transaction?.actorType !== "agent") {
    throw new Error("Agent attribution was not retained");
  }

  const marker = json([
    "history",
    "revision",
    "create",
    "--project",
    project,
    "--actor-id",
    "platform-smoke-human",
    "--name",
    "Smoke checkpoint Ω",
    "--scenario-id",
    "baseline",
    "--reason",
    "Record the smoke checkpoint",
  ]);
  const markerId = marker.data?.transaction?.events?.[0]?.revision?.id;
  if (typeof markerId !== "string") throw new Error("Named revision marker was not created");
  const markers = json(["history", "revision", "list", "--project", project]);
  if (markers.data?.named_revisions?.[0]?.id !== markerId) {
    throw new Error("Named revision list omitted the marker");
  }
  const structuralDiff = json([
    "history",
    "diff",
    "--from",
    "0",
    "--to",
    "1",
    "--project",
    project,
  ]);
  if (structuralDiff.data?.diff?.counts?.created !== 1) {
    throw new Error("Structural revision diff did not report the created site");
  }
  const jsonStructuralDiff = json([
    "history",
    "diff",
    "--project",
    project,
    "--input-json",
    '{"left_revision":0,"right_revision":1}',
  ]);
  if (jsonStructuralDiff.data?.diff?.counts?.created !== 1) {
    throw new Error("JSON structural revision endpoints were not executed");
  }
  const jsonNamedDiff = json([
    "history",
    "revision",
    "diff",
    "--project",
    project,
    "--input-json",
    JSON.stringify({ left_revision_id: markerId, right_revision_id: markerId }),
  ]);
  if (jsonNamedDiff.data?.diff?.counts?.updated !== 0) {
    throw new Error("JSON named revision endpoints were not executed");
  }

  const dryRun = json([
    "site",
    "update",
    "north",
    "--project",
    project,
    "--actor-id",
    "platform-smoke-agent",
    "--actor-type",
    "agent",
    "--idempotency-key",
    "platform-smoke-dry-run",
    "--reason",
    "Preview without persistence",
    "--input-json",
    JSON.stringify({ patch: { name: "Not persisted" } }),
    "--dry-run",
  ]);
  if (dryRun.data?.persisted !== false) throw new Error("Dry-run result was not labeled");

  const current = json(["site", "get", "north", "--project", project]);
  if (current.data?.site?.name !== "North Ω") throw new Error("Dry run changed the project");

  const dryRunDelete = json([
    "site",
    "delete",
    "north",
    "--project",
    project,
    "--actor-id",
    "platform-smoke-agent",
    "--actor-type",
    "agent",
    "--idempotency-key",
    "platform-smoke-delete-dry-run",
    "--reason",
    "Preview endpoint removal",
    "--dry-run",
  ]);
  if (dryRunDelete.data?.persisted !== false) {
    throw new Error("Destructive dry run was not labeled");
  }

  const refused = json(
    [
      "site",
      "delete",
      "north",
      "--project",
      project,
      "--actor-id",
      "platform-smoke-agent",
      "--actor-type",
      "agent",
      "--idempotency-key",
      "platform-smoke-refusal",
      "--reason",
      "Prove noninteractive confirmation",
    ],
    { exitCode: 7 },
  );
  if (refused.error?.code !== "confirmation_required") {
    throw new Error("Destructive command did not require confirmation");
  }

  const transactionId = created.data.transaction.id;
  json([
    "history",
    "undo",
    transactionId,
    "--project",
    project,
    "--actor-id",
    "platform-smoke-human",
    "--reason",
    "Undo the smoke-test endpoint",
    "--yes",
  ]);

  json(["export", "package", "--project", project, "--output", exported]);
  const validated = json(["project", "validate", "--project", exported]);
  if (validated.data?.revision !== 3) throw new Error("Round-trip revision changed");

  const piped = json(["project", "validate", "--input", "-"], {
    input: readFileSync(exported, "utf8"),
  });
  if (piped.data?.valid !== true) throw new Error("stdin project validation failed");

  const unknown = json(
    ["site", "list", "--project", project, "--input-json", '{"unexpected":true}'],
    { exitCode: 3 },
  );
  if (unknown.error?.code !== "validation_failed") {
    throw new Error("Unknown input field did not fail closed");
  }

  process.stdout.write(
    `${JSON.stringify({ ok: true, platform: process.platform, architecture: process.arch, project })}\n`,
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}

smokeNativeItm(cli);
