/** Built-artifact PMP smoke, synthetic inputs only; no provider or external model calls. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "apps/cli/dist/cli.js");
const fixture = JSON.parse(
  readFileSync(join(root, "packages/rf-project/test/fixtures/pmp-reference-v1.json"), "utf8"),
);
const directory = mkdtempSync(join(tmpdir(), "rfstudio PMP smoke Ω "));
const project = join(directory, "Sector review.rfstudio");
function run(args) {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(
    result.status,
    0,
    `${args.slice(0, 3).join(" ")}: ${result.stderr}\n${result.stdout}`,
  );
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, true, JSON.stringify(value));
  return value.data;
}
function write(args, input, key, revision) {
  return run([
    ...args,
    "--project",
    project,
    "--input-json",
    JSON.stringify(input),
    "--actor-id",
    "pmp-smoke",
    "--actor-type",
    "agent",
    "--reason",
    "Verify explicit synthetic PMP evidence",
    "--idempotency-key",
    key,
    "--expected-revision",
    String(revision),
    "--yes",
  ]);
}
async function mcpRead() {
  const child = spawn(
    process.execPath,
    [cli, "mcp", "--project", project, "--actor-id", "pmp-smoke-reader", "--read-only"],
    { cwd: directory, stdio: ["pipe", "pipe", "pipe"] },
  );
  const responses = new Map();
  let outputBytes = 0;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    outputBytes += Buffer.byteLength(line);
    if (outputBytes > 4 * 1024 * 1024) {
      child.kill();
      return;
    }
    const message = JSON.parse(line);
    const pending = responses.get(message.id);
    if (pending) {
      responses.delete(message.id);
      pending(message);
    }
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    if (stderr.length > 65536) child.kill();
  });
  const request = (id, method, params) =>
    new Promise((resolveMessage, reject) => {
      const timeout = setTimeout(() => {
        responses.delete(id);
        child.kill();
        reject(new Error(`MCP ${method} timed out: ${stderr}`));
      }, 15000);
      responses.set(id, (message) => {
        clearTimeout(timeout);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolveMessage(message.result);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "pmp-built-smoke", version: "1" },
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    const listed = await request(2, "tools/list", {});
    assert(listed.tools.some((tool) => tool.name === "get_pmp_evaluation"));
    assert(!listed.tools.some((tool) => tool.name === "evaluate_pmp_sector"));
    const result = await request(3, "tools/call", {
      name: "get_pmp_evaluation",
      arguments: { evaluation_id: "evaluation-1" },
    });
    assert(!result.isError, JSON.stringify(result));
    assert.equal(result.structuredContent.evaluation.outputs.aggregate.throughputMbps, 60);
  } finally {
    lines.close();
    child.stdin.end();
    await new Promise((done) => {
      const timer = setTimeout(() => {
        child.kill();
        done();
      }, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
    });
  }
}
try {
  const contract = run(["rf", "pmp", "evaluate", "--help"]).contract;
  assert.equal(contract.mutation, true);
  assert(contract.input_fields.includes("inputs"));
  run([
    "project",
    "create",
    project,
    "--id",
    "pmp-smoke",
    "--name",
    "PMP smoke",
    "--actor-id",
    "owner",
    "--actor-type",
    "human",
  ]);
  let revision = 0;
  for (const terminal of [fixture.sector.ap, ...fixture.subscribers.map((s) => s.terminal)]) {
    write(
      ["site", "create"],
      {
        site: {
          id: terminal.siteId,
          scenarioId: "baseline",
          name: terminal.siteId,
          location: { latitude: terminal.latitude, longitude: terminal.longitude },
          groundElevationM: terminal.groundElevationM,
          tags: [],
        },
      },
      `site-${revision}`,
      revision++,
    );
  }
  const input = { evaluation_id: "evaluation-1", scenario_ref: "baseline", inputs: fixture };
  write(["rf", "pmp", "evaluate"], input, "evaluate-1", revision);
  write(["rf", "pmp", "evaluate"], input, "evaluate-1", revision++);
  const evaluation = run(["rf", "pmp", "get", "evaluation-1", "--project", project]);
  assert.equal(evaluation.current, true);
  assert.equal(evaluation.evaluation.outputs.aggregate.throughputMbps, 60);
  const portable = JSON.parse(readFileSync(project, "utf8"));
  assert.equal(portable.formatVersion, 7);
  assert.equal(portable.snapshots.at(-1).state.pmpEvaluations.length, 1);
  run(["project", "validate", "--project", project]);
  await mcpRead();
  const transactionId = portable.transactions.at(-1).id;
  run([
    "history",
    "undo",
    transactionId,
    "--project",
    project,
    "--actor-id",
    "pmp-smoke",
    "--actor-type",
    "agent",
    "--reason",
    "Verify PMP audit reversal",
    "--idempotency-key",
    "undo-pmp",
    "--expected-revision",
    String(revision),
    "--yes",
  ]);
  assert.equal(run(["rf", "pmp", "list", "--project", project]).evaluations.length, 0);
  run(["project", "validate", "--project", project]);
  console.log(
    "PASS built CLI + MCP: discover, create sites, audited/idempotent PMP, 60 Mbps reference, format7 reopen, scoped read-only MCP and undo.",
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
