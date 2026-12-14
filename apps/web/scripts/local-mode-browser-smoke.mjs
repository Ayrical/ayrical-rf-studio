/**
 * Local-mode qualification of the built web app (#542): a plain static host, no /api, no account.
 *
 *   pnpm --filter @ayrical-rf/web build
 *   pnpm --filter @ayrical-rf/cli build                  # optional: cross-checks files with the CLI
 *   pnpm --filter @ayrical-rf/web test:local-mode-browser
 *
 * By default the script serves apps/web/dist itself the way a static host with an SPA fallback
 * does: every path that is not an asset, /api/v1/instance included, answers 200 with index.html.
 * Set LOCAL_SMOKE_ORIGIN to drive an external static server instead (for example
 * `npx serve -s apps/web/dist`). Set CHROME_PATH to use an installed browser, and
 * LOCAL_SMOKE_FALLBACK_BROWSER=webkit or firefox to run the no-File-System-Access case in that
 * engine (after `pnpm --filter @ayrical-rf/server exec playwright install webkit firefox`).
 *
 * Network: acquiring the link profile calls the public USGS EPQS service. Without network access
 * that step fails, and the script says so.
 *
 * File System Access pickers are native dialogs that automation cannot drive, so the script
 * replaces only the two picker functions with ones that return real handles from the origin
 * private file system. Everything after the picker (permission query, createWritable, write,
 * close, read back, storing the handle in IndexedDB) is the browser's own implementation. A second
 * browser context removes the pickers entirely to exercise the download / file-input fallback that
 * Safari and Firefox use.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const cli = resolve(root, "apps/cli/dist/cli.js");
const playwright = createRequire(resolve(root, "apps/server/package.json"))("playwright");
const { chromium } = playwright;
/** Engine for the no-File-System-Access case: chromium (APIs removed), webkit or firefox. */
const fallbackEngine = process.env.LOCAL_SMOKE_FALLBACK_BROWSER ?? "chromium";
assert(["chromium", "webkit", "firefox"].includes(fallbackEngine));
await readFile(resolve(dist, "index.html"));
await mkdir(resolve(root, ".artifacts"), { recursive: true });
const artifact = await mkdtemp(resolve(root, ".artifacts/local-mode-"));

const contentTypes = {
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".md": "text/markdown",
};
let server;
let origin = process.env.LOCAL_SMOKE_ORIGIN?.replace(/\/$/, "");
if (!origin) {
  server = createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const candidate = resolve(dist, `.${path}`);
    const asset =
      candidate.startsWith(`${dist}/`) && extname(candidate) !== "" && existsSync(candidate);
    const file = asset ? candidate : resolve(dist, "index.html");
    response.setHeader("content-type", contentTypes[extname(file)] ?? "application/octet-stream");
    response.end(await readFile(file));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
}

const gitHead = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout;
const gitDirty = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
const evidence = {
  kind: "built-web-local-mode",
  origin,
  staticServer: server ? "in-script SPA fallback" : "external (LOCAL_SMOKE_ORIGIN)",
  nodeVersion: process.version,
  gitHead: gitHead.trim(),
  gitDirty: gitDirty.stdout.trim().length > 0,
  browserVersion: undefined,
  cases: [],
  sameOriginRequests: [],
  externalOrigins: {},
  errors: [],
  consoleErrors: [],
};
const save = () => writeFile(resolve(artifact, "evidence.json"), JSON.stringify(evidence, null, 2));
async function step(name, run) {
  console.log(`START ${name}`);
  try {
    await run();
  } catch (error) {
    evidence.failed = {
      step: name,
      message: error instanceof Error ? error.message : String(error),
    };
    await save();
    throw error;
  }
  evidence.cases.push(name);
  console.log(`PASS  ${name}`);
  await save();
}
function runCli(args) {
  const run = spawnSync(process.execPath, [cli, ...args, "--json"], { encoding: "utf8" });
  const output = JSON.parse(run.stdout || "{}");
  assert.equal(run.status, 0, `rf-studio ${args.join(" ")}: ${run.stdout}${run.stderr}`);
  return output;
}

const PROJECT = "Smoke ridge";
const FILE = `${PROJECT}.rfstudio`;

