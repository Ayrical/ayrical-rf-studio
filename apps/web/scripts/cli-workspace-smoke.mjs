import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const { chromium } = createRequire(join(root, "apps/server/package.json"))("playwright");
const cli = join(root, "apps/cli/dist/cli.js");
const dir = await mkdtemp(join(tmpdir(), "rf-workspace-test-"));
const file = join(dir, "ridge.rfstudio");
function run(...args) {
  return JSON.parse(execFileSync(process.execPath, [cli, ...args, "--json"], { encoding: "utf8" }))
    .data;
}
function addSite(id, name, latitude, longitude) {
  const site = {
    id,
    scenarioId: "baseline",
    name,
    location: { latitude, longitude },
    structureHeightM: 30,
  };
  run(
    "site",
    "create",
    "-p",
    file,
    "--actor-id",
    "cli-test",
    "--yes",
    "--reason",
    "Synthetic workspace test",
    "--input-json",
    JSON.stringify({ site }),
  );
}

const splat = process.argv.slice(2);
let child;
let browser;
try {
  run(
    "project",
    "create",
    file,
    "--id",
    "ridge",
    "--name",
    "Synthetic ridge",
    "--actor-id",
    "cli-test",
  );
  addSite("west", "West", 39.7, -105.5);
  child = spawn(process.execPath, [cli, "serve", file, "--json", ...splat], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const { value } = await lines[Symbol.asyncIterator]().next();
  assert(value, "No workspace URL");
  const { url } = JSON.parse(value).data;
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(url);
  await page.getByText("West", { exact: true }).first().waitFor();
  assert.equal(new URL(page.url()).hash, "");
  addSite("east", "East", 39.752, -105.372);
  await page.getByText("East", { exact: true }).first().waitFor();
  console.log("Browser picked up CLI edit");
  if (splat.length) {
    const { pathLossDb } = run(
      "rf",
      "splat",
      "-p",
      file,
      ...splat,
      "--input-json",
      JSON.stringify({
        fromSiteId: "west",
        toSiteId: "east",
        model: "itm",
        txHeightM: 30,
        rxHeightM: 30,
        frequencyMhz: 5800,
      }),
    );
    await page.getByRole("button", { name: "SPLAT!", exact: true }).click();
    for (const [label, v] of [
      ["Transmitter height (m AGL)", "30"],
      ["Receiver height (m AGL)", "30"],
      ["Frequency (MHz)", "5800"],
    ]) {
      await page.getByLabel(label, { exact: true }).fill(v);
    }
    await page.getByRole("combobox", { name: "Transmitter", exact: true }).selectOption("west");
    await page.getByRole("combobox", { name: "Receiver", exact: true }).selectOption("east");
    await page.getByRole("button", { name: "Run analysis" }).click();
    await page
      .getByText(`${pathLossDb.toFixed(2)} dB`, { exact: true })
      .waitFor({ timeout: 40000 });
    console.log("SPLAT! path loss agrees with CLI", pathLossDb, "dB");
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "Add network object", exact: true }).click();
  await page.getByLabel("Site name", { exact: true }).fill("Overlook");
  await page.getByLabel("Coordinates", { exact: true }).fill("39.7320 N, 105.4300 W");
  await page.getByRole("button", { name: "Create site", exact: true }).click();
  await page.getByText("Overlook", { exact: true }).first().waitFor();
  const sites = run("site", "list", "-p", file);
  assert.match(JSON.stringify(sites), /Overlook/);
  await page.reload();
  await page.getByText("Overlook", { exact: true }).first().waitFor();
  assert.deepEqual(failures, []);
  console.log("CLI read the browser edit and reload preserved it");
} finally {
  await browser?.close();
  child?.kill();
  await rm(dir, { recursive: true, force: true });
}
