import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrapLocalOwner, startLocalServer, stopLocalServer } from "./local-server.mjs";
import { runTerrainSmoke } from "./planner-terrain-smoke.mjs";

// Explicit local integration gate: build web first; all identities and storage are disposable.
const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = resolve(cwd, "../..");
const { chromium } = createRequire(resolve(cwd, "package.json"))("playwright");
await mkdir(resolve(root, ".artifacts"), { recursive: true });
const artifact = await mkdtemp(resolve(root, ".artifacts/planner-"));
const storage = resolve(artifact, "local-state");
const listener = createServer();
await new Promise((r) => listener.listen(0, "127.0.0.1", r));
const port = listener.address().port;
await new Promise((r) => listener.close(r));
const origin = `http://127.0.0.1:${port}`;
const bootstrap = randomBytes(24).toString("hex");
const email = "planner-smoke@example.org",
  password = "Local-planner-smoke-473";
const gitHead = spawnSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).stdout.trim();
const gitStatus = spawnSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
  cwd: root,
  encoding: "utf8",
});
if (gitStatus.status !== 0) throw gitStatus.error ?? new Error(gitStatus.stderr);
const gitDirty = gitStatus.stdout.trim().length > 0;
const assets = resolve(root, "apps/web/dist/assets");
const buildAssets = {};
for (const file of (await readdir(assets)).filter((name) => /\.(js|wasm)$/.test(name)).sort())
  buildAssets[file] = createHash("sha256")
    .update(await readFile(resolve(assets, file)))
    .digest("hex");
