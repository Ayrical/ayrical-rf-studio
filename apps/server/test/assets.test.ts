import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { type Assets, createStaticAssets } from "../src/assets.js";
import { ORIGIN, tempDataDir } from "./harness.js";

const INDEX = '<!doctype html><div id="root"></div>';
const SECRET = "generated-auth-secret-must-never-be-served";
let assets: Assets;

function get(path: string, method = "GET") {
  return assets(new Request(`${ORIGIN}${path}`, { method }));
}

beforeEach(() => {
  // The web root sits beside the data directory's secrets, as in a container layout.
  const dataDir = tempDataDir();
  const web = join(dataDir, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  mkdirSync(join(dataDir, "secrets"));
  writeFileSync(join(dataDir, "secrets", "auth-secret"), SECRET);
  writeFileSync(join(dataDir, "secret.txt"), SECRET);
  // A sibling whose name shares the web root's prefix must not count as inside it.
  mkdirSync(join(dataDir, "web-private"));
  writeFileSync(join(dataDir, "web-private", "secret.txt"), SECRET);
  writeFileSync(join(web, "index.html"), INDEX);
  writeFileSync(join(web, "assets", "index-3f2a1b.js"), "console.log(1)");
  writeFileSync(join(web, "assets", "index-3f2a1b.css"), "body{}");
  writeFileSync(join(web, "assets", "engine-9c8d.wasm"), new Uint8Array([0, 97, 115, 109]));
  writeFileSync(join(web, "manifest.webmanifest"), "{}");
  writeFileSync(join(web, "logo.svg"), "<svg/>");
  writeFileSync(join(web, "robots.txt"), "User-agent: *");
  writeFileSync(join(web, "data.bin"), "raw");
  assets = createStaticAssets(web);
});

describe("static web client", () => {
  it("serves files with their content types and nosniff", async () => {
    for (const [path, type, body] of [
      ["/index.html", "text/html; charset=utf-8", INDEX],
      ["/assets/index-3f2a1b.js", "text/javascript; charset=utf-8", "console.log(1)"],
      ["/assets/index-3f2a1b.css", "text/css; charset=utf-8", "body{}"],
      ["/manifest.webmanifest", "application/manifest+json", "{}"],
      ["/logo.svg", "image/svg+xml", "<svg/>"],
      ["/robots.txt", "text/plain; charset=utf-8", "User-agent: *"],
      ["/data.bin", "application/octet-stream", "raw"],
    ] as const) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type"), path).toBe(type);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(body)));
      expect(await response.text()).toBe(body);
    }
    // WebAssembly must be application/wasm or browsers refuse streaming compilation.
    const wasm = await get("/assets/engine-9c8d.wasm");
    expect(wasm.status).toBe(200);
    expect(wasm.headers.get("content-type")).toBe("application/wasm");
    expect(new Uint8Array(await wasm.arrayBuffer())).toEqual(new Uint8Array([0, 97, 115, 109]));
  });

  it("caches hashed build assets immutably and revalidates everything else", async () => {
    expect((await get("/assets/index-3f2a1b.js")).headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    for (const path of ["/", "/index.html", "/robots.txt", "/app/projects/p1", "/assets"])
      expect((await get(path)).headers.get("cache-control"), path).toBe("no-cache");
  });

  it("falls back to index.html for client routes and 404s missing files with an extension", async () => {
    for (const path of ["/", "/app", "/app/projects/project-1", "/sign-in", "/assets"]) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await response.text()).toBe(INDEX);
    }
    for (const path of ["/missing.js", "/assets/index-old.js", "/favicon.ico"]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
      expect(await response.text()).not.toContain("<!doctype html>");
    }
  });

  it("answers HEAD with headers and no body", async () => {
    const head = await get("/assets/index-3f2a1b.js", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("14");
    expect(head.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await head.text()).toBe("");
    const route = await get("/app/projects/project-1", "HEAD");
    expect(route.status).toBe(200);
    expect(route.headers.get("content-length")).toBe(String(INDEX.length));
    expect(await route.text()).toBe("");
    expect((await get("/missing.js", "HEAD")).status).toBe(404);
  });

  it("never serves files outside the web root", async () => {
    for (const path of [
      "/../secrets/auth-secret",
      "/%2e%2e/secrets/auth-secret",
      "/%2E%2E/%2e%2e/secrets/auth-secret",
      "/..%2fsecrets%2fauth-secret",
      "/%2e%2e%2fsecrets%2fauth-secret",
      "/assets/..%2f..%2fsecrets%2fauth-secret",
      "/assets/%2e%2e%2f%2e%2e%2fsecret.txt",
      "/..%2fsecret.txt",
      "/..%2fweb-private%2fsecret.txt",
      "/..%5csecret.txt",
      "/index.html%00.txt",
      "/%00",
    ]) {
      const response = await get(path);
      const body = await response.text();
      expect(body, path).not.toContain(SECRET);
      // Either refused, or (for extensionless paths) the SPA shell; never the file.
      expect([200, 400, 404], path).toContain(response.status);
      if (response.status === 200) expect(body, path).toBe(INDEX);
    }
    for (const path of [
      "/..%2fsecret.txt",
      "/..%2fweb-private%2fsecret.txt",
      "/assets/%2e%2e%2f%2e%2e%2fsecret.txt",
    ])
      expect((await get(path)).status, path).toBe(404);
  });

  it("rejects malformed percent-encoding", async () => {
    const response = await get("/%E0%A4%A");
    expect(response.status).toBe(400);
  });
});
