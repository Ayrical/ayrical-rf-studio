import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CLI_INPUT_BYTES,
  readBoundedBinary,
  readBoundedText,
  writeNewArtifact,
} from "../src/io.js";

/**
 * Seam on the window between observing an input file and reading its bytes, so the hazard can be
 * driven deterministically instead of raced.
 *
 * It deliberately hooks both ways an implementation can observe a path — a `stat` by path and an
 * `open` by path — so these tests describe the required behaviour rather than the current call
 * shape. A stat-then-readFile implementation fails them for the same reason it is unsafe.
 */
const seam = vi.hoisted(() => ({
  /** Reports this path's observed size as stale, exactly as a real stat does once the file grows. */
  staleSizePath: undefined as string | undefined,
  /** Runs once, right after the implementation first resolves the input path. */
  afterFirstObservation: undefined as (() => Promise<void>) | undefined,
  /** Bytes the reader asked the handle for, so "decided without being allocated" is checkable. */
  requestedBytes: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const observe = async () => {
    const hook = seam.afterFirstObservation;
    seam.afterFirstObservation = undefined;
    await hook?.();
  };
  return {
    ...actual,
    stat: (async (path: string) => {
      const stats = await actual.stat(path);
      await observe();
      return path === seam.staleSizePath ? staleSize() : stats;
    }) as unknown as typeof actual.stat,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      await observe();
      return String(args[0]) === seam.staleSizePath ? countedStaleSizeHandle(handle) : handle;
    }) as typeof actual.open,
  };
});

/** The size a `stat` reported before the file grew — small enough that an advisory check passes. */
function staleSize(): Stats {
  return { size: 16, isFile: () => true } as unknown as Stats;
}

/** A handle that reports the stale size and counts the bytes the reader asks it for. */
function countedStaleSizeHandle(handle: FileHandle): FileHandle {
  return {
    stat: async () => staleSize(),
    read: ((buffer: Buffer, offset: number, length: number, position: number | null) => {
      seam.requestedBytes += length;
      return handle.read(buffer, offset, length, position);
    }) as FileHandle["read"],
    close: () => handle.close(),
  } as unknown as FileHandle;
}

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio cli artifact Ω "));
});

afterEach(async () => {
  seam.staleSizePath = undefined;
  seam.afterFirstObservation = undefined;
  seam.requestedBytes = 0;
  await rm(directory, { recursive: true, force: true });
});