const evidence = {
  origin,
  nodeVersion: process.version,
  gitHead,
  gitDirty,
  buildAssets,
  browserVersion: undefined,
  tests: [],
  errors: [],
  consoleErrors: [],
};
let browser, server, page;
async function expectVisible(locator) {
  await locator.waitFor({ state: "visible", timeout: 30000 });
}
async function saved() {
  await expectVisible(page.getByRole("status").filter({ hasText: /^Saved to cloud$/ }));
}
async function step(name, run) {
  console.log(`START ${name}`);
  await run();
  evidence.tests.push(name);
  console.log(`PASS ${name}`);
  await writeFile(resolve(artifact, "evidence.json"), JSON.stringify(evidence, null, 2));
}
try {
  server = await startLocalServer({ port, origin, dataDir: storage, bootstrapToken: bootstrap });
  // The bootstrapped owner holds the owner role in the organization the planner saves into.
  await bootstrapLocalOwner(origin, bootstrap, {
    email,
    name: "Planner smoke",
    password,
    organization: { name: "Planner smoke", slug: "planner-smoke" },
  });
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  evidence.browserVersion = browser.version();
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1100 },
    acceptDownloads: true,
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => evidence.errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") evidence.consoleErrors.push(m.text());
  });
  await step("Real browser authentication", async () => {
    await page.goto(`${origin}/sign-in?return_to=%2Fapp`);
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${origin}/app`);
  });
  async function api(path, method = "GET", data) {
    const response = await context.request.fetch(`${origin}${path}`, {
      method,
      headers: { Origin: origin },
      ...(data === undefined ? {} : { data }),
    });
    assert(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`);
    return response.json();
  }
  let projectId;
  await step("Create empty project in built planner", async () => {
    await page.reload();
    await page.getByRole("button", { name: "New project", exact: true }).first().click();
    await page.getByLabel("Project name", { exact: true }).fill("Browser planner parity");
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await page.waitForURL(/\/app\/projects\//);
    projectId = page.url().split("/").at(-1);
    await saved();
  });
  const header = () =>
    page
      .locator("header")
      .filter({ has: page.getByRole("button", { name: "Download project", exact: true }) });
  await step("Create site with server acknowledgement", async () => {
    await page.getByRole("button", { name: "Add network object", exact: true }).click();
    await page.getByLabel("Site name", { exact: true }).fill("Survey tower");
    await page.getByLabel("Coordinates", { exact: true }).fill("34.9995 N, 96.9995 W");
    await page.getByRole("button", { name: "Create site", exact: true }).click();
    await saved();
    await expectVisible(page.getByText("Survey tower", { exact: true }).first());
  });
  await step("Undo and redo preserve acknowledged topology", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await saved();
    await expectVisible(page.getByText("Survey tower", { exact: true }).first());
  });
  await step("Name a revision in audited history", async () => {
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByLabel("Revision name", { exact: true }).fill("Browser survey checkpoint");
    await page.getByRole("button", { name: "Name current", exact: true }).click();
    await saved();
    await expectVisible(page.getByText("Browser survey checkpoint", { exact: true }).first());
    await page.getByRole("button", { name: "Close history", exact: true }).click();
  });
  await step("Import real CSV through preview and cloud commit", async () => {
    await header().getByRole("button", { name: "Import", exact: true }).click();
    await page.getByLabel(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/).setInputFiles({
      name: "browser-sites.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("id,name,lat,lon\nfar,Far tower,34.9995,-96.9795\n"),
    });
    await page.getByRole("button", { name: "Preview mapped records", exact: true }).click();
    await page.getByRole("button", { name: "Apply sites", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Done", exact: true }).click();
  });
  await step("Create RF link in topology editor", async () => {
    await page.getByRole("button", { name: "Add network object", exact: true }).click();
    const editor = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("button", { name: "Close topology editor", exact: true }) });
    await editor.getByRole("button", { name: /^RF links/ }).click();
    await page.getByLabel("Link name", { exact: true }).fill("Browser RF path");
    await page
      .getByRole("group", { name: "A", exact: true })
      .getByLabel("Site", { exact: true })
      .selectOption({ label: "Survey tower" });
    await page
      .getByRole("group", { name: "B", exact: true })
      .getByLabel("Site", { exact: true })
      .selectOption({ label: "Far tower" });
    for (const label of ["A", "B"])
      await page
        .getByRole("group", { name: label, exact: true })
        .getByLabel(/Antenna height AGL/)
        .fill("40");
    await page.getByLabel("Center frequency (MHz)", { exact: true }).fill("5800");
    await page.getByLabel("Channel width (MHz)", { exact: true }).fill("40");
    await page.getByRole("button", { name: "Create RF link", exact: true }).click();
    await saved();
  });
  await step("Clone scenario and inspect comparison", async () => {
    await header().getByRole("button", { name: "Scenarios", exact: true }).click();
    await page.getByRole("button", { name: "Try an alternative", exact: true }).first().click();
    await saved();
    await page.getByRole("button", { name: "Review changes", exact: true }).last().click();
    await expectVisible(page.getByRole("tab", { name: /Compare/ }));
    await page.getByRole("button", { name: /Close scenarios/ }).click();
  });
  await step("Create and edit a device in the alternative", async () => {
    await page.getByRole("button", { name: "Add network object", exact: true }).click();
    let editor = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("button", { name: "Close topology editor", exact: true }) });
    await editor.getByRole("button", { name: /^Devices/ }).click();
    await page.getByLabel("Device name", { exact: true }).fill("Survey radio");
    await page.getByLabel("Site", { exact: true }).selectOption({ label: "Survey tower" });
    await page.getByRole("button", { name: "Create device", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Add network object", exact: true }).click();
    editor = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("button", { name: "Close topology editor", exact: true }) });
    await editor.getByRole("button", { name: /^Devices/ }).click();
    await editor.getByRole("button", { name: "Survey radio", exact: true }).click();
    await page.getByLabel("Device name", { exact: true }).fill("Survey radio revised");
    await page.getByRole("button", { name: "Save device", exact: true }).click();
    await saved();
  });
  await step("Review, approve and merge alternative with immutable history", async () => {
    await header().getByRole("button", { name: "Scenarios", exact: true }).click();
    await page.getByRole("button", { name: "Review changes", exact: true }).last().click();
    await page.getByRole("button", { name: "Review changes to apply", exact: true }).click();
    await page.getByRole("button", { name: "Ready for review", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Refresh change review", exact: true }).click();
    await page.getByRole("button", { name: "Approve alternative", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Refresh change review", exact: true }).click();
    await page.getByLabel(/I reviewed these changes and want to update/).check();
    await page.getByRole("button", { name: "Apply to Baseline", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Close scenarios", exact: true }).click();
    const head = await api(`/api/v1/projects/${projectId}/head`);
    const baseline = head.state.scenarios.find((s) => !s.baseScenarioId);
    assert(
      head.state.devices.some(
        (d) => d.scenarioId === baseline.id && d.name === "Survey radio revised",
      ),
    );
    assert.equal(head.state.scenarios.length, 2);
  });
  await step("Portable download and KML handoff from browser", async () => {
    let next = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download project", exact: true }).click();
    let download = await next;
    await download.saveAs(resolve(artifact, "project.rfstudio.json"));
    const portable = JSON.parse(await readFile(resolve(artifact, "project.rfstudio.json"), "utf8"));
    assert(portable);
    await header().getByRole("button", { name: "Export", exact: true }).click();
    next = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save KML", exact: true }).click();
    download = await next;
    await download.saveAs(resolve(artifact, "handoff.kml"));
    assert((await readFile(resolve(artifact, "handoff.kml"), "utf8")).includes("<kml"));
  });
  await step(
    "Lost commit response retains exact draft and reconciles without duplicate",
    async () => {
      await page.getByRole("button", { name: "History", exact: true }).click();
      await page.getByLabel("Revision name", { exact: true }).fill("Lost response checkpoint");
      const pattern = `**/api/v1/projects/${projectId}/commits`;
      let committed;
      await page.route(
        pattern,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          committed = route.request().postDataJSON();
          const response = await route.fetch();
          assert(response.ok());
          await route.abort("failed");
        },
        { times: 1 },
      );
      await page.getByRole("button", { name: "Name current", exact: true }).click();
      await expectVisible(page.getByText("Change awaiting confirmation", { exact: true }));
      await page.getByRole("button", { name: "Close history", exact: true }).click();
      await page.getByRole("button", { name: "Check cloud status", exact: true }).click();
      await saved();
      const history = await api(`/api/v1/projects/${projectId}/transactions?after=0&limit=100`);
      assert(committed);
      assert.equal(
        history.commits.filter((c) => c.transaction.id === committed.transaction.id).length,
        1,
      );
    },
  );
  await step("Reload replays canonical cloud history", async () => {
    await page.reload();
    await saved();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expectVisible(page.getByText("Lost response checkpoint", { exact: true }).first());
    await page.getByRole("button", { name: "Close history", exact: true }).click();
  });
  await step("Built browser imports binary LINKPlanner and exports native LPP", async () => {
    await header().getByRole("button", { name: "Import", exact: true }).click();
    await page
      .getByLabel(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/)
      .setInputFiles(
        resolve(root, "packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp"),
      );
    await page.getByRole("button", { name: "Apply sites", exact: true }).click();
    await saved();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await header().getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("radio", { name: /LINKPlanner LPP/ }).check();
    const next = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save LPP", exact: true }).click();
    const download = await next;
    await download.saveAs(resolve(artifact, "roundtrip.lpp"));
    assert.equal(
      (await readFile(resolve(artifact, "roundtrip.lpp"))).subarray(0, 3).toString(),
      "BZh",
    );
    await header().getByRole("button", { name: "Import", exact: true }).click();
    await page
      .getByLabel(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/)
      .setInputFiles(resolve(artifact, "roundtrip.lpp"));
    await expectVisible(page.getByRole("heading", { name: "Check the preview", exact: true }));
    await page
      .locator(".import-source-facts > div")
      .filter({ has: page.getByText("Sites", { exact: true }) })
      .locator("dd")
      .filter({ hasText: /^4$/ })
      .waitFor();
    assert.equal(
      await page
        .locator(".import-source-facts > div")
        .filter({ has: page.getByText("Links", { exact: true }) })
        .locator("dd")
        .textContent(),
      "1",
    );
    await page
      .getByRole("button", { name: "Cancel import and discard this draft", exact: true })
      .click();
  });
  await step("Browser server-blob terrain and RF round trip", () =>
    runTerrainSmoke({ page, context, origin, projectId, artifact, root }),
  );
  await page.screenshot({ path: resolve(artifact, "planner.png"), fullPage: true });
  await step("Mobile planner scrolls to terrain, runs ITM and saves a named revision", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Regional data", exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Regional data", exact: true }).click();
    const sources = page.getByRole("dialog", { name: "Terrain COG sources" });
    await expectVisible(sources.getByLabel("Choose COG file", { exact: true }));
    await sources.getByRole("button", { name: "Close", exact: true }).click();
    const runItm = page.getByRole("button", { name: "Run ITM", exact: true });
    await runItm.scrollIntoViewIfNeeded();
    assert(await page.locator(".studio").evaluate((element) => element.scrollTop > 0));
    const before = await api(`/api/v1/projects/${projectId}/head`);
    const accepted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url() === `${origin}/api/v1/projects/${projectId}/commits`,
    );
    await runItm.click();
    assert((await accepted).ok());
    await page.getByText(/Recorded the browser ITM result with exact inputs/).waitFor();
    await saved();
    const after = await api(`/api/v1/projects/${projectId}/head`);
    assert(after.revision > before.revision);
    assert.equal(
      after.state.rfCalculations
        .filter((entry) => entry.model.id === "ntia-itm-point-to-point")
        .at(-1).outputs.basicTransmissionLossDb,
      112.92768155212356,
    );
    await runItm.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(artifact, "planner-mobile-rf.png"), fullPage: true });
    const history = page.getByRole("button", { name: "History", exact: true });
    await history.scrollIntoViewIfNeeded();
    await history.click();
    await page.getByLabel("Revision name", { exact: true }).fill("Mobile RF verified");
    await page.getByRole("button", { name: "Name current", exact: true }).click();
    await saved();
    await expectVisible(page.getByText("Mobile RF verified", { exact: true }).first());
    await page.screenshot({
      path: resolve(artifact, "planner-mobile-history.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Close history", exact: true }).click();
    await history.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(artifact, "planner-mobile.png"), fullPage: true });
  });
  assert.deepEqual(evidence.errors, []);
  console.log(JSON.stringify({ artifact, tests: evidence.tests }, null, 2));
} catch (error) {
  evidence.errors.push(error.stack ?? String(error));
  if (page)
    await page
      .screenshot({ path: resolve(artifact, "failure.png"), fullPage: true })
      .catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(artifact, "evidence.json"), JSON.stringify(evidence, null, 2));
  await browser?.close();
  stopLocalServer(server);
  await rm(storage, { recursive: true, force: true });
  console.log(`Evidence: ${artifact}`);
}
