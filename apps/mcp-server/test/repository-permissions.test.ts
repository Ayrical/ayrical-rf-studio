import { constants } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  exportProjectJson,
} from "@ayrical-rf/project-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../cli/src/runner.js";
import { FileProjectRepository } from "../src/repository.js";
import { McpServiceError } from "../src/service-errors.js";
import { mapToolError } from "../src/tool-errors.js";

const failure = vi.hoisted(() => ({
  path: "",
  code: "",
  attempts: 0,
  operation: "open" as "open" | "rm" | "lstat",
  flags: undefined as string | number | undefined,
  afterReclaim: false,
  reclaimed: false,
}));

// Inject OS errors instead of chmod: Windows ACLs and root POSIX processes do not
// implement a portable permission-denied fixture.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      if (failure.operation === "lstat" && String(args[0]) === failure.path) {
        failure.attempts += 1;
        throw Object.assign(new Error(`${failure.code}: access denied, lstat '${failure.path}'`), {
          code: failure.code,
        });
      }
      return actual.lstat(...args);
    }) as typeof actual.lstat,
    open: (async (...args: Parameters<typeof actual.open>) => {
      if (
        failure.operation === "open" &&
        String(args[0]) === failure.path &&
        (failure.flags === undefined || args[1] === failure.flags) &&
        (!failure.afterReclaim || failure.reclaimed)
      ) {
        failure.attempts += 1;
        throw Object.assign(new Error(`${failure.code}: access denied, open '${failure.path}'`), {
          code: failure.code,
        });
      }
      return actual.open(...args);
    }) as typeof actual.open,
    rm: (async (...args: Parameters<typeof actual.rm>) => {
      if (failure.operation === "rm" && String(args[0]) === failure.path) {
        failure.attempts += 1;
        throw Object.assign(new Error(`${failure.code}: access denied, unlink '${failure.path}'`), {
          code: failure.code,
        });
      }
      await actual.rm(...args);
      if (String(args[0]) === failure.path) failure.reclaimed = true;
    }) as typeof actual.rm,
  };
});

