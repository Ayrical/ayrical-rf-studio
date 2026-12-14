import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerrainProfilePackage, USGS_EPQS_ENDPOINT } from "@ayrical-rf/terrain-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArguments } from "../src/arguments.js";
import { runCli, terrainAcquire } from "../src/runner.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio-terrain-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

function options(payload: object, output = join(directory, "profile.json")) {
  return parseArguments(["--input-json", JSON.stringify(payload), "--output", output]).options;
}
const request = {
  from: { latitude: 35, longitude: -97 },
  to: { latitude: 35.0001, longitude: -97 },
  target_spacing_m: 10,
  max_samples: 4,
};
const fetchOk = vi.fn(async (_input: string | URL, _init?: RequestInit) => ({
  ok: true,
  status: 200,
  text: async () =>
    JSON.stringify({
      value: 312.5,
      rasterId: 1,
      resolution: 10,
      attributes: { AcquisitionDate: "2025" },
    }),
}));
const terrainFetch = fetchOk as unknown as typeof fetch;

describe("terrain acquire builtin", () => {
  it("uses mocked fixed-endpoint fetch and writes a package that round-trips", async () => {
    const result = (await terrainAcquire(options(request), terrainFetch)) as {
      data: Record<string, unknown>;
    };
    const parsed = parseTerrainProfilePackage(
      await readFile(String(result.data.output_path), "utf8"),
    );
    expect(parsed.profile.samples).toHaveLength(3);
    expect(fetchOk).toHaveBeenCalledTimes(3);
    expect(String(fetchOk.mock.calls[0]?.[0]).startsWith(USGS_EPQS_ENDPOINT)).toBe(true);
  });
  it("refuses overwrite", async () => {
    const configured = options(request);
    await terrainAcquire(configured, terrainFetch);
    await expect(terrainAcquire(configured, terrainFetch)).rejects.toThrow(/exist/i);
  });
  it("enforces planning bounds and endpoint choice", async () => {
    await expect(
      terrainAcquire(options({ ...request, target_spacing_m: 9 }), terrainFetch),
    ).rejects.toThrow(/10 and 10000/);
    await expect(
      terrainAcquire(options({ ...request, from_site_id: "also" }), terrainFetch),
    ).rejects.toThrow(/Exactly one/);
  });
  it("propagates EPQS HTTP failures", async () => {
    const failed = vi.fn(async () => ({
      ok: false,
      status: 503,
      text: async () => "",
    })) as unknown as typeof fetch;
    await expect(terrainAcquire(options(request), failed)).rejects.toThrow(/HTTP 503/);
  });
  it("resolves both project site IDs", { timeout: 20_000 }, async () => {
    const project = join(directory, "sites.rfstudio.json");
    expect(
      await runCli([
        "project",
        "create",
        "-p",
        project,
        "--id",
        "terrain-sites",
        "--name",
        "Terrain sites",
        "--actor-id",
        "test",
      ]),
    ).toBe(0);
    for (const site of [
      { id: "a", latitude: 35, longitude: -97 },
      { id: "b", latitude: 35.0001, longitude: -97 },
    ]) {
      expect(
        await runCli([
          "site",
          "create",
          "-p",
          project,
          "--actor-id",
          "test",
          "--actor-type",
          "human",
          "--reason",
          "terrain fixture",
          "--yes",
          "--input-json",
          JSON.stringify({
            site: {
              id: site.id,
              scenarioId: "baseline",
              name: site.id,
              location: { latitude: site.latitude, longitude: site.longitude },
              tags: [],
            },
          }),
        ]),
      ).toBe(0);
    }
    const configured = parseArguments([
      "-p",
      project,
      "--output",
      join(directory, "sites-profile.json"),
      "--input-json",
      JSON.stringify({ from_site_id: "a", to_site_id: "b", target_spacing_m: 10, max_samples: 4 }),
    ]).options;
    await expect(terrainAcquire(configured, terrainFetch)).resolves.toMatchObject({
      data: { sample_count: 3 },
    });
  });
});
