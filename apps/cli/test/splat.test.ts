import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSplat, SplatEngineError } from "../src/splat.js";

function project() {
  const createdAt = "2026-01-01T00:00:00.000Z";
  const state = createEmptyProject({
    projectId: "study",
    name: "Study",
    actorId: "human",
    createdAt,
  });
  for (const [id, latitude, longitude] of [
    ["a", 39.7, -105.5],
    ["b", 39.752, -105.372],
  ] as const) {
    state.sites.push({
      id,
      name: id,
      scenarioId: "baseline",
      location: { latitude, longitude },
      tags: [],
      provenance: { method: "manual", actorId: "human", recordedAt: createdAt },
    });
  }
  return createProjectLedger(state);
}

const request = {
  fromSiteId: "a",
  toSiteId: "b",
  frequencyMhz: 5800,
  txHeightM: 30,
  rxHeightM: 30,
  model: "itm",
};
const tileName = "39:40:105:106.sdf";
const header = "106\n39\n105\n40\n";

function terrain(ridge = false) {
  const row = ridge
    ? "100\n".repeat(500) + "450\n".repeat(30) + "100\n".repeat(670)
    : "100\n".repeat(1200);
  return header + row.repeat(1200);
}

describe("SPLAT! local path study", () => {
  let terrainDir: string;
  beforeEach(async () => {
    terrainDir = await mkdtemp(join(tmpdir(), "splat-fixture-"));
  });
  afterEach(async () => {
    await rm(terrainDir, { recursive: true, force: true });
  });

  it.each([
    { frequencyMhz: 0 },
    { frequencyMhz: 20001 },
    { rxHeightM: -1 },
    { txHeightM: 3001 },
    { model: "unknown" },
    { executable: "unused" },
  ])("rejects unsupported inputs %j", async (overrides) => {
    await expect(
      runSplat(project(), { ...request, ...overrides }, { terrainDir }),
    ).rejects.toThrow();
  });
  it("checks scenario and path length before starting the engine", async () => {
    await expect(
      runSplat(project(), { ...request, scenarioId: "other" }, { terrainDir }),
    ).rejects.toThrow(/scenario/);
    await expect(
      runSplat(project(), { ...request, toSiteId: "a" }, { terrainDir }),
    ).rejects.toThrow(/longer than 1 km/);
  });
  if (process.platform === "win32") return;

  it("names the required terrain instead of predicting over assumed sea level", async () => {
    await expect(runSplat(project(), request, { terrainDir })).rejects.toThrow(tileName);
  });

  it("reports a missing optional binary without substituting another model", async () => {
    await writeFile(join(terrainDir, tileName), terrain());
    await expect(
      runSplat(project(), request, { terrainDir, executable: join(terrainDir, "absent") }),
    ).rejects.toThrow(SplatEngineError);
  });

  it("rejects a truncated SDF before running the executable", async () => {
    await writeFile(join(terrainDir, tileName), `${header}100\n`);
    await expect(runSplat(project(), request, { terrainDir })).rejects.toThrow(
      /invalid SDF elevation/,
    );
  });

  async function fixture(report: string) {
    const executable = join(terrainDir, "mock splat");
    await writeFile(join(terrainDir, tileName), terrain());
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs = require("node:fs");
const assert = require("node:assert/strict");
assert.deepEqual(process.argv.slice(2),["-t","tx.qth","-r","rx.qth","-metric","-d",".","-olditm"]);
assert.equal(fs.readFileSync("tx.qth","utf8"),"TX\\n39.7000000000\\n105.5000000000\\n30 m\\n");
assert.equal(fs.readFileSync("tx.lrp","utf8").split("\\n")[3],"5800");
fs.writeFileSync("TX-to-RX.txt",${JSON.stringify(report)});
fs.writeFileSync(${JSON.stringify(join(terrainDir, "job"))},process.cwd());
console.log('Loading "${tileName}" into page 1... Done!');
`,
      { mode: 0o700 },
    );
    return { terrainDir, executable };
  }

  it("uses the requested model, preserves warnings and removes temporary files", async () => {
    const report =
      "SPLAT! v1.4.2 Path Analysis\nFree space path loss: 129.59 dB\nLongley-Rice path loss: 129.44 dB\nLongley-Rice model error number: 1\n";
    const result = await runSplat(project(), request, await fixture(report));
    expect(result).toMatchObject({
      model: "itm",
      pathLossDb: 129.44,
      report,
      provenance: {
        version: "1.4.2",
        revision: 0,
        tiles: [{ name: tileName, sha256: createHash("sha256").update(terrain()).digest("hex") }],
      },
    });
    expect(result.warnings).toHaveLength(1);
    expect(existsSync(await readFile(join(terrainDir, "job"), "utf8"))).toBe(false);
  });

  it.each([
    ["Free space path loss: 129.59 dB", "Invalid SPLAT!"],
    ["Longley-Rice path loss: 129.44 dB\nLongley-Rice model error number: 4", "model error 4"],
  ])("refuses invalid reports %s", async (summary, message) => {
    const options = await fixture(`SPLAT! v1.4.2 Path Analysis\n${summary}\n`);
    await expect(runSplat(project(), request, options)).rejects.toThrow(message);
    expect(existsSync(await readFile(join(terrainDir, "job"), "utf8"))).toBe(false);
  });

  const executable = process.env.RF_STUDIO_TEST_SPLAT;
  if (executable) {
    it.each([
      ["itm", 129.44, 236.07],
      ["itwom", 136, 190.27],
    ] as const)("matches standalone SPLAT! 1.4.2 %s over flat ground and a ridge", async (model, clearLoss, ridgeLoss) => {
      for (const ridge of [false, true]) {
        await writeFile(join(terrainDir, tileName), terrain(ridge));
        const result = await runSplat(project(), { ...request, model }, { terrainDir, executable });
        expect(result.pathLossDb).toBeCloseTo(ridge ? ridgeLoss : clearLoss, 1);
        expect(result.warnings).toEqual([]);
      }
    });
  }
});
