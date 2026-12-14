import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/runner.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

let directory: string;
let stdout: string[];
const unref = vi.fn();
const spawnMock = vi.mocked(spawn);

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio-open-"));
  stdout = [];
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  spawnMock.mockReset().mockReturnValue({
    unref,
    once: (event: string, listener: () => void) => {
      if (event === "spawn") listener();
    },
  } as never);
  unref.mockReset();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe.sequential("top-level open command", () => {
  it("publishes a read-only positional contract distinct from project open", async () => {
    expect(await runCli(["open", "--help", "--json"])).toBe(0);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      data: {
        contract: {
          name: "open",
          mutation: false,
          positional_fields: ["file"],
          input_fields: [],
        },
      },
    });
  });

  it.each([
    ["darwin", "open", (path: string) => [path]],
    ["win32", "cmd", (path: string) => ["/c", "start", "", path]],
    ["linux", "xdg-open", (path: string) => [path]],
  ] as const)("hands an absolute project path to the %s OS handler", async (platform, command, args) => {
    const project = join(directory, "live follow.rfstudio");
    await writeFile(project, "{}", "utf8");
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);

    expect(await runCli(["open", project, "--json"])).toBe(0);

    expect(spawnMock).toHaveBeenCalledWith(command, args(project), {
      detached: true,
      stdio: "ignore",
    });
    expect(unref).toHaveBeenCalledOnce();
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      ok: true,
      command: "open",
      data: { opened: project },
    });
  });

  it("fails clearly without launching when the file is missing or has another final extension", async () => {
    const missing = join(directory, "missing.rfstudio");
    expect(await runCli(["open", missing, "--json"])).toBe(4);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      error: { code: "not_found", message: expect.stringContaining("does not exist") },
    });

    stdout.length = 0;
    const wrongExtension = join(directory, "plan.rfstudio.json");
    await writeFile(wrongExtension, "{}", "utf8");
    expect(await runCli(["open", wrongExtension, "--json"])).toBe(3);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      error: {
        code: "validation_failed",
        message: expect.stringContaining("final extension .rfstudio"),
      },
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
