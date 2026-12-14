import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(join(root, "apps/mcp-server/package.json"));
const { Client } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href
);
const { StdioClientTransport } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href
);
const directory = mkdtempSync(join(tmpdir(), "rfstudio-propagation-"));
const project = join(directory, "fixture.rfstudio");
const cli = join(root, "apps/cli/dist/cli.js");
let revision = 0;
let key = 0;
const run = (args, input) => {
  const child = spawnSync(
    process.execPath,
    [cli, ...args, "--json", ...(input ? ["--input", "-"] : [])],
    {
      input: input ? JSON.stringify(input) : undefined,
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      cwd: directory,
    },
  );
  assert.equal(child.status, 0, child.stdout + child.stderr);
  return JSON.parse(child.stdout).data;
};
const write = (args, input) => {
  const data = run(
    [
      ...args,
      "--project",
      project,
      "--actor-id",
      "agent:smoke",
      "--actor-type",
      "agent",
      "--reason",
      "Verify synthetic propagation workflow",
      "--idempotency-key",
      `write-${key++}`,
      "--yes",
      "--expected-revision",
      String(revision),
    ],
    input,
  );
  revision = data.current_revision;
  return data;
};
let transport;
try {
  run(["project", "create", project, "--id", "propagation-smoke", "--actor-id", "agent:smoke"]);
  for (const [id, longitude] of [
    ["a", 0],
    ["b", 0.3593261136478086],
  ])
    write(["site", "create"], {
      site: {
        id,
        name: id,
        scenarioId: "baseline",
        location: { latitude: 0, longitude },
        tags: [],
      },
    });
  write(["link", "create"], {
    rf_link: {
      id: "ab",
      scenarioId: "baseline",
      name: "Synthetic path",
      kind: "ptp",
      endpointA: { siteId: "a", antennaHeightM: 30 },
      endpointB: { siteId: "b", antennaHeightM: 30 },
      frequencyMHz: 11000,
      channelWidthMHz: 40,
      polarization: "vertical",
      state: "proposed",
    },
  });
  write(["rf", "design", "create"], {
    design: {
      id: "design",
      scenarioId: "baseline",
      rfLinkId: "ab",
      name: "Synthetic propagation smoke",
      status: "ready",
      endpointA: { radio: {}, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: { frequencyMHz: 11000, distanceKm: 40, polarization: "vertical" },
      requestedModels: ["itu-r-p530-19-single-hop-propagation-outage"],
      missingInputs: [],
      references: [],
    },
  });
  const parameters = JSON.parse(
    readFileSync(join(root, "packages/rf-core/test/fixtures/propagation-outage.json"), "utf8"),
  );
  const evidence = [
    {
      source_id: "smoke-fixture",
      source_type: "manual",
      name: "Synthetic workflow fixture, not a measured link",
      version: "1",
      notes: "BER 0.001; fixture modem/climate/static-budget declarations",
    },
  ];
  const complete = write(["rf", "calculate", "propagation"], {
    calculation_id: "cli",
    design_id: "design",
    parameters,
    input_provenance: evidence,
  });
  assert.equal(complete.calculation.status, "complete");
  assert.equal(complete.calculation.outputs.serviceAvailability, null);
  assert.equal(complete.calculation.outputs.scope, "single-hop-propagation-ber-outage");
  assert.equal(complete.calculation.inputs.provenance[0].sourceId, "smoke-fixture");
  const reopened = run(["rf", "calculation", "get", "cli", "--project", project]);
  assert.deepEqual(reopened.calculation.outputs, complete.calculation.outputs);
  const assessmentInput = {
    link_id: "ab",
    include_markdown: true,
    generated_at: "2026-09-04T00:00:00Z",
  };
  const beforeAssessment = readFileSync(project);
  const assessment = run(["report", "assessment", "--project", project], assessmentInput);
  assert.deepEqual(assessment.report.links[0].evidence[0].metrics, [
    {
      label: "Annual BER propagation outage estimate",
      value: complete.calculation.outputs.annualPropagationPlanningEstimate.probability * 100,
      unit: "%",
    },
  ]);
  assert.match(assessment.markdown.content, /Annual BER propagation outage estimate/);
  assert.match(assessment.markdown.content, /not service availability/);
  assert.deepEqual(readFileSync(project), beforeAssessment);
  const blocked = write(["rf", "calculate", "propagation"], {
    calculation_id: "missing",
    design_id: "design",
    parameters: { ...parameters, selectiveSignature: undefined },
  });
  assert.equal(blocked.calculation.status, "blocked");
  assert.equal(blocked.calculation.outputs, undefined);
  const blockedAssessment = run(["report", "assessment", "--project", project], assessmentInput);
  assert.deepEqual(blockedAssessment.report.links[0].evidence[0].metrics, []);
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      join(root, "apps/mcp-server/dist/cli.js"),
      "--project",
      project,
      "--project-ref",
      "propagation-smoke",
      "--actor-id",
      "agent:smoke",
    ],
    cwd: directory,
    stderr: "pipe",
  });
  const client = new Client({ name: "propagation-smoke", version: "1.0.0" });
  await client.connect(transport);
  assert.ok(
    (await client.listTools()).tools.some((t) => t.name === "calculate_propagation_outage"),
  );
  const request = {
    expected_revision: revision,
    idempotency_key: "mcp-propagation",
    reason: "Compare built MCP and CLI",
    calculation_id: "mcp",
    design_id: "design",
    parameters,
    input_provenance: evidence,
  };
  const call = await client.callTool({ name: "calculate_propagation_outage", arguments: request });
  assert.notEqual(call.isError, true, JSON.stringify(call));
  const mcp = call.structuredContent;
  assert.equal(mcp.calculation.status, "complete");
  assert.deepEqual(mcp.calculation.outputs, complete.calculation.outputs);
  const assessed = await client.callTool({
    name: "generate_ptp_assessment",
    arguments: assessmentInput,
  });
  assert.notEqual(assessed.isError, true, JSON.stringify(assessed));
  assert.deepEqual(
    assessed.structuredContent.report.links[0].evidence[0].metrics,
    assessment.report.links[0].evidence[0].metrics,
  );
  const replay = await client.callTool({
    name: "calculate_propagation_outage",
    arguments: request,
  });
  assert.equal(replay.structuredContent.idempotent_replay, true);
  const mismatch = await client.callTool({
    name: "calculate_propagation_outage",
    arguments: { ...request, parameters: { ...parameters, referenceBer: 1e-6 } },
  });
  assert.equal(mismatch.isError, true);
  const undo = await client.callTool({
    name: mcp.reversal.tool,
    arguments: mcp.reversal.arguments,
  });
  assert.notEqual(undo.isError, true, JSON.stringify(undo));
  await client.close();
  transport = undefined;
  console.log(
    JSON.stringify(
      {
        status: "passed",
        checks: [
          "built CLI complete and blocked",
          "assessment JSON/Markdown and CLI/MCP parity",
          "durable reopen",
          "built MCP parity",
          "idempotency and conflicting BER rejection",
          "audited reversal",
        ],
        annualPropagationPlanningEstimate:
          complete.calculation.outputs.annualPropagationPlanningEstimate,
        serviceAvailability: complete.calculation.outputs.serviceAvailability,
      },
      null,
      2,
    ),
  );
} finally {
  if (transport) await transport.close();
  rmSync(directory, { recursive: true, force: true });
}