function watch(page) {
  page.on("pageerror", (error) => evidence.errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") evidence.consoleErrors.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin) {
      const isAsset =
        url.pathname.startsWith("/assets/") ||
        url.pathname.startsWith("/legal/") ||
        url.pathname === "/" ||
        /^\/app(\/|$)/.test(url.pathname) ||
        url.pathname === "/sign-in" ||
        extname(url.pathname) !== "";
      if (!isAsset || request.method() !== "GET")
        evidence.sameOriginRequests.push(`${request.method()} ${url.pathname}`);
    } else if (url.protocol.startsWith("http"))
      evidence.externalOrigins[url.origin] = (evidence.externalOrigins[url.origin] ?? 0) + 1;
  });
}

/** Real OPFS handles behind the two picker functions; nothing else is replaced. */
function opfsPickers() {
  const file = async (name) =>
    (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async ({ suggestedName }) => file(suggestedName);
  window.showOpenFilePicker = async () => [await file(window.__smokeOpenName)];
}
function noFileSystemAccess() {
  delete window.showOpenFilePicker;
  delete window.showSaveFilePicker;
  delete Window.prototype.showOpenFilePicker;
  delete Window.prototype.showSaveFilePicker;
}

let browser;
let fallbackBrowser;
try {
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  evidence.browserVersion = browser.version();
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.addInitScript(opfsPickers);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  watch(page);
  const status = () => page.getByRole("banner").getByRole("status").first();
  const readSavedFile = (name) =>
    page.evaluate(
      async (fileName) =>
        (
          await (await (await navigator.storage.getDirectory()).getFileHandle(fileName)).getFile()
        ).text(),
      name,
    );

  await step("Static host runs local mode: no sign-in, local indicator", async () => {
    await page.goto(`${origin}/`);
    await page.getByRole("link", { name: "Open Studio" }).first().click();
    await page.waitForURL(`${origin}/app`);
    await page.getByRole("heading", { name: "Projects", level: 1 }).waitFor();
    await page.getByText("Local — files stay on this device").first().waitFor();
    assert.equal(await page.getByRole("link", { name: /Sign in/ }).count(), 0);
    await page.goto(`${origin}/sign-in`);
    await page.waitForURL(`${origin}/app`);
  });

  await step("Create a project with no account", async () => {
    await page.getByRole("button", { name: "New project" }).first().click();
    await page.getByLabel("Project name", { exact: true }).fill(PROJECT);
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await page.waitForURL(/\/app\/local\//);
    await status().filter({ hasText: "Not saved to a file" }).waitFor();
  });

  for (const [name, coordinates] of [
    ["Lookout", "39.7000 N, 105.5000 W"],
    ["Ridge", "39.7120 N, 105.4720 W"],
  ])
    await step(`Add site ${name}`, async () => {
      await page.getByRole("button", { name: "Add network object", exact: true }).click();
      await page.getByLabel("Site name", { exact: true }).fill(name);
      await page.getByLabel("Coordinates", { exact: true }).fill(coordinates);
      await page.getByRole("button", { name: "Create site", exact: true }).click();
      await page.getByText(name, { exact: true }).first().waitFor();
    });

  await step("Plan an RF link between the two sites", async () => {
    await page.getByRole("button", { name: "Add network object", exact: true }).click();
    const editor = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("button", { name: "Close topology editor", exact: true }) });
    await editor.getByRole("button", { name: /^RF links/ }).click();
    await page.getByLabel("Link name", { exact: true }).fill("Lookout ↔ Ridge");
    await page
      .getByRole("group", { name: "A", exact: true })
      .getByLabel("Site", { exact: true })
      .selectOption({ label: "Lookout" });
    await page
      .getByRole("group", { name: "B", exact: true })
      .getByLabel("Site", { exact: true })
      .selectOption({ label: "Ridge" });
    for (const label of ["A", "B"])
      await page
        .getByRole("group", { name: label, exact: true })
        .getByLabel(/Antenna height AGL/)
        .fill("30");
    await page.getByLabel("Center frequency (MHz)", { exact: true }).fill("5800");
    await page.getByLabel("Channel width (MHz)", { exact: true }).fill("40");
    await page.getByRole("button", { name: "Create RF link", exact: true }).click();
    await status().filter({ hasText: "Not saved to a file" }).waitFor();
  });

  await step("Acquire the link profile from USGS EPQS in the browser", async () => {
    const link = page
      .getByRole("treeitem")
      .filter({ has: page.getByText("Lookout ↔ Ridge", { exact: true }) })
      .last();
    await link.click();
    if (await page.getByRole("button", { name: "Show profile", exact: true }).isVisible())
      await page.getByRole("button", { name: "Show profile", exact: true }).click();
    await page.getByRole("button", { name: "Acquire USGS", exact: true }).click();
    await page.getByRole("button", { name: "Run ITM", exact: true }).waitFor({ timeout: 120_000 });
    // The acquisition control returns once the profile is recorded.
    await page.getByRole("button", { name: "Acquire USGS", exact: true }).waitFor();
    assert((evidence.externalOrigins["https://epqs.nationalmap.gov"] ?? 0) > 0);
  });

  await step("Run NTIA ITM in WebAssembly and record the result", async () => {
    await page.getByRole("button", { name: "Run ITM", exact: true }).click();
    await page
      .getByText(/Recorded the browser ITM result with exact inputs/)
      .waitFor({ timeout: 60_000 });
    await page.screenshot({ path: resolve(artifact, "planner-itm.png"), fullPage: true });
  });

  let savedText;
  await step("Save to a .rfstudio file through the File System Access API", async () => {
    await page.getByRole("button", { name: "Save project", exact: true }).click();
    await status()
      .filter({ hasText: `Saved to ${FILE}` })
      .waitFor();
    savedText = await readSavedFile(FILE);
    await writeFile(resolve(artifact, FILE), savedText);
    const ledger = JSON.parse(savedText);
    assert.equal(ledger.format, "rfstudio.portable-project");
    const state = ledger.snapshots.at(-1).state;
    assert.deepEqual(state.sites.map(({ name }) => name).sort(), ["Lookout", "Ridge"]);
    assert.equal(state.rfLinks.length, 1);
    const terrain = state.rfDesigns
      .flatMap(({ references }) => references)
      .find(({ payload }) => payload?.profile?.providerId === "usgs-epqs");
    assert(terrain, "the saved file records the EPQS terrain profile");
    const itm = state.rfCalculations.find(({ model }) => model.id === "ntia-itm-point-to-point");
    assert.equal(typeof itm?.outputs?.basicTransmissionLossDb, "number");
    assert(itm.model.implementation.includes("WebAssembly"));
    evidence.itmLossDb = itm.outputs.basicTransmissionLossDb;
    evidence.savedRevision = ledger.transactions.length;
    evidence.terrainSamples = terrain.payload.profile.samples.length;
  });

  if (existsSync(cli))
    await step("The rf-studio CLI validates and reads the saved file", async () => {
      const path = resolve(artifact, FILE);
      const validated = runCli(["project", "validate", "-p", path]);
      evidence.cliValidate = validated.data;
      const sites = runCli(["site", "list", "-p", path]);
      assert.deepEqual(
        sites.data.sites.map(({ name }) => name).sort(),
        ["Lookout", "Ridge"],
        JSON.stringify(sites.data),
      );
    });
  else evidence.cliCrossCheck = "skipped: apps/cli/dist/cli.js is not built";

  await step("Reload keeps the working copy and its saved state", async () => {
    await page.reload();
    await status()
      .filter({ hasText: `Saved to ${FILE}` })
      .waitFor();
    await page.getByText("Lookout ↔ Ridge", { exact: true }).first().waitFor();
    await page.goto(`${origin}/app`);
    const row = page.getByRole("row").filter({ hasText: PROJECT });
    await row.getByText(`Saved to ${FILE}`).waitFor();
  });

  await step("Reopen the saved file as a new working copy", async () => {
    await page.evaluate((name) => {
      window.__smokeOpenName = name;
    }, FILE);
    await page.getByRole("button", { name: "Open file…" }).first().click();
    await page.waitForURL(/\/app\/local\//);
    await status()
      .filter({ hasText: `Saved to ${FILE}` })
      .waitFor();
    await page.getByText("Lookout ↔ Ridge", { exact: true }).first().waitFor();
    await page
      .getByText(/ITM loss: /)
      .first()
      .waitFor();
  });

  if (existsSync(cli))
    await step("A CLI edit to the same file is never overwritten by Save", async () => {
      // The CLI appends a site to the file on disk, then the browser edits its own copy.
      const path = resolve(artifact, FILE);
      runCli([
        "site",
        "create",
        "-p",
        path,
        "--actor-id",
        "cli-smoke",
        "--reason",
        "Add a site from the CLI",
        "--yes",
        "--input-json",
        JSON.stringify({
          site: {
            id: "site:cli",
            name: "From the CLI",
            location: { latitude: 39.705, longitude: -105.49 },
            tags: [],
          },
        }),
      ]);
      const cliText = await readFile(path, "utf8");
      await page.evaluate(
        async ([name, text]) => {
          const handle = await (await navigator.storage.getDirectory()).getFileHandle(name);
          const writable = await handle.createWritable();
          await writable.write(text);
          await writable.close();
        },
        [FILE, cliText],
      );
      await page.getByRole("button", { name: "Add network object", exact: true }).click();
      await page.getByLabel("Site name", { exact: true }).fill("From the browser");
      await page.getByLabel("Coordinates", { exact: true }).fill("39.7060 N, 105.4800 W");
      await page.getByRole("button", { name: "Create site", exact: true }).click();
      await status().filter({ hasText: "Unsaved changes" }).waitFor();
      await page.getByRole("button", { name: "Save project", exact: true }).click();
      await page
        .getByRole("alert")
        .filter({ hasText: /changed on disk/ })
        .first()
        .waitFor();
      assert.equal(await readSavedFile(FILE), cliText, "the CLI's file is untouched");
    });

  // Safari and Firefox: no File System Access API. Save downloads; Open uses a file input.
  fallbackBrowser =
    fallbackEngine === "chromium" ? browser : await playwright[fallbackEngine].launch();
  evidence.fallbackBrowser = `${fallbackEngine} ${fallbackBrowser.version()}`;
  const fallback = await fallbackBrowser.newContext({
    viewport: { width: 1400, height: 900 },
    acceptDownloads: true,
  });
  await fallback.addInitScript(noFileSystemAccess);
  const other = await fallback.newPage();
  other.setDefaultTimeout(20_000);
  watch(other);
  await step("Without File System Access: open via file input, save via download", async () => {
    await other.goto(`${origin}/app`);
    await other.getByRole("heading", { name: "Projects", level: 1 }).waitFor();
    await other.getByLabel("Open a project file").setInputFiles({
      name: FILE,
      mimeType: "application/json",
      buffer: Buffer.from(savedText),
    });
    await other.waitForURL(/\/app\/local\//);
    await other
      .getByRole("banner")
      .getByRole("status")
      .filter({ hasText: `Saved to ${FILE}` })
      .waitFor();
    await other.getByRole("button", { name: "Add network object", exact: true }).click();
    await other.getByLabel("Site name", { exact: true }).fill("Fallback site");
    await other.getByLabel("Coordinates", { exact: true }).fill("39.7080 N, 105.4900 W");
    await other.getByRole("button", { name: "Create site", exact: true }).click();
    await other
      .getByRole("banner")
      .getByRole("status")
      .filter({ hasText: "Unsaved changes" })
      .waitFor();
    const download = other.waitForEvent("download");
    await other.getByRole("button", { name: "Save project", exact: true }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), FILE);
    await file.saveAs(resolve(artifact, `fallback-${FILE}`));
    await other
      .getByRole("banner")
      .getByRole("status")
      .filter({ hasText: `Downloaded ${FILE}` })
      .waitFor();
    const ledger = JSON.parse(await readFile(resolve(artifact, `fallback-${FILE}`), "utf8"));
    assert(ledger.snapshots.at(-1).state.sites.some(({ name }) => name === "Fallback site"));
    if (existsSync(cli))
      runCli(["project", "validate", "-p", resolve(artifact, `fallback-${FILE}`)]);
  });

  await step("No request reached the origin beyond assets and server identification", async () => {
    const unexpected = evidence.sameOriginRequests.filter(
      (entry) => entry !== "GET /api/v1/instance",
    );
    assert.deepEqual(unexpected, []);
    assert(evidence.sameOriginRequests.includes("GET /api/v1/instance"));
    assert.deepEqual(evidence.errors, []);
  });
  console.log(`Local-mode browser smoke passed. Evidence: ${artifact}`);
} finally {
  await save();
  if (fallbackBrowser && fallbackBrowser !== browser) await fallbackBrowser.close();
  await browser?.close();
  server?.close();
}
