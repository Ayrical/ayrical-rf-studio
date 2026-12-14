import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";

/** Serves the built web client for a GET or HEAD request. */
export type Assets = (request: Request) => Promise<Response>;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".pbf": "application/x-protobuf",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};

async function file(path: string): Promise<{ path: string; size: number } | undefined> {
  try {
    const info = await stat(path);
    return info.isFile() ? { path, size: info.size } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Static files from the built web client with single-page-application fallback: a path that is
 * not a file and has no extension gets index.html so client routes such as /app/projects/<id>
 * resolve, while a missing script or image stays a 404. Vite's
 * content-hashed /assets/* are immutable; everything else revalidates.
 */
export function createStaticAssets(root: string): Assets {
  const base = normalize(root);
  return async (request) => {
    const url = new URL(request.url);
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    const candidate = normalize(join(base, pathname));
    const inside =
      candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep);
    const direct = inside && !pathname.includes("\0") ? await file(candidate) : undefined;
    // A missing file (it has an extension) is a 404; anything else is a client-side route.
    const found =
      direct ?? (extname(pathname) === "" ? await file(join(base, "index.html")) : undefined);
    if (!found) return new Response("Not found", { status: 404 });
    const type = CONTENT_TYPES[extname(found.path).toLowerCase()] ?? "application/octet-stream";
    const hashed = pathname.startsWith("/assets/") && found.path === candidate;
    const headers = new Headers({
      "content-type": type,
      "content-length": String(found.size),
      "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
    });
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    const body = Readable.toWeb(createReadStream(found.path)) as ReadableStream<Uint8Array>;
    return new Response(body, { status: 200, headers });
  };
}

/** Used when no web build is configured: the API and MCP still work. */
export const noAssets: Assets = async () =>
  new Response(
    "This Ayrical RF Studio server was started without the web client (RF_STUDIO_WEB_DIR).",
    {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    },
  );
