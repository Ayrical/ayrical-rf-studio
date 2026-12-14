import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Build web first. The authenticated planner boot is covered by apps/server/scripts/planner-browser-smoke.mjs.
// This focused proof qualifies real MapLibre workers, rendering and the attribution sanitizer.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = resolve(root, "apps/web");
const webRequire = createRequire(resolve(web, "package.json"));
const playwrightRequire = createRequire(
  process.env.RF_STUDIO_PLAYWRIGHT_PACKAGE ?? resolve(root, "apps/server/package.json"),
);
const { chromium } = playwrightRequire("playwright");
const { build } = await import(pathToFileURL(webRequire.resolve("vite")).href);
await mkdir(resolve(root, ".artifacts"), { recursive: true });
const artifact = await mkdtemp(resolve(root, ".artifacts/maplibre-browser-"));
const fixture = resolve(artifact, "fixture");
await mkdir(fixture);
const maplibreVersion = JSON.parse(
  await readFile(resolve(web, "node_modules/maplibre-gl/package.json"), "utf8"),
).version;
const evidence = { maplibreVersion, checks: [], errors: [], consoleErrors: [] };
let browser;
let server;
const workerObserver = `window.__workers=[]; const ActualWorker=window.Worker;
window.Worker=class extends ActualWorker { constructor(url,options) { super(url,options);
const item={url:String(url),type:options?.type,messages:0,requests:0,errors:[]}; window.__workers.push(item); this.proof=item;
this.addEventListener('message',()=>item.messages++); this.addEventListener('error',e=>item.errors.push(e.message)); }
postMessage(...args){this.proof.requests++;return super.postMessage(...args);} }; `;
try {
  await writeFile(
    resolve(fixture, "index.html"),
    `<!doctype html><html><head><meta charset="utf-8"><style>html,body,#map{height:100%;margin:0}</style></head><body><div id="map"></div><script type="module" src="/main.js"></script></body></html>`,
  );
  await writeFile(
    resolve(fixture, "main.js"),
    `import {Map, AttributionControl, setWorkerUrl} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
setWorkerUrl(workerUrl);
import 'maplibre-gl/dist/maplibre-gl.css';
window.__sentinel=0;
const attribution='<span onclick="window.__sentinel=1" onmouseover="window.__sentinel=2">Event sentinel</span><a href="javascript:window.__sentinel=3" onfocus="window.__sentinel=4">Unsafe URL</a><img src="/missing-sanitizer-image" onerror="window.__sentinel=5"><a href="https://example.org/sentinel" rel="noopener">Safe sentinel</a>';
window.makeStyle=(name,color)=>({version:8,sources:{points:{type:'geojson',data:{type:'FeatureCollection',features:[{type:'Feature',properties:{name},geometry:{type:'Point',coordinates:[-105,40]}}]}}},layers:[{id:'background',type:'background',paint:{'background-color':'#112233'}},{id:'points',type:'circle',source:'points',paint:{'circle-radius':16,'circle-color':color}}]});
const map=new Map({container:'map',center:[-105,40],zoom:8,style:window.makeStyle('first','#00ff00'),attributionControl:false});
map.on('error',e=>{window.__mapErrors??=[];window.__mapErrors.push(e.error.message)});
map.addControl(new AttributionControl({compact:false,customAttribution:attribution}));
window.__map=map;`,
  );
  await build({
    configFile: false,
    root: fixture,
    base: "/fixture/",
    resolve: { alias: { "maplibre-gl": resolve(web, "node_modules/maplibre-gl") } },
    build: { outDir: resolve(fixture, "dist"), emptyOutDir: true },
    logLevel: "warn",
  });
  const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".wasm": "application/wasm",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
  };
  server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const folder = pathname.startsWith("/fixture/")
      ? resolve(fixture, "dist")
      : resolve(web, "dist");
    const relative = pathname.startsWith("/fixture/") ? pathname.slice(9) : pathname.slice(1);
    const file = resolve(folder, relative || "index.html");
    if (!file.startsWith(`${folder}/`)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const bytes = await readFile(file);
      response
        .writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" })
        .end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  evidence.browserVersion = browser.version();
  evidence.webIndexSha256 = createHash("sha256")
    .update(await readFile(resolve(web, "dist/index.html")))
    .digest("hex");
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => evidence.errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") evidence.consoleErrors.push(message.text());
  });
  await page.addInitScript(workerObserver);
  console.log("Checking worker-backed GeoJSON/style switch and real attribution sanitizer");
  await page.goto(`${origin}/fixture/`);
  await page.waitForFunction(
    () =>
      window.__map?.loaded() &&
      window.__map
        .queryRenderedFeatures({ layers: ["points"] })
        .some((feature) => feature.properties.name === "first"),
    {},
    { timeout: 30000 },
  );
  await page.evaluate(() => window.__map.setStyle(window.makeStyle("second", "#ff8800")));
  await page.waitForFunction(
    () =>
      window.__map.loaded() &&
      window.__map
        .queryRenderedFeatures({ layers: ["points"] })
        .some((feature) => feature.properties.name === "second"),
    {},
    { timeout: 30000 },
  );
  evidence.fixtureWorkers = await page.evaluate(() => window.__workers);
  assert(evidence.fixtureWorkers.some((worker) => worker.requests > 0));
  assert(evidence.fixtureWorkers.every((worker) => worker.errors.length === 0));
  assert.deepEqual(await page.evaluate(() => window.__mapErrors ?? []), []);
  evidence.checks.push(
    "Vite-built real Worker parses GeoJSON and redraws after setStyle source replacement",
  );
  const attribution = page.locator(".maplibregl-ctrl-attrib-inner");
  await attribution.getByText("Safe sentinel", { exact: true }).waitFor();
  const unsafe = await attribution.evaluate((element) =>
    [...element.querySelectorAll("*")].flatMap((node) =>
      [...node.attributes]
        .filter(
          (attribute) =>
            /^on/i.test(attribute.name) ||
            /^(?:javascript|vbscript):/i.test(attribute.value.trim()),
        )
        .map((attribute) => `${node.tagName}:${attribute.name}=${attribute.value}`),
    ),
  );
  assert.deepEqual(unsafe, []);
  await attribution.getByText("Event sentinel", { exact: true }).hover();
  await attribution.getByText("Event sentinel", { exact: true }).click();
  await attribution.getByText("Unsafe URL", { exact: true }).click();
  assert.equal(await page.evaluate(() => window.__sentinel), 0);
  assert.equal(
    await attribution.getByRole("link", { name: "Safe sentinel" }).getAttribute("href"),
    "https://example.org/sentinel",
  );
  evidence.checks.push(
    "Real AttributionControl strips adjacent event attributes and javascript URLs while preserving safe sentinel markup",
  );
  await page.screenshot({ path: resolve(artifact, "attribution-and-geojson.png"), fullPage: true });
  assert.deepEqual(evidence.errors, []);
  console.log(JSON.stringify({ artifact, ...evidence }, null, 2));
} catch (error) {
  evidence.errors.push(error.stack ?? String(error));
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(artifact, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  await browser?.close();
  if (server) await new Promise((done) => server.close(done));
  await rm(fixture, { recursive: true, force: true });
  console.log(`Evidence: ${artifact}`);
}
