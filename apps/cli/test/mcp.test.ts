import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT } from "../src/output.js";
import { runCli } from "../src/runner.js";

let stdout: string[];

beforeEach(() => {
  stdout = [];
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function output() {
  return JSON.parse(stdout.join("")) as Record<string, unknown>;
}

describe("mcp command validation and discovery", () => {
  it("requires a project before starting the transport", async () => {
    expect(await runCli(["mcp", "--actor-id", "test", "--json"])).toBe(EXIT.usage);
    expect(output()).toMatchObject({
      ok: false,
      command: "mcp",
      error: { code: "usage_error", message: "--project is required" },
    });
  });

  it("requires an actor ID before starting the transport", async () => {
    expect(await runCli(["mcp", "--project", "/tmp/project.rfstudio", "--json"])).toBe(EXIT.usage);
    expect(output()).toMatchObject({
      ok: false,
      command: "mcp",
      error: {
        code: "usage_error",
        message: "--actor-id is required for audit attribution",
      },
    });
  });

  it("rejects unknown feature groups before starting the transport", async () => {
    expect(
      await runCli([
        "mcp",
        "--project",
        "/tmp/project.rfstudio",
        "--actor-id",
        "test",
        "--features",
        "bogus",
        "--json",
      ]),
    ).toBe(EXIT.usage);
    expect(output()).toMatchObject({
      ok: false,
      command: "mcp",
      error: { code: "usage_error", message: "Unknown feature groups: bogus" },
    });
  });

  it("publishes a well-formed read-only command contract and completion entry", async () => {
    expect(await runCli(["mcp", "--help", "--json"])).toBe(EXIT.success);
    expect(output()).toMatchObject({
      ok: true,
      command: "help",
      data: {
        usage: expect.stringContaining("Standard output is reserved exclusively"),
        contract: {
          name: "mcp",
          kind: "builtin",
          mutation: false,
          destructive: false,
          positional_id_field: null,
          positional_fields: [],
          input_fields: [],
          input_schema: null,
        },
      },
    });

    stdout.length = 0;
    expect(await runCli(["completion", "bash", "--json"])).toBe(EXIT.success);
    expect(output()).toMatchObject({ data: { content: expect.stringContaining("mcp") } });
  });
});
