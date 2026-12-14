import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type BoundedReadHandle, readAtMost, readBounded } from "../src/bounded-read.js";

const directories: string[] = [];

async function scratchFile(name: string, contents: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "rfstudio-bounded-read-"));
  directories.push(directory);
  const path = join(directory, name);
  await writeFile(path, contents, "utf8");
  return path;
}

/** Counts the bytes a caller asked the handle for, so "never over-allocates" is checkable. */
function countingHandle(handle: BoundedReadHandle): {
  handle: BoundedReadHandle;
  requestedBytes: () => number;
} {
  let requested = 0;
  return {
    handle: {
      read: ((buffer: Buffer, offset: number, length: number, position: number | null) => {
        requested += length;
        return handle.read(buffer, offset, length, position);
      }) as BoundedReadHandle["read"],
    },
    requestedBytes: () => requested,
  };
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("bounded reads", () => {
  it("returns the whole file when it fits the limit", async () => {
    const path = await scratchFile("small.json", "0123456789");
    const handle = await open(path, "r");
    try {
      expect((await readBounded(handle, 10, "Project file")).toString("utf8")).toBe("0123456789");
    } finally {
      await handle.close();
    }
  });

  it("rejects a file that grows past the limit after its size was observed", async () => {
    // The exact issue-14 hazard: stat says the file fits, and by the time the bytes are read it
    // no longer does. Trusting the stat would allocate the grown file in full before any check.
    const path = await scratchFile("growing.json", "small");
    const handle = await open(path, "r");
    try {
      const observed = await handle.stat();
      expect(observed.size).toBeLessThanOrEqual(64);

      await writeFile(path, "x".repeat(4096), "utf8");

      const counted = countingHandle(handle);
      await expect(readBounded(counted.handle, 64, "Project file")).rejects.toMatchObject({
        code: "validation_failed",
        message: "Project file exceeds the 64 byte limit",
      });
      // Bounded means bounded: at most limit + 1 bytes are ever requested, whatever the file did.
      expect(counted.requestedBytes()).toBeLessThanOrEqual(65);
    } finally {
      await handle.close();
    }
  });

  it("accepts a file exactly at the limit and rejects one byte more", async () => {
    const atLimit = await scratchFile("at-limit.json", "y".repeat(64));
    const overLimit = await scratchFile("over-limit.json", "y".repeat(65));

    const accepted = await open(atLimit, "r");
    try {
      expect((await readBounded(accepted, 64, "Project file")).byteLength).toBe(64);
    } finally {
      await accepted.close();
    }

    const rejected = await open(overLimit, "r");
    try {
      await expect(readBounded(rejected, 64, "Project file")).rejects.toThrow(
        /exceeds the 64 byte limit/,
      );
    } finally {
      await rejected.close();
    }
  });

  it("reads across chunk boundaries without losing or reordering bytes", async () => {
    // The read loop is the only place project bytes are assembled; a chunking bug here would
    // corrupt a large project silently rather than fail it.
    const contents = Array.from({ length: 200_000 }, (_, index) => String(index % 10)).join("");
    const path = await scratchFile("chunked.json", contents);
    const handle = await open(path, "r");
    try {
      const bytes = await readBounded(handle, contents.length, "Project file");
      expect(bytes.toString("utf8")).toBe(contents);
    } finally {
      await handle.close();
    }
  });

  it("reports an oversized read as absent when the caller must not treat it as an error", async () => {
    // Lock and reclaim markers larger than the cap were written by something else. The caller
    // needs "not mine", not an exception that would abort an otherwise healthy write.
    const path = await scratchFile("foreign.lock", "z".repeat(8192));
    const handle = await open(path, "r");
    try {
      expect(await readAtMost(handle, 4096)).toBeUndefined();
    } finally {
      await handle.close();
    }
  });

  it("refuses a limit that cannot bound anything", async () => {
    const path = await scratchFile("any.json", "{}");
    const handle = await open(path, "r");
    try {
      await expect(readAtMost(handle, 0)).rejects.toThrow(/positive safe integer/);
      await expect(readAtMost(handle, 1.5)).rejects.toThrow(/positive safe integer/);
    } finally {
      await handle.close();
    }
  });
});
