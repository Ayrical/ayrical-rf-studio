import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
export async function runTerrainSmoke({ page, origin, projectId, artifact, root }) {
  const evidence = { checks: [], rangeResponses: [] };
  const onResponse = async (response) => {
    if (response.status() === 206 && response.url().includes("/blobs/"))
      evidence.rangeResponses.push({
        status: 206,
        range: response.headers()["content-range"],
        etag: response.headers().etag,
      });
  };
  page.on("response", onResponse);
  const link = page
    .getByRole("treeitem")
    .filter({ has: page.getByText("Browser RF path", { exact: true }) })
    .last();
  await link.click();
  if (await page.getByRole("button", { name: "Show profile", exact: true }).isVisible())
    await page.getByRole("button", { name: "Show profile", exact: true }).click();
  await page.getByRole("button", { name: "Regional data", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Terrain COG sources" });
  await dialog.getByLabel(/Vertical CRS/).selectOption("5703");
  await dialog.getByLabel(/Surface classification/).selectOption("terrain");
  await dialog
    .getByLabel("Dataset release / user source-set label", { exact: true })
    .fill("independent-fixture-v1");
  await dialog
    .getByLabel("Choose COG file", { exact: true })
    .setInputFiles(join(root, "packages/terrain-core/test/fixtures/browser-cog.tif"));
  await dialog
    .getByRole("status")
    .filter({ hasText: "Source uploaded and digest-verified" })
    .waitFor({ timeout: 60000 });
  await page.screenshot({ path: join(artifact, "terrain-source-upload.png"), fullPage: true });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Acquire COG", exact: true }).click();
  await page.getByRole("button", { name: "Run ITM", exact: true }).waitFor({ timeout: 60000 });
  assert(evidence.rangeResponses.length > 0, "actual Worker must serve verified partial bytes");
  evidence.checks.push(
    "Browser source upload, digest readback, exact server blob range acquisition and terrain ledger reference",
  );
  await page.getByRole("button", { name: "Run ITM", exact: true }).click();
  await page
    .getByText(/Recorded the browser ITM result with exact inputs/)
    .waitFor({ timeout: 60000 });
  await page.screenshot({ path: join(artifact, "terrain-itm-result.png"), fullPage: true });
  const response = await page.request.get(
    `${origin}/api/v1/projects/${encodeURIComponent(projectId)}/head`,
  );
  assert(response.ok());
  const head = await response.json();
  const refs = head.state.rfDesigns
    .flatMap((d) => d.references)
    .filter((r) => r.payload?.profile?.cogEvidence);
  assert(refs.length > 0);
  const terrain = refs.at(-1).payload;
  assert.equal(terrain.profile.samples[0].elevationMeters, 1500);
  assert.equal(terrain.profile.samples.at(-1).elevationMeters, 1520);
  for (const sample of terrain.profile.samples)
    assert.equal(
      sample.elevationMeters,
      1500 + sample.source.raster.column + 100 * sample.source.raster.row,
    );
  const result = head.state.rfCalculations
    .filter((r) => r.model.id === "ntia-itm-point-to-point")
    .at(-1);
  assert(result);
  assert.equal(typeof result.outputs.basicTransmissionLossDb, "number");
  assert(result.model.implementation.includes("WebAssembly"));
  evidence.checks.push(
    "Built browser WebAssembly computes ITM and records exact inputs/results/provenance",
  );
  evidence.itmLossDb = result.outputs.basicTransmissionLossDb;
  evidence.samples = terrain.profile.samples.map((s) => s.elevationMeters);
  evidence.sourceSha256 = terrain.profile.cogEvidence.sources[0].sha256;
  evidence.bundleSha256 = terrain.profile.cogEvidence.sha256;
  const sourceSha = evidence.sourceSha256;
  let attemptedSourceFetch = false;
  await page.route(`**/blobs/${sourceSha}`, (route) => {
    attemptedSourceFetch = true;
    return route.abort();
  });
  await page.reload();
  const restoredLink = page
    .getByRole("treeitem")
    .filter({ has: page.getByText("Browser RF path", { exact: true }) })
    .last();
  await restoredLink.click();
  if (await page.getByRole("button", { name: "Show profile", exact: true }).isVisible())
    await page.getByRole("button", { name: "Show profile", exact: true }).click();
  await page.getByText(/Durable source bytes replayed and verified/).waitFor({ timeout: 60000 });
  assert.equal(attemptedSourceFetch, false);
  await page.getByRole("button", { name: "Run ITM", exact: true }).waitFor();
  evidence.checks.push(
    "Fresh document restores samples by replaying captured blob evidence with source raster blocked",
  );
  await page.screenshot({ path: join(artifact, "terrain-durable-replay.png"), fullPage: true });
  await page.unroute(`**/blobs/${sourceSha}`);
  page.off("response", onResponse);
  await writeFile(
    join(artifact, "terrain-evidence.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  return evidence;
}
