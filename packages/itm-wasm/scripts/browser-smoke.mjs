import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("../dist/smoke/", import.meta.url)));
const prefix = "/itm-smoke/";
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const path = resolve(
      root,
      decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html",
    );
    if (!url.pathname.startsWith(prefix) || !path.startsWith(`${root}/`))
      throw new Error("Invalid path");
    response.setHeader(
      "content-type",
      { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" }[
        extname(path)
      ] ?? "application/octet-stream",
    );
    response.end(await readFile(path));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${prefix}`);
  await page.waitForFunction(
    () => document.querySelector("#result")?.textContent?.startsWith("{"),
    undefined,
    { timeout: 60_000 },
  );
  const result = JSON.parse(await page.locator("#result").textContent());
  if (!result.ok || errors.length) throw new Error(JSON.stringify({ result, errors }));
  result.environment = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
  };
  result.toolchain = { rust: "1.97.0", emscripten: "4.0.23", corpusSeed: 479 };
  result.artifacts = {};
  for (const name of ["itm.mjs", "rfstudio_itm_wasm.wasm"]) {
    const url = new URL(`../dist/${name}`, import.meta.url);
    result.artifacts[name] = {
      bytes: (await stat(url)).size,
      gzipBytes: gzipSync(await readFile(url)).length,
      sha256: createHash("sha256")
        .update(await readFile(url))
        .digest("hex"),
    };
  }
  await writeFile(
    new URL("../dist/browser-evidence.json", import.meta.url),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  server.close();
}
