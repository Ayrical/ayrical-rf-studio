import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArguments } from "../src/arguments.js";
import { COMMANDS } from "../src/commands.js";
import { commandContract } from "../src/contracts.js";
import { runCli } from "../src/runner.js";
import { terrainExtract } from "../src/terrain-extract.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio-geotiff-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
async function input(name = "geographic-deflate") {
  return {
    source: {
      format: "geotiff",
      encoding: "base64",
      name: "independent DEM fixture",
      content: (
        await readFile(
          new URL(`../../../packages/terrain-core/test/fixtures/${name}.tif`, import.meta.url),
        )
      ).toString("base64"),
      retrieved_at: "2026-09-04T00:00:00.000Z",
    },
    from: { longitude: -96.9995, latitude: 34.9995 },
    to: { longitude: -96.9965, latitude: 34.9995 },
    expected_vertical_crs: 5703,
    target_spacing_m: 100,
  };
}
function options(payload: object) {
  return parseArguments([
    "--input-json",
    JSON.stringify(payload),
    "--output",
    join(directory, "profile.json"),
  ]).options;
}

describe("terrain extract CLI", () => {
  it("writes a reusable verified package from actual compressed raster bytes and refuses overwrite", async () => {
    const configured = options(await input());
    const result = await terrainExtract(configured);
    if (!result.data) throw new Error("expected output file metadata");
    const parsed = parseTerrainProfilePackage(await readFile(result.data.output_path, "utf8"));
    expect(parsed.profile.samples.map((s) => s.elevationMeters)).toEqual([0, 1, 2, 3]);
    expect(result.data.complete).toBe(true);
    expect(result.data.source_sha256).toMatch(/^[a-f0-9]{64}$/);
    await expect(terrainExtract(configured)).rejects.toThrow(/exists/);
  });
  it("returns an explicitly incomplete inspectable package for voids", async () => {
    const payload = await input();
    payload.from.latitude = 34.9985;
    payload.to.latitude = 34.9985;
    const result = await terrainExtract(options(payload));
    expect(result.data).toMatchObject({ complete: false, missing_sample_count: 1 });
  });
  it("requires output and refuses noncanonical bytes, unsafe datum assumptions, and paths", async () => {
    await expect(terrainExtract(parseArguments([]).options)).rejects.toThrow(/output/);
    const payload = await input();
    payload.source.content += "\n";
    await expect(terrainExtract(options(payload))).rejects.toThrow(/base64/);
    await expect(terrainExtract(options(await input("nad83")))).rejects.toThrow(/WGS84/);
    await expect(
      terrainExtract(options({ ...(await input()), source: { path: "/tmp/dem.tif" } })),
    ).rejects.toThrow();
  });
  it("streams a raw package to stdout and rejects mixing it with JSON status", async () => {
    const configured = options(await input());
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const result = await terrainExtract({ ...configured, output: "-", json: false });
      expect(result.outputWritten).toBe(true);
      const content = String(write.mock.calls[0]?.[0]);
      expect(parseTerrainProfilePackage(content).profile.diagnostics.complete).toBe(true);
      await expect(terrainExtract({ ...configured, output: "-", json: true })).rejects.toThrow(
        /cannot be combined/,
      );
    } finally {
      write.mockRestore();
    }
  });
  it("rejects trailing filenames rather than ignoring a user's intended source", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      expect(
        await runCli([
          "terrain",
          "extract",
          "unread-file.tif",
          "--input-json",
          JSON.stringify(await input()),
          "--output",
          join(directory, "unexpected.json"),
          "--json",
        ]),
      ).toBe(2);
      expect(JSON.stringify(stdout.mock.calls)).toContain("Unexpected positional");
      await expect(readFile(join(directory, "unexpected.json"))).rejects.toThrow();
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });
  it("publishes source bytes, explicit datum, endpoints and required output in machine-readable help", () => {
    const definition = COMMANDS.find(
      (command) => command.kind === "builtin" && command.handler === "terrain-extract",
    );
    if (!definition) throw new Error("terrain extract command missing");
    const help = commandContract(definition);
    expect(help.input_fields).toEqual(
      expect.arrayContaining(["source", "expected_vertical_crs", "from", "to"]),
    );
    expect(help.options.find((o) => o.name === "output")?.requirement).toBe("required");
  });
});