const ledger = () =>
  createProjectLedger(
    createEmptyProject({
      projectId: "permissions",
      name: "Permission review",
      createdAt: "2026-09-07T12:00:00.000Z",
      actorId: "owner",
    }),
  );

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio-permissions-"));
});
afterEach(async () => {
  failure.path = "";
  failure.code = "";
  failure.attempts = 0;
  failure.operation = "open";
  failure.flags = undefined;
  failure.afterReclaim = false;
  failure.reclaimed = false;
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe.each(["EACCES", "EPERM"])("%s is an actionable permission failure", (code) => {
  describe.each(["linux", "win32"] as const)("on %s", (platform) => {
    it.each([
      "create",
      "save",
    ] as const)("%s stops before writing instead of inviting an endless lock retry", async (operation) => {
      const path = join(directory, "project.rfstudio");
      const original = exportProjectJson(ledger());
      const repository = new FileProjectRepository(path, { platform });
      if (operation === "save") await writeFile(path, original);
      const loaded = operation === "save" ? await repository.loadForUpdate() : undefined;
      failure.path = `${path}.lock`;
      failure.code = code;

      const error = await (loaded
        ? repository.save(loaded.ledger, 0, loaded.contentSha256)
        : repository.create(ledger())
      ).catch((caught: unknown) => caught);

      expect(mapToolError(error)).toMatchObject({
        code: "io_error",
        retryable: false,
        message: expect.stringContaining("Check file and parent-folder permissions"),
      });
      expect(failure.attempts).toBe(1);
      if (operation === "save") expect(await readFile(path, "utf8")).toBe(original);
      else await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("does not misreport a POSIX denied stale-lock reclaim as a busy writer", async () => {
    const path = join(directory, "project.rfstudio");
    const lockBytes = JSON.stringify({ token: "expired", expiresAt: 0 });
    await writeFile(`${path}.lock`, lockBytes);
    failure.path = `${path}.lock.reclaim`;
    failure.code = code;
    const error = await new FileProjectRepository(path, { platform: "linux" })
      .create(ledger())
      .catch((e: unknown) => e);
    expect(mapToolError(error)).toMatchObject({ code: "io_error", retryable: false });
    expect(await readFile(`${path}.lock`, "utf8")).toBe(lockBytes);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns the same non-retryable permission fix and I/O exit code to CLI agents", async () => {
    const path = join(directory, "project.rfstudio");
    failure.path = `${path}.lock`;
    failure.code = code;
    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    expect(await runCli(["project", "create", path, "--actor-id", "owner", "--json"])).toBe(8);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      ok: false,
      error: {
        code: "io_error",
        retryable: false,
        message: expect.stringContaining("Check file and parent-folder permissions"),
      },
    });
    expect(stderr).toEqual([]);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it("preserves uncertain committed outcomes even when the underlying failure was permission-related", () => {
  expect(
    mapToolError(
      new McpServiceError("commit_outcome_unknown", "EPERM after replacement; retry identical key"),
    ),
  ).toMatchObject({ code: "commit_outcome_unknown", retryable: true });
});

// Windows overloads permission errnos for files held open or pending deletion. A
// known lock is evidence for retryable contention; the same errno on POSIX is not.
describe.each(["EACCES", "EPERM"])("context-sensitive %s lock failures", (code) => {
  describe.each(["linux", "win32"] as const)("on %s", (platform) => {
    it.each([
      "lstat",
      "read",
    ] as const)("preserves observed-lock context when %s metadata is denied", async (stage) => {
      const path = join(directory, "project.rfstudio");
      const lockBytes = JSON.stringify({ token: "live", expiresAt: Date.now() + 60_000 });
      await writeFile(`${path}.lock`, lockBytes);
      failure.path = `${path}.lock`;
      failure.code = code;
      failure.operation = stage === "lstat" ? "lstat" : "open";
      failure.flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
      const error = await new FileProjectRepository(path, { platform })
        .create(ledger())
        .catch((caught: unknown) => caught);
      expect(mapToolError(error)).toMatchObject({
        code: platform === "win32" ? "lock_contention" : "io_error",
        retryable: platform === "win32",
      });
      expect(failure.attempts).toBe(1);
      expect(await readFile(`${path}.lock`, "utf8")).toBe(lockBytes);
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it.each([
    "linux",
    "win32",
  ] as const)("classifies a denied stale-lock unlink on %s", async (platform) => {
    const path = join(directory, "project.rfstudio");
    const lockBytes = JSON.stringify({ token: "expired", expiresAt: 0 });
    await writeFile(`${path}.lock`, lockBytes);
    failure.path = `${path}.lock`;
    failure.code = code;
    failure.operation = "rm";
    const repository = new FileProjectRepository(path, { platform, retryDelayMs: 1 });
    const error = await repository.create(ledger()).catch((caught: unknown) => caught);
    expect(mapToolError(error)).toMatchObject({
      code: platform === "win32" ? "lock_contention" : "io_error",
      retryable: platform === "win32",
    });
    expect(failure.attempts).toBe(1);
    expect(await readFile(`${path}.lock`, "utf8")).toBe(lockBytes);
    await expect(readFile(`${path}.lock.reclaim`)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });

    // Once the OS releases the handle, the same operation can safely succeed.
    failure.path = "";
    await repository.create(ledger());
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it.each([
    "linux",
    "win32",
  ] as const)("retains removed-lock context for the next wx denial on %s", async (platform) => {
    const path = join(directory, "project.rfstudio");
    await writeFile(`${path}.lock`, JSON.stringify({ token: "expired", expiresAt: 0 }));
    failure.path = `${path}.lock`;
    failure.code = code;
    failure.flags = "wx";
    failure.afterReclaim = true;
    const repository = new FileProjectRepository(path, { platform, retryDelayMs: 1 });
    const error = await repository.create(ledger()).catch((caught: unknown) => caught);
    expect(failure.reclaimed).toBe(true);
    expect(failure.attempts).toBe(1);
    expect(mapToolError(error)).toMatchObject({
      code: platform === "win32" ? "lock_contention" : "io_error",
      retryable: platform === "win32",
    });
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(`${path}.lock.reclaim`)).rejects.toMatchObject({ code: "ENOENT" });

    failure.path = "";
    await repository.create(ledger());
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });

  it("recognizes an existing Windows lock even when its first exclusive open returns a permission errno", async () => {
    const path = join(directory, "project.rfstudio");
    const lockBytes = JSON.stringify({ token: "live", expiresAt: Date.now() + 60_000 });
    await writeFile(`${path}.lock`, lockBytes);
    failure.path = `${path}.lock`;
    failure.code = code;
    failure.flags = "wx";
    const error = await new FileProjectRepository(path, { platform: "win32" })
      .create(ledger())
      .catch((caught: unknown) => caught);
    expect(mapToolError(error)).toMatchObject({ code: "lock_contention", retryable: true });
    expect(mapToolError(error).message).toContain("inspect permissions and processes or antivirus");
    expect(failure.attempts).toBe(1);
    expect(await readFile(`${path}.lock`, "utf8")).toBe(lockBytes);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps Windows reclaim-marker denials retryable after observing a stale lock", async () => {
    const path = join(directory, "project.rfstudio");
    const lockBytes = JSON.stringify({ token: "expired", expiresAt: 0 });
    await writeFile(`${path}.lock`, lockBytes);
    failure.path = `${path}.lock.reclaim`;
    failure.code = code;
    const error = await new FileProjectRepository(path, { platform: "win32" })
      .create(ledger())
      .catch((caught: unknown) => caught);
    expect(mapToolError(error)).toMatchObject({ code: "lock_contention", retryable: true });
    expect(failure.attempts).toBe(1);
    expect(await readFile(`${path}.lock`, "utf8")).toBe(lockBytes);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves an uncertain committed save when Windows lock cleanup also receives a permission errno", async () => {
    const path = join(directory, "project.rfstudio");
    const original = ledger();
    await writeFile(path, exportProjectJson(original));
    const next = commitTransaction(
      original,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            id: "site-after-save",
            scenarioId: "baseline",
            name: "Saved site",
            tags: [],
            location: { latitude: 35, longitude: -97 },
            provenance: {
              method: "manual",
              actorId: "owner",
              recordedAt: "2026-09-07T12:00:00.000Z",
            },
          },
        },
      ],
      {
        transactionId: "save-fixture",
        actorId: "owner",
        actorType: "human",
        occurredAt: "2026-09-07T12:00:00.000Z",
        expectedRevision: 0,
        reason: "Verify committed outcome",
      },
    );
    const repository = new FileProjectRepository(path, {
      platform: "win32",
      syncDirectory: async () => {
        failure.path = `${path}.lock`;
        failure.code = code;
        failure.operation = "rm";
        throw Object.assign(new Error("Permission denial after replacement"), { code });
      },
    });
    const loaded = await repository.loadForUpdate();
    const error = await repository
      .save(next, 0, loaded.contentSha256)
      .catch((caught: unknown) => caught);
    expect(mapToolError(error)).toMatchObject({ code: "commit_outcome_unknown", retryable: true });
    expect(failure.attempts).toBe(1);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
  });
});
