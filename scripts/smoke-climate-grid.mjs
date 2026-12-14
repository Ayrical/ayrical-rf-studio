import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// User-supplied original files, in this order; copyrighted grids are never bundled.
const files = process.argv.slice(2);
assert.equal(
  files.length,
  4,
  "Usage: node scripts/smoke-climate-grid.mjs /path/LogK.csv /path/dN75.csv /path/R001.TXT /path/DN_50d00_v1.txt",
);
const cli = resolve("apps/cli/dist/cli.js");
const directory = mkdtempSync(join(tmpdir(), "rfstudio-climate-"));
const project = join(directory, "project.json");
function run(args, status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.status, status, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}
// Independently computed in Python decimal arithmetic from the official cells,
// using rectangular area weights 3/8,3/8,1/8,1/8. These are point results, not map data.
const cases = [
  ["p530-19-logk", 40.1875, -104.375, -5.180825],
  ["p530-19-dn75", 40.1875, -104.375, 13.71875],
  ["p837-8-r001", 40.15625, -104.4375, 24.979875],
  ["p453-14-dn1km-50", 40.3125, -103.875, -29.250975],
];
try {
  run([
    "project",
    "create",
    "-p",
    project,
    "--id",
    "climate",
    "--name",
    "Climate smoke",
    "--actor-id",
    "test",
    "--json",
  ]);
  const before = readFileSync(project);
  for (const [index, [dataset, latitude, longitude, expected]] of cases.entries()) {
    const args = [
      "climate",
      "lookup",
      "-p",
      project,
      "--source",
      resolve(files[index]),
      "--input-json",
      JSON.stringify({
        dataset,
        latitude,
        longitude,
        source: { retrieved_at: "2026-09-04T00:00:00.000Z" },
      }),
      "--json",
    ];
    const { data } = run(args);
    assert.equal(data.status, "calculated");
    assert.equal(data.lookup.source_verification, "matches-reviewed-ITU-file-sha256");
    assert.ok(Math.abs(data.lookup.value - expected) < 1e-10, JSON.stringify(data));
    assert.deepEqual(
      data.lookup.corners.map((c) => c.weight),
      [0.375, 0.375, 0.125, 0.125],
    );
    assert.equal(JSON.parse(data.input_provenance[0].notes).value, data.lookup.value);
    if (index === 0)
      assert.ok(
        Math.abs(data.model_inputs.geoclimatic_factor_worst_month_percent - 10 ** expected) < 1e-15,
      );
    if (index === 3) assert.deepEqual(data.model_inputs, {});
    run([...args.slice(0, 2), "ignored.csv", ...args.slice(2)], 2);
    console.log(`${dataset}: ${data.lookup.value} ${data.lookup.unit}; official SHA verified`);
  }
  assert.deepEqual(readFileSync(project), before);
  console.log("Official-file climate CLI smoke passed; project bytes unchanged.");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
