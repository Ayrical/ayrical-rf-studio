import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cli = resolve(process.argv[2] ?? "apps/cli/dist/cli.js");
const require = createRequire(new URL("../apps/mcp-server/package.json", import.meta.url));
const { Client } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js"))
);
const { StdioClientTransport } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js"))
);
const directory = mkdtempSync(join(tmpdir(), "rfstudio-ptp-handoff-"));
const project = join(directory, "review.rfstudio");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const now = "2026-09-04T00:00:00.000Z";
let sequence = 0;
function json(args, input) {
  const result = spawnSync(
    process.execPath,
    [cli, ...args, "--json", ...(input ? ["--input", "-"] : [])],
    {
      encoding: "utf8",
      input: input ? JSON.stringify(input) : undefined,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stdout}\n${result.stderr}`);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout).data;
}
const write = (args, input) =>
  json(
    [
      ...args,
      "--project",
      project,
      "--actor-id",
      "assessment-smoke",
      "--actor-type",
      "agent",
      "--reason",
      "Verify read-only PTP handoff",
      "--idempotency-key",
      `assessment-${sequence++}`,
      "--yes",
    ],
    input,
  );
const input = {
  generated_at: now,
  scenario_ref: "baseline",
  security_profile: "internal",
  include_markdown: true,
};
const read = () => json(["report", "assessment", "--project", project], input);
try {
  json([
    "project",
    "create",
    project,
    "--id",
    "assessment-smoke",
    "--name",
    "PTP handoff fixture",
    "--actor-id",
    "assessment-smoke",
  ]);
  for (const [id, longitude] of [
    ["a", -106],
    ["b", -105.99],
  ])
    write(["site", "create"], {
      site: {
        id,
        scenarioId: "baseline",
        name: id === "a" ? "Hill" : "Town",
        location: { latitude: 35, longitude },
        tags: [],
      },
    });
  write(["link", "create"], {
    rf_link: {
      id: "ab",
      scenarioId: "baseline",
      name: "Hill to Town",
      kind: "ptp",
      endpointA: { siteId: "a", antennaHeightM: 20 },
      endpointB: { siteId: "b", antennaHeightM: 20 },
      frequencyMHz: 5800,
      channelWidthMHz: 40,
      txPowerDbm: 20,
      state: "proposed",
    },
  });
  write(["rf", "design", "create"], {
    design: {
      id: "design",
      scenarioId: "baseline",
      rfLinkId: "ab",
      name: "Explicit scalar assumptions",
      status: "ready",
      endpointA: { radio: { txPowerDbm: 20 }, antenna: { gainDbi: 30 } },
      endpointB: { radio: { receiverThresholdDbm: -70 }, antenna: { gainDbi: 30 } },
      path: { frequencyMHz: 5800, channelWidthMHz: 40 },
      requestedModels: ["scalar-link-budget"],
      missingInputs: [],
      references: [],
    },
  });
  write(["rf", "calculate", "scalar"], {
    design_id: "design",
    calculation_id: "budget",
    transmit_power_dbm: 20,
    transmitter_cable_loss_db: 1,
    transmitter_miscellaneous_loss_db: 0,
    transmitter_antenna_gain_dbi: 30,
    path_loss_db: 120,
    receiver_antenna_gain_dbi: 30,
    receiver_cable_loss_db: 1,
    receiver_miscellaneous_loss_db: 0,
    receiver_sensitivity_dbm: -70,
  });
  const before = digest(readFileSync(project));
  const response = read();
  assert.deepEqual(
    response.report.links[0].evidence[0].metrics.map(({ value }) => value),
    [-42, 28],
  );
  assert.match(response.markdown.content, /\*\*-42 dBm\*\*/);
  assert.match(response.markdown.content, /caller-supplied input/);
  assert.equal(response.markdown.sha256, digest(response.markdown.content));
  assert.equal(response.markdown.byte_length, Buffer.byteLength(response.markdown.content));
  assert.deepEqual(response.report.bom.procurementLines, []);
  assert(response.report.actions.some(({ code }) => code === "equipment-unassigned"));
  const artifact = join(directory, "review.md");
  const exported = json(
    ["report", "assessment", "--project", project, "--output", artifact],
    input,
  );
  assert.equal(exported.media_type, "text/markdown; charset=utf-8");
  assert.equal(readFileSync(artifact, "utf8"), response.markdown.content);
  for (const [entry, args] of [
    [cli, ["mcp"]],
    ...(process.argv[3] ? [[resolve(process.argv[3]), []]] : []),
  ]) {
    const client = new Client({ name: "ptp-assessment-smoke", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        entry,
        ...args,
        "--project",
        project,
        "--actor-id",
        "assessment-reviewer",
        "--read-only",
      ],
      stderr: "pipe",
    });
    try {
      await client.connect(transport);
      const inventory = await client.listTools();
      assert.equal(
        inventory.tools.find(({ name }) => name === "generate_ptp_assessment")?.annotations
          ?.readOnlyHint,
        true,
      );
      const result = await client.callTool({ name: "generate_ptp_assessment", arguments: input });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert.deepEqual(result.structuredContent, response);
    } finally {
      await client.close();
    }
  }
  assert.equal(
    digest(readFileSync(project)),
    before,
    "Assessment/export/MCP must not mutate the project bytes",
  );
  write(["link", "update", "ab"], { patch: { txPowerDbm: 19 } });
  const changed = digest(readFileSync(project));
  const stale = read();
  assert.equal(stale.report.links[0].evidence[0].status, "stale");
  assert.deepEqual(stale.report.links[0].evidence[0].metrics, []);
  assert.doesNotMatch(stale.markdown.content, /-42 dBm/);
  assert.equal(digest(readFileSync(project)), changed);
  console.log(
    "PTP handoff smoke passed: persisted scalar evidence, exact JSON/Markdown, CLI and MCP parity, stale withholding, no project mutation.",
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
