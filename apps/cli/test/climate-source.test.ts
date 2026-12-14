import { execFileSync } from "node:child_process";
import { mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readClimateSource } from "../src/climate-source.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
async function folder() {
  const path = await mkdtemp(join(tmpdir(), "climate-source-"));
  folders.push(path);
  return path;
}
const metadata = { source: { retrieved_at: "2026-09-04T00:00:00.000Z" } };

describe("explicit climate source files", () => {
  it("reads official-size rainfall files beyond the ordinary JSON limit without changing their bytes", async () => {
    const path = join(await folder(), "R001.TXT");
    const content = "1 ".repeat(14_100_000);
    await writeFile(path, content);
    expect(await readClimateSource(metadata, path)).toEqual({
      ...metadata.source,
      file_name: "R001.TXT",
      encoding: "utf8",
      content,
    });
  });
  it("rejects ambiguous content, directories, symlinks, oversized and invalid UTF-8 inputs", async () => {
    const dir = await folder();
    const path = join(dir, "LogK.csv");
    await writeFile(path, Buffer.from([0xff]));
    await expect(readClimateSource(metadata, path)).rejects.toThrow();
    await expect(readClimateSource({ source: { content: "x" } }, path)).rejects.toThrow(/both/);
    await expect(readClimateSource(metadata, dir)).rejects.toThrow(/regular/);
    await expect(readClimateSource(metadata, "-")).rejects.toThrow(/regular/);
    const link = join(dir, "link");
    await symlink(path, link);
    await expect(readClimateSource(metadata, link)).rejects.toThrow();
    if (process.platform !== "win32") {
      const fifo = join(dir, "fifo");
      execFileSync("mkfifo", [fifo]);
      await expect(readClimateSource(metadata, fifo)).rejects.toThrow(/regular/);
    }
    const file = await open(path, "w");
    await file.truncate(40 * 1024 * 1024 + 1);
    await file.close();
    await expect(readClimateSource(metadata, path)).rejects.toThrow(/40 MiB/);
  });
});
