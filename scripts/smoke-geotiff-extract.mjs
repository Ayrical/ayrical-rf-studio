import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "rfstudio-geotiff-smoke-"));
const cli = join(process.cwd(), "apps/cli/dist/cli.js");
function run(args, status = 0) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.equal(r.status, status, r.stdout + r.stderr);
  return r.stdout;
}
function input(name = "geographic-deflate", latitude = 34.9995) {
  const bytes = readFileSync(`packages/terrain-core/test/fixtures/${name}.tif`);
  return {
    source: {
      format: "geotiff",
      encoding: "base64",
      name,
      content: bytes.toString("base64"),
      retrieved_at: "2026-09-04T00:00:00.000Z",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    from: { longitude: -96.9995, latitude },
    to: { longitude: -96.9965, latitude },
    expected_vertical_crs: 5703,
    target_spacing_m: 100,
  };
}
try {
  const request = join(dir, "request.json"),
    output = join(dir, "profile.json");
  writeFileSync(request, JSON.stringify(input()));
  run(["terrain", "extract", "ignored.tif", "--input", request, "--output", output, "--json"], 2);
  const result = JSON.parse(
    run(["terrain", "extract", "--input", request, "--output", output, "--json"]),
  );
  assert.equal(result.data.complete, true);
  const pkg = JSON.parse(readFileSync(output, "utf8"));
  assert.deepEqual(
    pkg.profile.samples.map((s) => s.elevationMeters),
    [0, 1, 2, 3],
  );
  assert.deepEqual(
    pkg.profile.samples.map((s) => s.source.raster.column),
    [0, 1, 2, 3],
  );
  assert.equal(pkg.profile.samples[0].source.responseSha256, input().source.sha256);
  const raw = JSON.parse(run(["terrain", "extract", "--input", request, "--output", "-"]));
  assert.equal(raw.format, "rfstudio.terrain-profile");
  run(["terrain", "extract", "--input", request, "--output", output, "--json"], 5);
  writeFileSync(request, JSON.stringify(input("geographic-fractional-void", 34.9985)));
  const voidResult = JSON.parse(
    run(["terrain", "extract", "--input", request, "--output", join(dir, "void.json"), "--json"]),
  );
  assert.equal(voidResult.data.complete, false);
  assert.equal(voidResult.data.missing_sample_count, 1);
  writeFileSync(request, JSON.stringify(input("nad83")));
  const rejected = JSON.parse(
    run(["terrain", "extract", "--input", request, "--output", join(dir, "bad.json"), "--json"], 3),
  );
  assert.equal(rejected.ok, false);
  assert.match(JSON.stringify(rejected), /WGS84/);
  const project = join(dir, "project.json");
  run([
    "project",
    "create",
    "-p",
    project,
    "--id",
    "smoke",
    "--name",
    "Terrain smoke",
    "--actor-id",
    "test",
    "--json",
  ]);
  const analyzed = JSON.parse(
    run([
      "profile",
      "analyze",
      "-p",
      project,
      "--source",
      output,
      "--input-json",
      JSON.stringify({
        frequency_ghz: 6,
        transmitter_antenna_height_m_agl: 30,
        receiver_antenna_height_m_agl: 30,
        maximum_recommended_sample_spacing_m: 100,
      }),
      "--json",
    ]),
  );
  assert.equal(analyzed.ok, true);
  console.log(
    JSON.stringify({
      node: process.version,
      checks: [
        "trailing-argument-rejection",
        "compressed-raster-extraction",
        "pixel-and-byte-provenance",
        "raw-stdout",
        "overwrite-refusal",
        "voids-retained",
        "NAD83-rejected",
        "existing-profile-analysis",
      ],
      status: "passed",
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
