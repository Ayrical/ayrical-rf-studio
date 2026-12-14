import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEmptyProject,
  createProjectLedger,
  exportProjectJson,
} from "@ayrical-rf/project-core";
import { afterEach, describe, expect, it } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const NOW = "2026-07-22T12:00:00.000Z";
const DATASET_TOOLS = [
  "acquire_terrain_profile",
  "list_datasets",
  "discover_datasets",
  "download_dataset",
  "dataset_status",
  "dataset_inventory",
  "discard_dataset",
] as const;

interface JsonRpcFrame {
  jsonrpc: "2.0";
  id?: number;
  result?: {
    protocolVersion?: string;
    serverInfo?: { name?: string; version?: string };
    tools?: unknown[];
    [key: string]: unknown;
  };
  error?: Record<string, unknown>;
}

function projectJson(): string {
  return exportProjectJson(
    createProjectLedger(
      createEmptyProject({
        projectId: "cli-stdio-project",
        name: "CLI stdio integration project",
        createdAt: NOW,
        actorId: "fixture-owner",
      }),
    ),
    true,
  );
}

describe("built CLI stdio MCP integration", () => {
  const cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  it("initializes, lists tools over JSON-RPC-only stdout, and exits on disconnect", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-cli-mcp-stdio-"));
    const projectPath = join(directory, "customer plan.rfstudio.json");
    await writeFile(projectPath, projectJson(), { mode: 0o600 });
    cleanup.push(() => rm(directory, { recursive: true, force: true }));

    const child = spawn(
      process.execPath,
      [CLI_PATH, "mcp", "--project", projectPath, "--actor-id", "test", "--read-only"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const childCleanup = async () => stopChild(child);
    cleanup.push(childCleanup);

    const frames: JsonRpcFrame[] = [];
    const parseErrors: Error[] = [];
    const pending = new Map<
      number,
      { resolve: (frame: JsonRpcFrame) => void; reject: (error: Error) => void }
    >();
    let stdoutBuffer = "";
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const frame = JSON.parse(line) as JsonRpcFrame;
          frames.push(frame);
          if (frame.id !== undefined) {
            pending.get(frame.id)?.resolve(frame);
            pending.delete(frame.id);
          }
        } catch (error) {
          parseErrors.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
    child.once("error", (error) => {
      for (const request of pending.values()) request.reject(error);
      pending.clear();
    });
    child.once("exit", (code, signal) => {
      const error = new Error(
        `CLI MCP exited before responding (${String(code)}, ${String(signal)})`,
      );
      for (const request of pending.values()) request.reject(error);
      pending.clear();
    });

    const request = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<JsonRpcFrame>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const initialized = await request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "rfstudio-cli-stdio-test", version: "1.0.0" },
    });
    expect(initialized.error).toBeUndefined();
    expect(initialized.result).toMatchObject({
      protocolVersion: "2025-11-25",
      serverInfo: { name: "ayrical-rf-studio", version: "0.1.5" },
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`,
    );

    const tools = await request(2, "tools/list");
    expect(tools.error).toBeUndefined();
    const toolList = tools.result?.tools;
    expect(toolList).toEqual(expect.any(Array));
    expect(toolList?.length).toBeGreaterThan(0);
    const toolNames = (toolList as Array<{ name?: string }>).map(({ name }) => name);
    expect(toolNames).toEqual(expect.arrayContaining([...DATASET_TOOLS]));
    expect(toolNames).toEqual(expect.arrayContaining(["get_diagnostics", "validate_project"]));

    const diagnostics = await request(3, "tools/call", {
      name: "get_diagnostics",
      arguments: {},
    });
    expect(diagnostics.error).toBeUndefined();
    expect(diagnostics.result).toMatchObject({
      structuredContent: { ok: true, project: { valid: true } },
    });

    const validation = await request(4, "tools/call", {
      name: "validate_project",
      arguments: {},
    });
    expect(validation.error).toBeUndefined();
    expect(validation.result).toMatchObject({
      structuredContent: { valid: true, project: { id: "cli-stdio-project" } },
    });

    child.stdin.end();
    const exit = await waitForClose(child);
    cleanup.splice(cleanup.indexOf(childCleanup), 1);
    expect(exit).toEqual({ code: 0, signal: null });
    expect(stderr).toContain("Ayrical RF Studio MCP serving");
    expect(stdoutBuffer).toBe("");
    expect(parseErrors).toEqual([]);
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames.every((frame) => frame.jsonrpc === "2.0")).toBe(true);
  }, 30_000);

  it("ships datasets by default and removes the whole family when the feature is omitted", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-cli-mcp-features-"));
    const projectPath = join(directory, "customer plan.rfstudio.json");
    await writeFile(projectPath, projectJson(), { mode: 0o600 });
    try {
      const defaultTools = await listBuiltCliTools(projectPath);
      expect(defaultTools).toEqual(expect.arrayContaining([...DATASET_TOOLS]));

      const zeroEgressTools = await listBuiltCliTools(projectPath, [
        "--features",
        "projects,topology,rf",
      ]);
      expect(zeroEgressTools.filter((name) => DATASET_TOOLS.includes(name as never))).toEqual([]);
      // This is a separate built process, so fetch/helper spies cannot cross the boundary. The
      // library-level registration-guard test pins the zero-callback/no-egress invariant; this test
      // pins the shipped runner injection and feature parsing.
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("built CLI stdio MCP exit status", () => {
  it("reports a protocol error through the CLI exit code instead of swallowing it", async () => {
    // The MCP service reports failure after a malformed frame; the CLI-hosted server must not
    // launder that into the runner's default success status.
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-cli-mcp-status-"));
    const projectPath = join(directory, "plan.rfstudio.json");
    await writeFile(projectPath, projectJson(), { mode: 0o600 });
    try {
      const child = spawn(
        process.execPath,
        [CLI_PATH, "mcp", "--project", projectPath, "--actor-id", "test", "--read-only"],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let stderr = "";
      let stdout = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });
      await new Promise<void>((resolve) => {
        const check = () =>
          stderr.includes("Ayrical RF Studio MCP serving") ? resolve() : undefined;
        child.stderr.on("data", check);
      });
      child.stdin.write("this is not a JSON-RPC frame\n");
      await new Promise<void>((resolve) => {
        const check = () => (stderr.includes("protocol error") ? resolve() : undefined);
        child.stderr.on("data", check);
        check();
      });
      child.stdin.end();
      const exit = await waitForClose(child);
      expect(exit.code).toBe(1);
      expect(stdout).toBe("");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});

async function waitForClose(
  child: ChildProcessWithoutNullStreams,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await waitForClose(child);
}

async function listBuiltCliTools(
  projectPath: string,
  extraArguments: readonly string[] = [],
): Promise<string[]> {
  const child = spawn(
    process.execPath,
    [
      CLI_PATH,
      "mcp",
      "--project",
      projectPath,
      "--actor-id",
      "dataset-feature-test",
      "--read-only",
      ...extraArguments,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const pending = new Map<
    number,
    { resolve: (frame: JsonRpcFrame) => void; reject: (error: Error) => void }
  >();
  let stdoutBuffer = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split("\n");
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) {
      try {
        const frame = JSON.parse(line) as JsonRpcFrame;
        if (frame.id !== undefined) {
          pending.get(frame.id)?.resolve(frame);
          pending.delete(frame.id);
        }
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        for (const request of pending.values()) request.reject(failure);
        pending.clear();
      }
    }
  });
  const processFailure = (message: string) => {
    const error = new Error(message);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  child.once("error", (error) => processFailure(error.message));
  child.once("exit", (code, signal) =>
    processFailure(
      `CLI MCP exited before responding (${String(code)}, ${String(signal)}): ${stderr}`,
    ),
  );
  const request = (id: number, method: string, params: Record<string, unknown> = {}) =>
    new Promise<JsonRpcFrame>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    const initialized = await request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "dataset-feature-test", version: "1.0.0" },
    });
    if (initialized.error !== undefined) {
      throw new Error(`CLI MCP initialization failed: ${JSON.stringify(initialized.error)}`);
    }
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`,
    );
    const listed = await request(2, "tools/list");
    if (listed.error !== undefined) {
      throw new Error(`CLI MCP tool listing failed: ${JSON.stringify(listed.error)}`);
    }
    const tools = listed.result?.tools;
    if (!Array.isArray(tools)) throw new Error("CLI MCP tool listing returned no tool array");
    return tools.map((tool) => {
      if (typeof tool !== "object" || tool === null || !("name" in tool)) {
        throw new Error("CLI MCP returned a tool without a name");
      }
      return String(tool.name);
    });
  } finally {
    child.stdin.end();
    await waitForClose(child);
  }
}