describe("bounded input reads", () => {
  it("reads a file at the limit and one byte under it, because a bound that rejects legitimate maximum-size input is a different bug", async () => {
    const atLimit = join(directory, "at limit.bin");
    const underLimit = join(directory, "under limit.bin");
    await writeFile(atLimit, Buffer.alloc(MAX_CLI_INPUT_BYTES, 0x61));
    await writeFile(underLimit, Buffer.alloc(MAX_CLI_INPUT_BYTES - 1, 0x62));

    expect((await readBoundedBinary(atLimit)).byteLength).toBe(MAX_CLI_INPUT_BYTES);
    expect((await readBoundedText(underLimit)).length).toBe(MAX_CLI_INPUT_BYTES - 1);
  });

  it("refuses a file one byte over the limit", async () => {
    const overLimit = join(directory, "over limit.bin");
    await writeFile(overLimit, Buffer.alloc(MAX_CLI_INPUT_BYTES + 1, 0x63));
    await expect(readBoundedBinary(overLimit)).rejects.toMatchObject({
      code: "validation_failed",
      exitCode: 3,
      message: `Input exceeds the ${MAX_CLI_INPUT_BYTES} byte limit`,
    });
  });

  it("refuses a file that grew past the limit after its size was observed, because an advisory bound on agent-supplied input is not a bound", async () => {
    // The observed size is stale whichever way the file was observed, so an implementation that
    // trusts it allocates the whole grown file. Only a bound applied to the bytes as they arrive
    // refuses this, which is the entire difference between a checked size and a bounded read.
    const grown = join(directory, "grown.bin");
    await writeFile(grown, Buffer.alloc(MAX_CLI_INPUT_BYTES + 1, 0x64));
    seam.staleSizePath = grown;

    // Summarised rather than asserted on directly: a regression resolves with the whole oversized
    // buffer, and letting the reporter serialise that turns a clear failure into an out-of-memory.
    const outcome = await readBoundedBinary(grown).then(
      (bytes) => `resolved with ${bytes.byteLength} bytes`,
      (error: unknown) => error,
    );
    expect(outcome).toMatchObject({
      code: "validation_failed",
      exitCode: 3,
      message: `Input exceeds the ${MAX_CLI_INPUT_BYTES} byte limit`,
    });
    // Decided, not allocated: one byte past the limit is all it takes to know the file is too big.
    expect(seam.requestedBytes).toBeGreaterThan(0);
    expect(seam.requestedBytes).toBeLessThanOrEqual(MAX_CLI_INPUT_BYTES + 1);
  });

  it("returns the bytes of the file it first resolved when the path is replaced straight afterwards, because a path resolved twice can name two different files", async () => {
    const input = join(directory, "payload.csv");
    const decoy = join(directory, "decoy.csv");
    await writeFile(input, "name,latitude,longitude\nOpened,34.7,-97.5\n", "utf8");
    await writeFile(decoy, "name,latitude,longitude\nSubstituted,0,0\n", "utf8");
    // Windows refuses to rename over a file that is still open, so there the handle defeats the
    // substitution before it happens; POSIX applies it and the handle defeats it afterwards. Either
    // way the read must return what was opened, so the swap is attempted rather than required.
    let substituted = false;
    seam.afterFirstObservation = async () => {
      substituted = await rename(decoy, input).then(
        () => true,
        () => false,
      );
    };

    await expect(readBoundedText(input)).resolves.toBe(
      "name,latitude,longitude\nOpened,34.7,-97.5\n",
    );
    // Keeps the assertion above meaningful where the swap can land: a rename that silently stopped
    // working would leave nothing for the read to have resisted.
    if (process.platform !== "win32") expect(substituted).toBe(true);
  });

  it.runIf(process.platform !== "win32")(
    "refuses a symlinked input path, because following it reads a file the operator never named",
    async () => {
      const target = join(directory, "target.csv");
      const linked = join(directory, "linked.csv");
      await writeFile(target, "name\nA\n", "utf8");
      await symlink(target, linked);

      await expect(readBoundedText(linked)).rejects.toMatchObject({
        code: "validation_failed",
        exitCode: 3,
        message: expect.stringContaining("symbolic link"),
      });
      await expect(readBoundedText(target)).resolves.toBe("name\nA\n");
    },
  );

  it("refuses a path that is not a regular file, because a directory or device has no bounded size to honour", async () => {
    const special = join(directory, "not-a-file");
    await mkdir(special);
    await expect(readBoundedText(special)).rejects.toMatchObject({
      code: "validation_failed",
      exitCode: 3,
      message: expect.stringContaining("not a regular file"),
    });
  });
});

describe("exclusive artifact output", () => {
  it("promotes complete content without retaining a temporary file", async () => {
    const output = join(directory, "Customer Report Ω.json");
    await expect(writeNewArtifact(output, '{"complete":true}\n')).resolves.toBe(output);
    await expect(readFile(output, "utf8")).resolves.toBe('{"complete":true}\n');
    await expect(readdir(directory)).resolves.toEqual(["Customer Report Ω.json"]);
  });

  it("preserves an existing artifact when exclusive promotion loses a collision", async () => {
    const output = join(directory, "existing.json");
    await writeFile(output, "original\n", "utf8");
    await expect(writeNewArtifact(output, "replacement\n")).rejects.toMatchObject({
      code: "dependency_conflict",
      exitCode: 5,
    });
    await expect(readFile(output, "utf8")).resolves.toBe("original\n");
    await expect(readdir(directory)).resolves.toEqual(["existing.json"]);
  });
});
